# 记得 · GitHub 私有提醒

一个可自行部署的提醒工具：公开 GitHub Pages 管理页面，私有仓库保存提醒，GitHub Actions 创建到期 Issue，由 GitHub 按通知设置发邮件。支持农历生日、节日预设、提前多次提醒，以及 CLI / MCP 管理。SMTP 也是可选渠道。

[体验页面](https://5reeson.github.io/remember-pages-template/)

## 可以做什么

- **11 个场景模板**：家人生日、农历生日、纪念日、房租账单、订阅续费、试用结束、证件合同到期、域名证书 Token 到期、联系家人、家居维护、临时提醒。
- **18 个节日预设**：公历节日、农历节日、清明与冬至、按星期计算的母亲节和父亲节。勾选后才添加，不会默认订阅全部节日。
- **11 类日期规则**：一次性、每天、每周、每月公历、每年公历、每年农历、每月农历、除夕、二十四节气、每年某月第 N 个星期几、完成后隔 N 天。
- **多阶段通知**：例如生日前 7 天和当天，续费前 7 天和 1 天；每条可自定义最多 10 个提前阶段。
- **查看与处理**：预览下一次公历日期和计划通知时间；编辑、开关、完成本次、跳过本次、24 小时后再提醒、搜索筛选、JSON 导入导出。
- **Agent 入口**：本地 CLI 和 stdio MCP 读取、预览、增改、完成及稍后提醒，与网页使用同一份数据和日期规则。
- **运行状态**：最近成功检查、最近定时检查、错误和已创建的通知链接，区分手动运行与自动调度。

## 部署：公开页面 + 私有数据

```mermaid
flowchart LR
  P[公开仓库 Pages] -->|默认：浏览器 PAT| D[私有仓库 reminders.json]
  P -->|可选：GitHub 登录后的用户令牌| D
  W[Cloudflare Worker] -.->|只换取和刷新令牌| P
  M[本地 CLI / MCP] -->|仓库 PAT| D
  A[私有仓库 Actions] -->|内置 GITHUB_TOKEN| D
  A --> I[私有提醒 Issue]
  I --> E[GitHub 通知邮件]
  A --> L[私有仓库 deliveries.json]
```

1. 从本仓库 **Use this template → Create a new repository** 创建一个公开程序仓库。私人提醒不要写在这里。
2. 在该仓库的 **Settings → Pages → Source** 选择 **GitHub Actions**，运行 **Actions → Deploy Pages → Run workflow**。
3. 创建并用 README 初始化一个私有数据仓库，例如 `你的用户名/reminder-data`。
4. [创建 fine-grained PAT](https://github.com/settings/personal-access-tokens/new?name=Remember%20Pages&contents=write)：只授权私有数据仓库，权限为 **Contents: Read and write**。
5. 打开 Pages，输入私有仓库名与 PAT。可勾选“在这台设备记住 Token”，同一浏览器后续编辑不需再次登录 GitHub。
6. 在页面下方点“添加定时任务”，将预填的 `.github/workflows/remind.yml` 提交到私有仓库默认分支。已有此任务时无需重复添加。
7. [GitHub 通知设置](https://github.com/settings/notifications)为参与的对话开启 **Email**，确认通知邮箱已验证。数据仓库 **Settings → General → Issues** 保持开启。

个人仓库默认指派给主人。组织仓库需在数据仓库的 **Actions Variables** 中设置 `REMINDER_ASSIGNEE`，填有仓库访问权的个人 GitHub 用户名。

浏览器 PAT 只需 Contents 读写权限；机器人使用 Actions 自动提供的 `GITHUB_TOKEN`，无需额外 PAT、SMTP 凭证或付费邮件账号。运行程序从公开仓库检出，不执行私有数据仓库中的代码文件。

### 用本地命令初始化或升级

安装并登录 [GitHub CLI](https://cli.github.com/)，在项目目录执行：

```sh
npm ci
npm run setup:github -- 你的用户名/reminder-data 你的用户名/公开程序仓库
```

命令会创建私有数据仓库（如果不存在）、初始化提醒清单、安装定时任务，并把程序版本固定到公开仓库当前 `main` 的 commit。已有提醒不会被覆盖。

从旧 PoC 升级时，先更新私有仓库的发送工作流，再使用新日期规则：

```sh
npm run setup:github -- 你的用户名/reminder-data 你的用户名/公开程序仓库 --update
```

升级参数只更新本项目生成的通知工作流，不覆盖提醒清单或邮件设置。网页生成的工作流默认跟随公开程序仓库 `main`；CLI 安装的固定版本需要显式升级。

## 可选：用 GitHub 登录

上面的 PAT 仍然是默认方式。不点「使用 GitHub 登录」时，页面不会请求登录服务，依赖和以前一样只有 GitHub。

可选登录使用一个 Cloudflare Worker 做令牌交换。Worker 不代理 `api.github.com`，也不读取或写入 `reminders.json` / `deliveries.json`。登录完成后，Pages 仍用浏览器里的用户令牌直接访问 GitHub。页面和提醒内容继续留在使用者自己的模板仓库、GitHub Pages 和私有数据仓库。

同一个 Worker 可以服务本模板的 Pages，也可以服务别人用模板生成的 `*.github.io` 站点。授权回调留在 Worker 上，完成后按校验过的 `return_to` 回到调用方的页面。默认只允许 `https://<用户名>.github.io`。自建 Worker 可以把 `RETURN_TO_ORIGINS` 收成指定源。

页面不写死某一个 Worker 域名。连接面板里可以填写维护者公布的地址，也可以填写自己部署的 Worker 源。浏览器会把这个源加入 `connect-src`，不会对所有主机开放连接。

GitHub App 用户令牌大约 8 小时过期，并带有刷新令牌。Worker 可以刷新令牌，但刷新失败时：PAT 连接不受影响；浏览器里尚未过期的访问令牌仍可继续直接调用 GitHub。详细步骤、密钥名称和尚未替你完成的点击，见 [登录服务说明](docs/AUTH.md)。

## 日期与通知规则

- 公历规则按提醒文件的时区解释。一次性日期由设备本地时间转成带时区的 ISO 时间保存。
- 农历生日不要求出生年份；不知道年份时不会编造年龄。农历原始月日保留，每年重新换算公历。
- **闰月策略**：`regular` 只用普通月；`preferLeap` 当年有闰月取闰月，否则取普通月；`leapOnly` 仅有该闰月的年份；`both` 普通月和闰月都提醒。
- **大小月策略**：公历月末或农历三十不存在时，可选当月最后一天或跳过。公历 2 月 29 日也可选择非闰年按 2 月 28 日或跳过。
- **除夕**取农历腊月最后一天，不固定为三十。**清明、冬至**按节气对应的中国历法公历日计算，选定时区控制当天几点通知；并非节气交接瞬间的闹钟。
- 节日日期与官方放假、调休安排不同。本版提供节日提醒，不附带年度调休工作日数据。
- 创建时已经过去的提前阶段不补发。运行中断错过多个阶段时，每个周期只补最近一个，重复事件最多补过去 7 天；未处理的一次性或维护提醒可以逾期补发。
- “完成本次”“跳过本次”只影响当前目标周期。“完成后隔 N 天”从实际完成日重新计算；跳过维护提醒从跳过日重新计算。
- 稍后提醒为当前周期增加独立通知阶段。“明天再提醒”指 24 小时后。
- 关闭 Issue 只是处理该条 GitHub 通知，不会暂停重复提醒；请在 Pages/Agent 使用开关或完成操作。

## 两份 JSON 与兼容性

| 文件 | 内容 | 修改方 |
| --- | --- | --- |
| `reminders.json` | 提醒、日期规则、提前阶段、完成与跳过状态 | Pages / CLI / MCP |
| `deliveries.json` | 通知阶段记录、Issue 链接和检查状态 | Actions |

提醒文件当前为 `version: 2`；旧 `version: 1` 清单仍能读取。保存时写入完整 JSON 并携带文件 SHA，检测其他设备的并发修改。每次修改都有 Git commit。

通知阶段分别去重。旧发送记录迁移后不会把已通知的周期重新发送；Issue 已创建但账本写入失败时，下一轮会从包括已关闭 Issue 在内的历史记录找回标记并补记。请保留通知 Issue 的隐藏标记。

导入默认按 id 合并，也可明确选择替换；只修改提醒清单，不重置通知账本。修改现有提醒的规则后会重新预览，历史通知不会因此消失。

## Actions 调度与投递边界

私有工作流在**每小时第 7 分钟**请求定时运行；`reminders.json` 经用户 PAT 提交发生变化时也检查，并支持手动运行。数据变更检查不会等待未来时间；未来的提醒仍靠后续定时任务。

GitHub Actions 可能延迟或丢弃计划事件；不保证分钟级送达。数据仓库 Actions 页面及网页的“最近定时检查”可用于确认真实运行。手动运行成功不代表自动调度已经验证。[GitHub 调度说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

Issue 创建成功不等于邮件已入箱。创建和指派可能产生多封 GitHub 通知邮件；每个阶段只创建一条 Issue，不承诺一条提醒只有一封邮件。实际邮件由 GitHub 通知设置决定。

私有仓库运行会使用账号的 Actions 额度；本项目不会设置付费预算。公开仓库的计划工作流另有连续 60 天无活动自动禁用的规则；推荐方案的发送任务放在私有数据仓库。[Actions 计费](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Agent 管理

参见 [CLI / MCP 使用说明](docs/AGENT.md)。无需为此项目申请大模型 API；MCP 客户端提供模型。

```sh
node scripts/reminders-cli.js presets
node scripts/reminders-cli.js preview --json '{"title":"农历生日预览","schedule":{"type":"lunarYearly","month":8,"day":15,"time":"09:00"}}'
node scripts/reminders-cli.js list
node src/mcp-server.js
```

写入需在环境中提供 `DATA_REPO` 与 `DATA_REPO_TOKEN`（或 `GH_TOKEN`）。MCP 是本地 stdio 服务，不是公开托管的 OAuth 服务。它包含 11 个工具，能让 Agent 管理同一份私有提醒。

## 可选 SMTP

邮件服务器配置由用户完成。选择一个发送工作流运行，避免公开和私有两份任务并发处理相同清单。

公开程序仓库保留了 `.github/workflows/remind.yml`。如使用它跨仓库发送，在该公开仓库的 Actions 设置中提供：

| 位置 | 名称 | 内容 |
| --- | --- | --- |
| Variables | `DATA_REPO` | 私有数据仓库 owner/repo |
| Variables | `REMINDER_CHANNEL` | `smtp`；默认是 `github` |
| Secrets | `DATA_REPO_TOKEN` | 仅该数据仓库的 Contents 读写 PAT |
| Secrets | `SMTP_HOST`、`SMTP_PORT` | SMTP 地址及端口，通常 465 / 587 |
| Secrets | `SMTP_USER`、`SMTP_PASS` | 发信账号和应用密码 |
| Secrets | `SMTP_TO` | 收件邮箱 |
| Secrets（可选） | `SMTP_FROM` | 发件地址，默认 `SMTP_USER` |

GitHub 通知模式与 SMTP 模式共用发送记录；切换渠道不会重发已处理周期。SMTP 已成功发送而发送记录最终写入失败时仍有重复邮件风险。

## 隐私

Pages 和程序代码公开，工作流只部署 `site/`；提醒和运行记录留在私有数据仓库。浏览器记住的 PAT 保存在该设备的网站数据中，断开设备会清除；它具有所选仓库 Contents 读写权限，不能缩小到单个 JSON 文件。

可选的 GitHub 登录使用 GitHub App 的用户令牌，权限是所安装仓库的 Contents 读写，同样不能缩到单个 JSON 文件。请只把应用安装到私有数据仓库。勾选「在这台设备记住 Token」时，访问令牌和刷新令牌写入同一条本地连接记录；不勾选时只留在当前标签页。Worker 最多把一次性交接码保留约 2 分钟，不保存提醒内容。登录服务地址由使用者填写，一个恶意的登录服务有机会在换令牌时看到令牌，因此只填写你信任的地址。

## 本地开发与验证

```sh
npm ci
npm test
python3 -m http.server 8000 -d site
```

前端是纯静态文件。农历库已打包在 `site/vendor/`，浏览器不请求第三方 CDN。更新农历依赖后运行 `npm run calendar:build`。

农历与节气采用 [lunar-javascript](https://github.com/6tail/lunar-javascript) 1.7.8（MIT）；生成文件和许可证随仓库发布。日期测试对照[香港天文台 2027 年历表](https://www.hko.gov.hk/tc/gts/time/calendar/text/files/T2027c.txt)和相关年份表。
