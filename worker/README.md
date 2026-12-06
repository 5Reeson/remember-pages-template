# 记得 · 登录服务

这是 remember-pages-template 的可选登录 Worker。它只交换和刷新 GitHub App 用户令牌。Pages 拿到令牌后自己调用 `api.github.com`。

这里不代理仓库接口，也不读取或保存 `reminders.json` / `deliveries.json`。不点 GitHub 登录的人继续使用个人访问令牌，不经过这个服务。

完整说明在模板仓库的 `docs/AUTH.md`。Deploy to Cloudflare 按钮只克隆本目录时，按下面的步骤即可。

## 部署

Cloudflare 登录和 GitHub 上确认创建应用都要人点击。本目录不包含密钥，也没有替你完成这两步。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/5Reeson/remember-pages-template/tree/main/worker)

或：

```sh
npx wrangler login
openssl rand -hex 32
npx wrangler deploy
```

`AUTH_CODES` KV 会在部署时创建，只保存最多 10 分钟的登录校验值和最多 2 分钟的一次性交接码。

部署后的源类似 `https://remember-pages-auth.<账号>.workers.dev`。Pages 里填写这个源，不要只写死在程序里。

## 密钥

| 名称 | 命令 | 说明 |
| --- | --- | --- |
| `STATE_SECRET` | `npx wrangler secret put STATE_SECRET` | 至少 32 字符，例如 `openssl rand -hex 32` |
| `GITHUB_CLIENT_ID` | `npx wrangler secret put GITHUB_CLIENT_ID` | `/setup` 完成后从 GitHub 得到 |
| `GITHUB_CLIENT_SECRET` | `npx wrangler secret put GITHUB_CLIENT_SECRET` | 同上，只显示一次 |

首次部署可以先写临时的 client id 和 client secret，创建应用后再替换。`secret put` 会立即发布。不要把密钥写进命令行参数、`wrangler.jsonc` 或 git。

`wrangler.jsonc` 里的变量：

- `ALLOW_LOCAL_RETURN`：保持 `"false"`。只有本地调试才改为 `"true"`。
- `RETURN_TO_ORIGINS`：留空则允许任意 `https://<名字>.github.io`。填写后只允许这些源，便于一个自建 Worker 只服务自己的 Pages。
- `GITHUB_APP_SLUG`：可选，填写后首页给出安装链接。

## 创建 GitHub App

1. 确认 `STATE_SECRET` 已经写入。
2. 打开 `https://<Worker 源>/setup`。
3. 在 GitHub 上确认创建。清单预填 Contents 读写、回调为本 Worker 的 `/callback`，并关闭 webhook。
4. 下一页复制 client id 和 client secret，用上面的命令写入。私钥和 webhook secret 本服务不使用；不要提交私钥。
5. 只把应用安装到私有数据仓库。

授权请求使用 `offline_access`，以便取得约 8 小时的访问令牌和约 6 个月的刷新令牌。刷新发生在 Worker 上，仓库读写仍在浏览器和 `api.github.com` 之间。

## 本地检查

在模板仓库根目录：

```sh
npm test
npm run auth:dry-run
```

`auth:dry-run` 只检查打包。它不能代替一次真实的 GitHub 授权。
