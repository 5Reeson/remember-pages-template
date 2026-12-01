# 记得：GitHub Pages 私有提醒 PoC

一个可以自己部署的提醒页。页面放在公开的 GitHub Pages，提醒数据放在**你自己的私有仓库**。在网页里新增、开关或删除提醒时，页面通过 GitHub API 提交 `reminders.json`。到期后，GitHub Actions 机器人在私有仓库创建 Issue、指派给你，由 GitHub 的通知系统发邮件。**不需要 SMTP 或额外的邮件服务账号。** 也保留了可选的 SMTP 模式。

> 这是体验版：目前按小时检查，不保证整点送达；不要用于必须准时收到的提醒。

## 先体验网页（不配置邮件）

1. 打开本仓库，点 **Use this template → Create a new repository**，创建一个**公开**仓库。这是你的 Pages 和 Actions 仓库。不要把私人提醒写进这里。公开仓库的 fork 也可以承载页面，但用模板更适合创建自己的项目。
2. 在 GitHub 再创建一个**私有**仓库，比如 `reminder-data`，勾选添加 README。它只保存提醒数据，不需要 Pages。
3. 在 GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens** 创建 Token：Resource owner 选自己；Repository access 只选 `reminder-data`；Repository permissions 的 **Contents** 选 **Read and write**。复制 Token。
4. 回到公开仓库的 **Settings → Pages**，将 Source 设为 **GitHub Actions**。再到 **Actions → Deploy Pages → Run workflow** 首次部署。如果 GitHub 提示启用 Actions，先启用。
5. 打开 Pages 地址，输入 `用户名/reminder-data` 和刚才的 Token。第一次保存提醒会自动创建私有仓库中的 `reminders.json`。

页面默认勾选“在这台设备记住 Token”。勾选后，同一浏览器以后可以直接新增和开关，不需要每次登录 GitHub。换设备、清除网站数据或 Token 失效后需要重新输入。共享设备不要勾选；可以随时点“断开此设备”清除本地 Token。

### 隐私边界

- **Pages 地址和页面代码是公开的，提醒数据仓库是私有的。** 部署工作流只上传 `site/` 文件夹，不会把提醒数据打包到 Pages。
- 浏览器保存的 Token 可以读写所选私有仓库的内容；GitHub 无法把 `Contents: write` 缩到单个文件。这个 PoC 适合自己试用；不要在不信任的设备上保存 Token。
- 不要在公开仓库的代码、变量或 Pages 页面里填写 SMTP 密码。SMTP 凭证只放在 Actions Secrets。

## 可选：开启邮件提醒

### 推荐：GitHub 通知（免 SMTP）

```mermaid
flowchart LR
  P[公开仓库的 Pages] -->|浏览器 PAT：Contents 读写| D[私有仓库 reminders.json]
  A[私有仓库的定时 Actions] -->|内置 GITHUB_TOKEN| D
  A -->|机器人创建并指派| I[私有仓库的 Issue]
  I --> N[GitHub 通知 → 你的邮箱]
  A --> L[私有仓库 deliveries.json]
```

**在网页上启用：**

