import { appManifest, convertManifest, exchangeCode, refreshAccessToken } from "./github.js";
import { createPkce, openState, pageOriginAllowed, randomToken, seal, signState, unseal, validateReturnTo } from "./policy.js";

const FLOW = /^[A-Za-z0-9_-]{16,128}$/;
const HANDOFF = /^[A-Za-z0-9_-]{20,200}$/;

function fetchImpl(env) {
  return typeof env.fetchImpl === "function" ? env.fetchImpl : fetch;
}

function secretsReady(env) {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.STATE_SECRET && env.STATE_SECRET.length >= 32 && env.AUTH_CODES);
}

function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

function safeCode(value) {
  return typeof value === "string" && /^[a-z0-9_]{1,40}$/.test(value) ? value : "error";
}

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function baseHeaders(extra = {}) {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex",
    ...extra,
  };
}

function html(body, status = 200, csp = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'") {
  const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>记得 · 登录服务</title><style>body{font:15px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#243026}code,pre{font-family:ui-monospace,monospace}pre{white-space:pre-wrap;word-break:break-word;background:#f4f6f1;padding:12px}a{color:#365c3b}</style>${body}`;
  return new Response(page, { status, headers: baseHeaders({ "content-type": "text/html; charset=utf-8", "content-security-policy": csp }) });
}

function text(message, status) {
  return html(`<p>${escapeHtml(message)}</p>`, status);
}

function json(data, status, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: baseHeaders({ "content-type": "application/json; charset=utf-8", ...extra }) });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!pageOriginAllowed(origin, env)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "Content-Type, Accept",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

function redirectHash(returnTo, params) {
  const url = new URL(returnTo);
  url.hash = new URLSearchParams(params).toString();
  return url.toString();
}

async function readJson(request) {
  const textBody = await request.text();
  if (textBody.length > 4000) {
    const error = new Error("body_too_large");
    error.status = 413;
    throw error;
  }
  try {
    return JSON.parse(textBody || "{}");
  } catch {
    const error = new Error("invalid_json");
    error.status = 400;
    throw error;
  }
}

function installUrl(env) {
  return /^[A-Za-z0-9-]+$/.test(env.GITHUB_APP_SLUG || "") ? `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new` : "";
}

function home(env) {
  const install = installUrl(env);
  return html(`<h1>记得 · 登录服务</h1>
    <p>这个 Worker 只为 GitHub Pages 上的「记得」换取和刷新 GitHub App 用户令牌。页面拿到令牌后直接访问 api.github.com。这里不代理仓库接口，也不读取或保存 reminders.json / deliveries.json。</p>
    <p>默认连接方式仍然是浏览器里的个人访问令牌。只有用户点击 GitHub 登录时才会来到这里。</p>
    ${install ? `<p><a href="${escapeHtml(install)}">安装 GitHub App</a>（只选择私有数据仓库）</p>` : ""}
    <p><a href="/setup">创建 GitHub App</a> · <a href="/health">健康检查</a></p>`);
}

function health(env) {
  return json({ ok: true, configured: secretsReady(env) });
}

async function login(request, env) {
  if (!secretsReady(env)) return text("登录服务还没有配置 GITHUB_CLIENT_ID、GITHUB_CLIENT_SECRET 和至少 32 位的 STATE_SECRET。", 503);
  const url = new URL(request.url);
  const returnTo = validateReturnTo(url.searchParams.get("return_to"), env);
  const flow = url.searchParams.get("flow") || "";
  if (!returnTo) return text("返回地址无效。目前只允许 https://*.github.io 上的页面。", 400);
  if (!FLOW.test(flow)) return text("缺少登录校验参数。请从页面上的 GitHub 登录按钮重新开始。", 400);
  const { verifier, challenge } = await createPkce();
  const nonce = randomToken(16);
  const payload = { purpose: "login", exp: Math.floor(Date.now() / 1000) + 600, nonce, returnTo: returnTo.href, flow };
  await env.AUTH_CODES.put(`p:${nonce}`, await seal({ verifier, returnTo: returnTo.href, flow }, env.STATE_SECRET), { expirationTtl: 600 });
  const state = await signState(payload, env.STATE_SECRET);
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", `${url.origin}/callback`);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("scope", "offline_access");
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  authorize.searchParams.set("allow_signup", "false");
  log("login", { host: returnTo.host });
  return Response.redirect(authorize.toString(), 302);
}

