# 可选的 GitHub 登录

默认连接方式不变：在 Pages 粘贴只授权私有数据仓库、Contents 读写的 fine-grained PAT。不使用 GitHub 登录时，浏览器只请求 `https://api.github.com`，没有 Cloudflare，也没有第二套账号。

GitHub 登录是另一条路。一个开源 Worker 只做 GitHub App 的用户令牌交换和刷新。Pages 拿到令牌后，仍然直接调用 `api.github.com`，和 PAT 一样读写 `reminders.json`。Worker 没有仓库内容接口，也不保存提醒。

页面和提醒内容仍在使用者自己的模板仓库、GitHub Pages 和私有数据仓库。

## 两条路

| | PAT（默认） | GitHub 登录（可选） |
| --- | --- | --- |
| 谁持有仓库权限 | 浏览器里的 fine-grained PAT | GitHub App 用户令牌，安装时选择仓库 |
| 登录服务 | 不使用 | 使用者填写的 Worker 源 |
| Worker 宕机 | 不受影响 | 未过期的访问令牌仍可直接调用 GitHub；过期后要等 Worker 恢复才能刷新 |
| 记住此设备 | `localStorage` 键 `reminder-pages-connection-v1`，内容是 `{ repo, token }` | 同一键，另含 `auth: "github"`、过期时间和刷新令牌。不勾选时只放当前标签页的 `sessionStorage` |

连接面板里的登录服务地址可以改。模板不把界面锁死在作者的域名上。作者如果以后部署了公共 Worker，把地址写进说明即可；访问者仍可改成自己的 Worker。

## 令牌怎么交回 Pages

1. Pages 生成一次性 `flow`，把仓库名和「是否记住」放在 `sessionStorage`，然后打开 `Worker /login?return_to=当前页面&flow=...`。
2. Worker 校验 `return_to`，用签名状态和 PKCE 把用户送到 GitHub App 授权页。`scope` 只有 `offline_access`，用来取得会过期的用户令牌和刷新令牌；它不授予经典 OAuth 的 `repo` 范围。
3. GitHub 回调 Worker 的 `/callback`。Worker 用 client secret 换令牌，把令牌加密放进 KV，最多 120 秒，然后重定向到 `return_to#remember_auth=一次性代码&flow=...`。查询字符串里没有访问令牌或刷新令牌。
4. Pages 核对 `flow`，向 Worker `POST /exchange` 换回令牌，并立刻删掉地址栏中的片段。代码只能成功使用一次。
5. 之后的仓库读写都发往 `api.github.com`。访问令牌剩余不足 2 分钟时，Pages 才 `POST /refresh`。刷新会轮换刷新令牌。若 Worker 不可用但访问令牌仍有效，请求继续用旧令牌。

KV 里只有登录过程中的 PKCE 校验值和一次性代码，没有提醒正文。

## return_to

默认允许：

- `https://` + 一个 DNS 标签 + `.github.io`
- 任意路径和查询字符串
- 不允许用户名密码、非 443 端口、`http://`、`a.b.github.io`、以及看起来像 github.io 的其他域名

这样，一个托管 Worker 可以服务官方模板站点和别人复制出去的 `*.github.io` 站点。代价是：任何 github.io 页面都可以作为返回地址。请只在自己的提醒页面上开始登录，并只批准自己发起的 GitHub 授权。攻击者若把返回地址改成自己的 github.io 站点，用户又在 GitHub 上批准了授权，令牌会交到那个站点。

自建 Worker 可以收紧。在 `worker/wrangler.jsonc` 的 `RETURN_TO_ORIGINS` 填逗号分隔的源，例如 `https://你的用户名.github.io`。填写之后，未列出的 github.io 站点不能再作为返回地址。需要自定义域名上的 Pages 时，把那个 `https://` 源加进同一列表。

本地调试可把 `ALLOW_LOCAL_RETURN` 设为 `"true"`，额外允许 `http://localhost` 和 `http://127.0.0.1`（可带端口）。生产配置保持 `"false"`。

## 权限边界

GitHub App 清单只申请 **Contents: write**（GitHub 会附带读取仓库元数据）。这比经典 OAuth 的 `repo` 范围窄：没有 Issues、Pull Requests 等账号级权限。安装应用时请只选择私有数据仓库。令牌能读写该仓库里的文件，和现在的 PAT 一样，不能缩小到单独的 `reminders.json`。

用户访问令牌大约 8 小时过期，刷新令牌大约 6 个月，用过一次就会轮换。新的 GitHub App 会强制使用会过期的用户令牌。本 Worker 在授权时请求 `offline_access`，以便拿到刷新令牌。

## 自己部署 Worker

Cloudflare 账号登录和 GitHub 上确认创建应用都要人点一次。本仓库没有替你创建 GitHub App，也没有部署到生产 Cloudflare 账号。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/5Reeson/remember-pages-template/tree/main/worker)