1. 按上面的步骤连接私有仓库。浏览器的 PAT 仍只需 **Contents: Read and write**，无需 Issues 或 Workflows 权限。
2. 在页面下方“让 GitHub 发通知”里点 **① 添加定时任务**。GitHub 会打开一个预填好内容的新文件页面；检查后将 `.github/workflows/remind.yml` 提交到私有仓库的默认分支。这一步需要登录 GitHub，只需做一次。
3. 打开 [GitHub 通知设置](https://github.com/settings/notifications)，为参与的对话（Participating / Participating, @mentions and custom）开启 **Email**，确认通知邮箱已验证。
4. 私有数据仓库的 **Settings → General → Features → Issues** 要开启。个人仓库默认指派给仓库主人；组织仓库需在该仓库的 **Actions Variables** 设置 `REMINDER_ASSIGNEE` 为有权访问仓库的 GitHub 用户名。
5. 在页面添加几分钟后的临时提醒。到期后去**私有数据仓库**的 **Actions → Send reminders → Run workflow** 测试，或等待下一次小时检查。

**也可以用本地命令完成第 1～2 步的仓库准备：** 安装并登录 [GitHub CLI](https://cli.github.com/)，在本项目目录运行：

```sh
npm run setup:github -- 你的用户名/reminder-data 你的用户名/公开的Pages仓库
```

命令会创建私有数据仓库（若不存在）、初始化 `reminders.json` 并添加工作流。不会覆盖已有提醒或不同内容的工作流。命令会把运行程序固定到公开仓库当前 `main` 的 commit；网页生成的工作流默认跟随公开仓库的 `main`。后续升级固定版本时，可手动更新私有工作流的 `ref`。

定时任务**运行在私有数据仓库**，使用 GitHub 自动提供的机器人 Token；无需手动创建 Actions Secrets。它只需要 `contents: write`、`issues: write`。运行代码从公开程序仓库检出，不执行私有仓库里的代码文件。公开仓库继续部署 Pages。

每个到期周期新建一条 Issue。关闭 Issue 表示处理了这次通知；关闭重复提醒要回到 Pages 使用开关。`deliveries.json` 防止重复发送；即使 Issue 已创建而写入发送记录失败，重跑也会从包括已关闭 Issue 在内的历史记录中找回它并补记。删除 Issue 或编辑其隐藏标记会破坏这一补记机制。切换通知渠道不会重发已经记录的周期。

**投递边界：** 创建 Issue 成功只说明 GitHub 已接收通知事件，不代表邮件已到收件箱。邮件由你的通知偏好决定；首次测试请检查邮箱及垃圾邮件。默认每小时第 17 分钟请求运行，可能延迟。私有仓库的运行会消耗账号的 Actions 额度；没有配置额外预算时，请留意免费额度是否用尽。[GitHub 通知说明](https://docs.github.com/en/subscriptions-and-notifications/get-started/configuring-notifications) · [Actions 计费说明](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

### 可选：通过自己的 SMTP 发邮件

SMTP 配置由你完成。此模式仍可使用**公开 Pages 仓库**中原有的发送工作流；不要同时在私有仓库运行另一份定时发送任务，避免并发发送。配置齐全前，工作流只报告缺少配置。

在**公开的 Pages 仓库**中设置：

| 位置 | 名称 | 内容 |
| --- | --- | --- |
| Settings → Secrets and variables → Actions → Variables | `DATA_REPO` | 私有仓库的 `用户名/仓库名` |
| 同处 → Variables | `REMINDER_CHANNEL` | `smtp`（省略时默认使用 GitHub 通知） |
| 同处 → Secrets | `DATA_REPO_TOKEN` | 只允许访问私有数据仓库、具有 Contents 读写权限的 Token；建议和手机浏览器使用不同的 Token |
| 同处 → Secrets | `SMTP_HOST` | SMTP 服务器地址 |
| 同处 → Secrets | `SMTP_PORT` | 通常为 465 或 587，按邮件服务商要求填写 |
| 同处 → Secrets | `SMTP_USER` | SMTP 登录用户名 |
| 同处 → Secrets | `SMTP_PASS` | SMTP 密码或应用密码 |
| 同处 → Secrets | `SMTP_TO` | 收取提醒的邮箱 |
| 同处 → Secrets（可选） | `SMTP_FROM` | 发件地址；省略时用 `SMTP_USER` |

工作流每小时的第 17 分钟请求运行一次。GitHub 可能延迟定时任务；实际发送时间可能晚于页面设置的时间。可以在 **Actions → Send reminders → Run workflow** 手动试跑。第一次发送成功后，工作流会在私有数据仓库创建 `deliveries.json`，记录每条提醒已发送到哪个周期，避免每小时重复发。同一条提醒在邮件已发出、但提交发送记录失败的极端情况下可能重复发送。

**公开仓库计划任务的限制：** GitHub 会在公开仓库连续 60 天没有仓库活动时自动禁用计划任务，需要到 Actions 页面重新启用。推荐的 GitHub 通知模式把计划任务放在私有仓库，避开这项针对公开仓库的规则。[GitHub 官方说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

高级用法：公开仓库的发送工作流也能设置 `REMINDER_CHANNEL=github`、使用对私有数据仓库具有 **Contents 和 Issues 读写权限**的 `DATA_REPO_TOKEN`。这种 PAT 会以用户身份创建 Issue；如果收件人就是 Token 主人，还需在 GitHub 邮件设置里开启 **Include your own updates / 自己的更新**，因此建议使用前面的私有仓库机器人方案。

## 提醒规则

- **临时**：浏览器选择一次性的本地日期和时间，仓库保存为 UTC 时间。
- **每月**：按设置的时区与日期发送。设为 29～31 日而当月没有该日期时，按当月最后一天计算。
- **每年**：按设置的时区与月日发送；2 月 29 日在非闰年按 2 月 28 日计算。
- 新建重复提醒时，如果本周期的设定时间已经过去，会从下一个周期开始。关闭的提醒不会发送。
- 定时发送以 `reminders.json` 为准；更改时区会影响重复提醒的触发时间。

## 本地运行

前端是纯静态文件，不需要构建：

```sh
python3 -m http.server 8000 -d site
```

打开 `http://localhost:8000`。定时发送代码需要 Node.js 20+：

```sh
npm ci
npm test
```

仅在自己配置好环境变量后，才运行 `npm run send`。

## 文件

- `site/`：Pages 页面；只包含公开的网页代码。
- `src/schedule.js`：判断提醒是否到期。
- `src/reminders.js`：读取私有仓库、创建提醒 Issue 或发送 SMTP 邮件、记录已发送周期。
- `src/send-reminders.js`：发送程序入口。
- `site/notification-setup.js`：生成私有仓库定时工作流，供页面和命令共用。
- `scripts/setup-github.js`：用 GitHub CLI 初始化私有数据仓库和机器人工作流。
- `.github/workflows/pages.yml`：部署 `site/`。
- `.github/workflows/remind.yml`：公开仓库可选的跨仓库发送工作流。

数据全部在用户自己的私有仓库中。以后增加托管版时，可以沿用 `reminders.json`，由服务端 GitHub App 代替浏览器 Token 来读写它。
