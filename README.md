# 记得：GitHub Pages 私有提醒 PoC

一个可以自己部署的提醒页。页面放在公开的 GitHub Pages，提醒数据放在**你自己的私有仓库**。在网页里新增、开关或删除提醒时，页面通过 GitHub API 提交 `reminders.json`。定时 GitHub Actions 可读取到期提醒并发邮件。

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

邮件配置由你完成；在配置齐全前，`Send reminders` 工作流只会报告缺少配置，不发送邮件。

在**公开的 Pages 仓库**中设置：

| 位置 | 名称 | 内容 |
| --- | --- | --- |
| Settings → Secrets and variables → Actions → Variables | `DATA_REPO` | 私有仓库的 `用户名/仓库名` |
| 同处 → Secrets | `DATA_REPO_TOKEN` | 只允许访问私有数据仓库、具有 Contents 读写权限的 Token；建议和手机浏览器使用不同的 Token |
| 同处 → Secrets | `SMTP_HOST` | SMTP 服务器地址 |
| 同处 → Secrets | `SMTP_PORT` | 通常为 465 或 587，按邮件服务商要求填写 |
| 同处 → Secrets | `SMTP_USER` | SMTP 登录用户名 |
| 同处 → Secrets | `SMTP_PASS` | SMTP 密码或应用密码 |
| 同处 → Secrets | `SMTP_TO` | 收取提醒的邮箱 |
| 同处 → Secrets（可选） | `SMTP_FROM` | 发件地址；省略时用 `SMTP_USER` |

工作流每小时的第 17 分钟请求运行一次。GitHub 可能延迟定时任务；实际发送时间可能晚于页面设置的时间。可以在 **Actions → Send reminders → Run workflow** 手动试跑。第一次发送成功后，工作流会在私有数据仓库创建 `deliveries.json`，记录每条提醒已发送到哪个周期，避免每小时重复发。同一条提醒在邮件已发出、但提交发送记录失败的极端情况下可能重复发送。

**长期使用要注意：** GitHub 会在公开仓库连续 60 天没有仓库活动时自动禁用计划任务。需要到 Actions 页面重新启用；因此这个 PoC 不适合作为唯一的生日或账单提醒渠道。[GitHub 官方说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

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
- `src/send-reminders.js`：读取私有仓库、发送邮件、记录已发送周期。
- `.github/workflows/pages.yml`：部署 `site/`。
- `.github/workflows/remind.yml`：定时发送邮件。

数据全部在用户自己的私有仓库中。以后增加托管版时，可以沿用 `reminders.json`，由服务端 GitHub App 代替浏览器 Token 来读写它。