按钮会克隆 `worker/` 目录。也可以在本仓库执行：

```sh
npm ci
npx wrangler login
npm run auth:dry-run
npx wrangler deploy --config worker/wrangler.jsonc
```

`wrangler login` 或 Deploy 按钮都会打开 Cloudflare 的登录页。`auth:dry-run` 只检查能否打包，不部署，也不证明线上 KV 或 GitHub 已经可用。

首次部署时可以先填写临时的 client id / client secret。`STATE_SECRET` 用下面的命令生成，至少 32 个字符：

```sh
openssl rand -hex 32
```

KV 命名空间 `AUTH_CODES` 在部署时由 Wrangler 自动创建。部署成功后 Wrangler 可能把命名空间 id 写回 `wrangler.jsonc`。这个 id 不是密钥。

### 密钥和变量

不要把下表右列的值写进仓库。

| 名称 | 存放位置 | 内容 |
| --- | --- | --- |
| `GITHUB_CLIENT_ID` | `wrangler secret put` | GitHub App 的 client id。它会出现在授权地址里，但不是 PAT |
| `GITHUB_CLIENT_SECRET` | `wrangler secret put` | GitHub App 的 client secret |
| `STATE_SECRET` | `wrangler secret put` | `openssl rand -hex 32`。签名登录状态，并加密一次性代码 |
| `ALLOW_LOCAL_RETURN` | `worker/wrangler.jsonc` 的 `vars` | 生产用 `"false"`。只有本地调试才改为 `"true"` |
| `RETURN_TO_ORIGINS` | 同上 | 空字符串表示任意 `https://<名字>.github.io`。否则只允许列出的源 |
| `GITHUB_APP_SLUG` | 同上 | 可选。填写后 Worker 首页显示安装链接 |

本地文件是 `worker/.dev.vars`（已忽略）。示例键名在 `worker/.dev.vars.example`，值是空的。

```sh
npx wrangler secret put GITHUB_CLIENT_ID --config worker/wrangler.jsonc
npx wrangler secret put GITHUB_CLIENT_SECRET --config worker/wrangler.jsonc
npx wrangler secret put STATE_SECRET --config worker/wrangler.jsonc
```

`secret put` 会立刻发布新版本。命令会提示输入，不要把密钥放在命令参数里。

## 用清单创建 GitHub App

Worker 部署完成并写好 `STATE_SECRET` 之后，打开 `https://<你的 Worker 源>/setup`。

1. 选择个人账号，或填写组织名。
2. 点击后进入 GitHub。这是必须由人确认的一步。名称可以改。
3. 清单会预填：Contents 读写、回调 `https://<Worker 源>/callback`、清单回跳 `/setup/callback`、公开应用、关闭 webhook、不在安装时自动开始 OAuth。
4. GitHub 回到 Worker 后，页面显示 client id、client secret、App ID、webhook secret 和私钥。Worker 不保存这一页。
5. 用上面的 `wrangler secret put` 写入 client id 和 client secret。本 Worker 不用私钥和 webhook secret。GitHub 只在这时给出私钥；若要留档，放进密码管理器，不要提交到仓库。
6. 打开页面上的安装链接，只勾选私有数据仓库。

然后在 Pages 的「登录服务地址」填写 `https://<你的 Worker 源>`（不要带路径），再点「使用 GitHub 登录」。第一次授权时，GitHub 会要求安装应用；仍然只选择那个私有仓库。

官方模板站和复制出去的站点可以共用一个已部署的 Worker：各自在页面里填写同一个源，并在自己的浏览器里完成安装和授权。若这个 Worker 设置了 `RETURN_TO_ORIGINS`，不在名单里的站点会被拒绝。

## 页面的内容安全策略

`site/index.html` 在加载其他资源之前，根据 `localStorage` 键 `reminder-pages-auth-origin-v1` 写入 CSP。没保存过登录地址时，`connect-src` 仍只有 `https://api.github.com`。保存之后，额外允许那一个源（以及本地的 `http://localhost` / `http://127.0.0.1`）。不会写成 `*` 或所有 `https:`。

跳转到 Worker 不需要 `connect-src`。从 GitHub 回到 Pages 时页面会重新加载，这时 CSP 已经包含刚保存的源，随后的 `/exchange` 和以后的 `/refresh` 才被允许。

## 还需要人做的事

- 登录 Cloudflare 并部署 Worker。
- 生成并写入 `STATE_SECRET`。
- 打开 `/setup`，在 GitHub 上创建应用，再写入 client id 和 client secret。
- 把应用安装到私有数据仓库，只授予那个仓库。
- 若要给官方 Pages 一个建议地址，部署完成后把 Worker 源公布给访问者。代码里的 `suggestedAuthOrigin` 目前是空字符串，界面不会预填作者的域名。

这些步骤没有在本次改动里执行。