async function callback(request, env) {
  if (!secretsReady(env)) return text("登录服务还没有完成配置。", 503);
  const url = new URL(request.url);
  const state = await openState(url.searchParams.get("state"), env.STATE_SECRET, env, "login");
  if (!state) return text("登录状态无效或已过期。请从页面重新发起 GitHub 登录。", 400);
  const sealed = await env.AUTH_CODES.get(`p:${state.nonce}`);
  await env.AUTH_CODES.delete(`p:${state.nonce}`);
  let pending = null;
  try { pending = sealed ? await unseal(sealed, env.STATE_SECRET) : null; } catch { pending = null; }
  if (!pending || pending.returnTo !== state.returnTo || pending.flow !== state.flow || !pending.verifier) {
    return text("登录状态无效或已过期。请从页面重新发起 GitHub 登录。", 400);
  }
  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    const code = oauthError === "access_denied" ? "access_denied" : "server_error";
    log("login_denied", { reason: safeCode(oauthError) });
    return Response.redirect(redirectHash(state.returnTo, { remember_auth_error: code, flow: state.flow }), 302);
  }
  try {
    const tokens = await exchangeCode(fetchImpl(env), {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
      code: url.searchParams.get("code"),
      redirectUri: `${url.origin}/callback`,
      codeVerifier: pending.verifier,
    });
    const handoff = randomToken(32);
    await env.AUTH_CODES.put(`c:${handoff}`, await seal(tokens, env.STATE_SECRET), { expirationTtl: 120 });
    log("handoff", { host: new URL(state.returnTo).host });
    return Response.redirect(redirectHash(state.returnTo, { remember_auth: handoff, flow: state.flow }), 302);
  } catch (error) {
    log("exchange_failed", { reason: safeCode(error instanceof Error ? error.message : "") });
    return Response.redirect(redirectHash(state.returnTo, { remember_auth_error: "server_error", flow: state.flow }), 302);
  }
}

async function exchange(request, env) {
  const cors = corsHeaders(request, env);
  if (!cors) return json({ error: "origin_not_allowed" }, 403);
  if (!secretsReady(env)) return json({ error: "auth_not_configured" }, 503, cors);
  const body = await readJson(request);
  const code = body?.code;
  if (typeof code !== "string" || !HANDOFF.test(code)) return json({ error: "invalid_code" }, 400, cors);
  const sealed = await env.AUTH_CODES.get(`c:${code}`);
  await env.AUTH_CODES.delete(`c:${code}`);
  let tokens = null;
  try { tokens = sealed ? await unseal(sealed, env.STATE_SECRET) : null; } catch { tokens = null; }
  if (!tokens?.access_token) return json({ error: "code_not_found" }, 400, cors);
  log("exchange");
  return json(tokens, 200, cors);
}

async function refresh(request, env) {
  const cors = corsHeaders(request, env);
  if (!cors) return json({ error: "origin_not_allowed" }, 403);
  if (!secretsReady(env)) return json({ error: "auth_not_configured" }, 503, cors);
  const body = await readJson(request);
  const refreshToken = body?.refresh_token;
  if (typeof refreshToken !== "string" || refreshToken.length < 10 || refreshToken.length > 500 || /\s/.test(refreshToken)) {
    return json({ error: "invalid_refresh_token" }, 400, cors);
  }
  try {
    const tokens = await refreshAccessToken(fetchImpl(env), {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
      refreshToken,
    });
    log("refresh");
    return json(tokens, 200, cors);
  } catch (error) {
    log("refresh_failed", { reason: safeCode(error instanceof Error ? error.message : "") });
    return json({ error: "refresh_failed" }, 400, cors);
  }
}

function options(request, env) {
  const cors = corsHeaders(request, env);
  if (!cors) return json({ error: "origin_not_allowed" }, 403);
  return new Response(null, { status: 204, headers: baseHeaders(cors) });
}

async function setup(request, env) {
  if (!env.STATE_SECRET || env.STATE_SECRET.length < 32) return text("请先配置至少 32 位的 STATE_SECRET，再创建 GitHub App。", 503);
  const origin = new URL(request.url).origin;
  const state = await signState({ purpose: "manifest", exp: Math.floor(Date.now() / 1000) + 3600, nonce: randomToken(16) }, env.STATE_SECRET);
  const manifest = escapeHtml(JSON.stringify(appManifest(origin)));
  const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action https://github.com; base-uri 'none'";
  return html(`<h1>创建 GitHub App</h1>
    <p>下一步会打开 GitHub。你需要在那里确认创建应用。权限已预填为所选仓库的 Contents 读写，回调地址是这个 Worker，不是 Pages 站点。</p>
    <p>创建完成后，密钥只在下一页显示一次。这个 Worker 不会保存它们，也不会使用私钥去读取仓库。</p>
    <form method="post" action="https://github.com/settings/apps/new">
      <input type="hidden" name="manifest" value="${manifest}">
      <input type="hidden" name="state" value="${escapeHtml(state)}">
      <label>GitHub 组织（可选，留空则创建在个人账号下）<br><input id="org" autocomplete="off"></label>
      <p><button type="submit">在 GitHub 上创建应用</button></p>
    </form>
    <script>
      document.querySelector("form").addEventListener("submit", (event) => {
        const org = document.querySelector("#org").value.trim();
        if (!org) return;
        if (!/^[A-Za-z0-9-]+$/.test(org)) { event.preventDefault(); alert("组织名只使用字母、数字和连字符。"); return; }
        event.currentTarget.action = "https://github.com/organizations/" + org + "/settings/apps/new";
      });
    </script>`, 200, csp);
}

