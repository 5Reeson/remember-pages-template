# 使用 Agent 管理提醒

CLI 和 MCP 读写同一个私有仓库中的 `reminders.json`，与 Pages 共用日期规则和校验。每次更改都会提交 Git commit；发送程序继续由数据仓库的 Actions 定时运行。保存后由 Actions 检查是否已到期；未来日期由后续定时检查处理。

## 配置凭证

需要 Node.js 20+，先在项目目录运行 `npm ci`。在运行环境或 MCP 客户端的安全凭证配置中提供：

| 环境变量 | 值 |
| --- | --- |
| `DATA_REPO` | 私有数据仓库，例如 `5Reeson/reminder-data` |
| `DATA_REPO_TOKEN` | 只授权该仓库、具有 Contents 读写权限的 fine-grained PAT |
| `GH_TOKEN` | 可代替 `DATA_REPO_TOKEN`；两者都设置时优先使用前者 |

Token 通过环境变量传入，不作为 CLI 参数。可以复用为网页创建的限定仓库 PAT，也可以为 Agent 单独创建一个。读取和写入前会检查仓库仍然是私有的。

## CLI

```sh
npm run reminders -- --help
npm run reminders -- list
npm run reminders -- status
npm run reminders -- presets
```

CLI 的成功结果是 stdout 上的 JSON（`ok: true`）；失败结果是 stderr 上的 JSON（`ok: false`），退出码为 1。程序调用时可直接用 `node scripts/reminders-cli.js`，或用 `npm run --silent reminders -- ...`，避免 npm 的启动横幅混入 stdout。

下面的 `reminder.json` 是一条一次性提醒草稿；把时间改成未来时间：

```json
{
  "title": "检查域名续费",
  "note": "确认自动续费和付款方式",
  "category": "developer",
  "schedule": { "type": "once", "at": "2027-06-01T09:00:00+08:00" },
  "remindBeforeDays": [7, 1, 0]
}
```

```sh
node scripts/reminders-cli.js preview --file reminder.json
node scripts/reminders-cli.js create --file reminder.json
node scripts/reminders-cli.js list
node scripts/reminders-cli.js toggle REMINDER_ID --json '{"enabled":false}'
node scripts/reminders-cli.js update REMINDER_ID --json '{"patch":{"note":"已确认付款方式"}}'
node scripts/reminders-cli.js complete REMINDER_ID
node scripts/reminders-cli.js skip REMINDER_ID
node scripts/reminders-cli.js snooze REMINDER_ID --json '{"until":"2027-06-02T09:00:00+08:00"}'
node scripts/reminders-cli.js delete REMINDER_ID
```

也支持 `--stdin` 读取 JSON，方便脚本通过管道传入。`create`、`preview` 接受上面这种提醒对象，或 `{"reminder": {...}}`；其他命令的参数使用 `--json`、`--file` 或 `--stdin` 提供。`presets` 会列出预设目录，`create` 可传 `{"presetId":"预设id","fields":{...}}` 创建预设提醒。

例如农历生日可以传 `{"presetId":"lunar-birthday","fields":{"title":"妈妈生日","schedule":{"month":8,"day":15}}}`。自动化创建时可以提供稳定 `id`；重试遇到已有 id 会拒绝重复创建，Agent 可以读取现有提醒后决定是否更新。

`list` 支持 `{"includeDisabled":false,"category":"birthday","query":"妈妈"}`。`preview` 可传 `{"id":"提醒id","limit":5}` 预览已有提醒；不连接仓库时，也能预览完整提醒草稿。

## 本地 MCP

这是本地 **stdio MCP server**，由兼容客户端启动，不需要部署 HTTP 服务或申请 OAuth App。启动命令是：

```sh
node /你的项目绝对路径/src/mcp-server.js
```

给支持 `mcpServers` 配置的客户端使用下面的结构；路径改成你的实际项目路径，凭证放在客户端提供的环境变量／安全凭证配置中：

```json
{
  "mcpServers": {
    "remember-pages": {
      "command": "node",
      "args": ["/你的项目绝对路径/src/mcp-server.js"],
      "env": {
        "DATA_REPO": "你的用户名/reminder-data"
      }
    }
  }
}
```

运行 MCP 的进程还需要能读取 `DATA_REPO_TOKEN` 或 `GH_TOKEN`。不同客户端的环境变量继承方式不同；使用该客户端的凭证设置方式传入即可。不要把包含真实 Token 的配置提交到仓库。

| MCP 工具 | 用途 |
| --- | --- |
| `reminders_list` | 读取提醒、下一次事件与计划通知 |
| `reminders_presets` | 浏览预设／节日，生成未保存的草稿 |
| `reminders_preview` | 预览提醒日期，不保存 |
| `reminders_status` | 查看数量与发送程序运行记录 |
| `reminders_create` / `reminders_update` | 新增／修改并提交 |
| `reminders_toggle` / `reminders_delete` | 开关／删除 |
| `reminders_complete` | 完成本周期，维护类提醒重新计算间隔 |
| `reminders_skip` | 跳过本周期 |
| `reminders_snooze` | 稍后再提醒 |

可以对 Agent 说：“先看看妈妈的生日提醒，预览下一次农历日期，把提前提醒改为七天和当天。”Agent 先调用 list/preview，再按你的要求调用 update；修改结果包含 commit 链接。

服务端使用[官方 MCP TypeScript SDK v2](https://github.com/modelcontextprotocol/typescript-sdk)，并遵循[stdio 传输约定](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio.html)。它不调用任何大模型 API；模型由你使用的客户端提供。

## 并发修改

每次写入前重新读取文件和当前 SHA。若其他设备在读取后又提交了修改，GitHub 返回冲突，CLI/MCP 明确报错而不覆盖新版本。Agent 可以重新读取、确认当前内容后再执行同一项修改。

运行状态来自 `deliveries.json`，表示发送程序检查与创建通知的情况；实际邮件受 GitHub 通知设置与调度延迟影响。