async function setupCallback(request, env) {
  if (!env.STATE_SECRET || env.STATE_SECRET.length < 32) return text("STATE_SECRET 尚未配置。", 503);
  const url = new URL(request.url);
  const state = await openState(url.searchParams.get("state"), env.STATE_SECRET, env, "manifest");
  if (!state) return text("创建应用的状态无效或已过期。请从 /setup 重新开始。", 400);
  const code = url.searchParams.get("code") || "";
  try {
    const app = await convertManifest(fetchImpl(env), code);
    const slug = /^[A-Za-z0-9-]+$/.test(app.slug) ? app.slug : "";
    const install = slug ? `https://github.com/apps/${slug}/installations/new` : "";
    log("manifest_created", { slug });
    return html(`<h1>GitHub App 已创建</h1>
      <p>下面的密钥只这一次显示。关闭页面前，用交互式命令写入 Worker。不要把它们提交到仓库，不要写进 Pages，也不要发给别人。这个 Worker 不保存这份结果。</p>
      <p>本服务只使用 client id 和 client secret 交换用户令牌。私钥和 webhook secret 不会被用到；GitHub 不会再次显示私钥，如果要留档请保存在密码管理器，而不是代码仓库。</p>
      ${install ? `<p>安装到私有数据仓库（只选那一个仓库）：<a href="${escapeHtml(install)}">${escapeHtml(install)}</a></p>` : ""}
      <p>可选：把应用 slug 写到 wrangler 的 <code>GITHUB_APP_SLUG</code>，首页会显示安装链接。slug：<code>${escapeHtml(slug || "（没有）")}</code></p>
      <h2>GITHUB_CLIENT_ID</h2><pre>${escapeHtml(app.client_id)}</pre>
      <h2>GITHUB_CLIENT_SECRET</h2><pre>${escapeHtml(app.client_secret)}</pre>
      <h2>App ID</h2><pre>${escapeHtml(app.id ?? "")}</pre>
      <h2>Webhook secret（本 Worker 不使用）</h2><pre>${escapeHtml(app.webhook_secret || "（空）")}</pre>
      <h2>私钥 PEM（本 Worker 不使用）</h2><pre>${escapeHtml(app.pem || "（空）")}</pre>
      <h2>写入命令</h2>
      <pre>npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET</pre>
      <p>如果 STATE_SECRET 已经配置，不要为了这次创建而更换它。</p>`);
  } catch (error) {
    log("manifest_failed", { reason: safeCode(error instanceof Error ? error.message : "") });
    return text("没能换取 GitHub App 配置。请从 /setup 重新创建。", 400);
  }
}

function webhook() {
  return new Response(null, { status: 204, headers: baseHeaders() });
}

export async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  try {
    if (request.method === "GET" && path === "/") return home(env);
    if (request.method === "GET" && path === "/health") return health(env);
    if (request.method === "GET" && path === "/login") return login(request, env);
    if (request.method === "GET" && path === "/callback") return callback(request, env);
    if (request.method === "POST" && path === "/exchange") return exchange(request, env);
    if (request.method === "POST" && path === "/refresh") return refresh(request, env);
    if (request.method === "OPTIONS" && (path === "/exchange" || path === "/refresh")) return options(request, env);
    if (request.method === "GET" && path === "/setup") return setup(request, env);
    if (request.method === "GET" && path === "/setup/callback") return setupCallback(request, env);
    if (request.method === "POST" && path === "/webhook") return webhook();
    return text("没有这个地址。", 404);
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    log("request_failed", { path, reason: safeCode(error instanceof Error ? error.message : "") });
    const cors = request.method === "POST" ? corsHeaders(request, env) : null;
    if (request.method === "POST") return json({ error: status === 500 ? "server_error" : safeCode(error.message) }, status, cors || {});
    return text("登录服务暂时不能完成这个请求。", status);
  }
}

export default { fetch: handle };
