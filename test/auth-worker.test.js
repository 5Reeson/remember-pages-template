import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appManifest, publicToken } from "../worker/src/github.js";
import { handle } from "../worker/src/index.js";
import { openState, originAllowed, seal, signState, unseal, validateReturnTo } from "../worker/src/policy.js";

const SECRET = "test-state-secret-with-32-bytes-min";

function memoryKv() {
  const map = new Map();
  return {
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { map.set(key, String(value)); },
    async delete(key) { map.delete(key); },
    dump() { return [...map.entries()]; },
  };
}

function testEnv(overrides = {}) {
  return {
    AUTH_CODES: memoryKv(),
    GITHUB_CLIENT_ID: "Iv1.testclient",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    STATE_SECRET: SECRET,
    ALLOW_LOCAL_RETURN: "false",
    RETURN_TO_ORIGINS: "",
    GITHUB_APP_SLUG: "",
    fetchImpl: async () => { throw new Error("unexpected_fetch"); },
    ...overrides,
  };
}

function tokenPayload(overrides = {}) {
  return {
    access_token: "ghu_test_access_token",
    expires_in: 28800,
    refresh_token: "ghr_test_refresh_token",
    refresh_token_expires_in: 15897600,
    token_type: "bearer",
    ...overrides,
  };
}

test("return_to 只接受单个标签的 github.io，并拒绝开放重定向", () => {
  const allowed = validateReturnTo("https://Ada.GitHub.io/remember-pages-template/index.html?ok=1", {});
  assert.equal(allowed.href, "https://ada.github.io/remember-pages-template/index.html?ok=1");
  for (const value of [
    "http://ada.github.io/app",
    "https://github.io/app",
    "https://a.b.github.io/app",
    "https://ada.github.io.evil.com/app",
    "https://evil.com",
    "https://user:pass@ada.github.io/app",
    "https://ada.github.io:444/app",
    "https://-bad.github.io/app",
    "https://bad-.github.io/app",
    "javascript:alert(1)",
    "",
  ]) assert.equal(validateReturnTo(value, {}), null, value);
  assert.equal(validateReturnTo("http://127.0.0.1:8000/index.html", { ALLOW_LOCAL_RETURN: "true" }).origin, "http://127.0.0.1:8000");
  assert.equal(validateReturnTo("http://127.0.0.1:8000/index.html", {}), null);
  assert.equal(originAllowed(new URL("https://reminders.example"), {}), false);
  assert.equal(originAllowed(new URL("https://reminders.example"), { RETURN_TO_ORIGINS: "https://reminders.example" }), true);
  assert.equal(originAllowed(new URL("https://bob.github.io"), { RETURN_TO_ORIGINS: "https://ada.github.io" }), false);
});

test("登录状态被篡改或过期后不能通过", async () => {
  const state = await signState({ purpose: "login", exp: Math.floor(Date.now() / 1000) + 60, nonce: "nonce-value-012345", returnTo: "https://ada.github.io/app", flow: "flow-value-012345" }, SECRET);
  const [body, signature] = state.split(".");
  const tampered = `${body.slice(0, -2)}aa.${signature}`;
  assert.equal(await openState(tampered, SECRET, {}, "login"), null);
  const expired = await signState({ purpose: "login", exp: Math.floor(Date.now() / 1000) - 5, nonce: "nonce-value-012345", returnTo: "https://ada.github.io/app", flow: "flow-value-012345" }, SECRET);
  assert.equal(await openState(expired, SECRET, {}, "login"), null);
});

test("一次性密文不包含令牌明文", async () => {
  const sealed = await seal(tokenPayload(), SECRET);
  assert.doesNotMatch(sealed, /ghu_test_access_token|ghr_test_refresh_token/);
  assert.deepEqual(await unseal(sealed, SECRET), tokenPayload());
});

test("GitHub 登录往返只把一次性代码放进片段，刷新不读取仓库", async () => {
  const calls = [];
  const env = testEnv({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), body: String(options.body) });
      assert.equal(String(url), "https://github.com/login/oauth/access_token");
      assert.doesNotMatch(String(options.body), /reminders|deliveries|\/repos\//);
      return Response.json(tokenPayload());
    },
  });
  const flow = "browser-flow-012345";
  const returnTo = "https://ada.github.io/remember-pages-template/";
  const started = await handle(new Request(`https://auth.example/login?return_to=${encodeURIComponent(returnTo)}&flow=${flow}`), env);
  assert.equal(started.status, 302);
  const authorize = new URL(started.headers.get("location"));
  assert.equal(authorize.origin + authorize.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(authorize.searchParams.get("redirect_uri"), "https://auth.example/callback");
  assert.equal(authorize.searchParams.get("scope"), "offline_access");
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorize.searchParams.get("client_id"), "Iv1.testclient");
  assert.doesNotMatch(authorize.toString(), /test-client-secret|ghu_|ghr_|code_verifier/);
  assert.equal(calls.length, 0);
  const stored = env.AUTH_CODES.dump().map(([, value]) => value).join("\n");
  assert.doesNotMatch(stored, /test-client-secret/);

  const callback = await handle(new Request(`https://auth.example/callback?code=github-auth-code&state=${encodeURIComponent(authorize.searchParams.get("state"))}`), env);
  assert.equal(callback.status, 302);
  const back = new URL(callback.headers.get("location"));
  assert.equal(`${back.origin}${back.pathname}${back.search}`, returnTo);
  assert.equal(back.origin, "https://ada.github.io");
  assert.equal(back.search, "");
  assert.doesNotMatch(back.href, /ghu_|ghr_|access_token|refresh_token|test-client-secret/);
  const handoff = new URLSearchParams(back.hash.slice(1));
  assert.match(handoff.get("remember_auth"), /^[A-Za-z0-9_-]{20,}$/);
  assert.equal(handoff.get("flow"), flow);
  assert.match(calls[0].body, /code_verifier=/);
  assert.match(calls[0].body, /client_secret=test-client-secret/);
  assert.doesNotMatch(calls[0].body, /grant_type=refresh_token/);

  const exchange = await handle(new Request("https://auth.example/exchange", {
    method: "POST",
    headers: { Origin: "https://ada.github.io", "Content-Type": "application/json" },
    body: JSON.stringify({ code: handoff.get("remember_auth"), path: "reminders.json" }),
  }), env);
  assert.equal(exchange.status, 200);
  assert.equal(exchange.headers.get("access-control-allow-origin"), "https://ada.github.io");
  const issued = await exchange.json();
  assert.equal(issued.access_token, "ghu_test_access_token");
  assert.equal(issued.refresh_token, "ghr_test_refresh_token");
  assert.equal(calls.length, 1);
  const again = await handle(new Request("https://auth.example/exchange", {
    method: "POST",
    headers: { Origin: "https://ada.github.io", "Content-Type": "application/json" },
    body: JSON.stringify({ code: handoff.get("remember_auth") }),
  }), env);
  assert.equal(again.status, 400);

  const refresh = await handle(new Request("https://auth.example/refresh", {
    method: "POST",
    headers: { Origin: "https://ada.github.io", "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: "ghr_test_refresh_token", path: "deliveries.json" }),
  }), env);
  assert.equal(refresh.status, 200);
  assert.equal(calls.length, 2);
  assert.match(calls[1].body, /grant_type=refresh_token/);
  assert.equal(calls.every((call) => call.url === "https://github.com/login/oauth/access_token"), true);
  assert.equal(env.AUTH_CODES.dump().length, 0);
});

test("错误来源不能换走令牌，仓库路径也不是 Worker 路由", async () => {
  const env = testEnv();
  const denied = await handle(new Request("https://auth.example/exchange", {
    method: "POST",
    headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    body: JSON.stringify({ code: "a".repeat(32) }),
  }), env);
  assert.equal(denied.status, 403);
  const missing = await handle(new Request("https://auth.example/repos/octo/data/contents/reminders.json"), env);
  assert.equal(missing.status, 404);
  const preflight = await handle(new Request("https://auth.example/refresh", { method: "OPTIONS", headers: { Origin: "https://ada.github.io" } }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://ada.github.io");
  const blocked = await handle(new Request("https://auth.example/login?return_to=https%3A%2F%2Fada.github.io.evil.com%2Fsteal&flow=browser-flow-012345"), env);
  assert.equal(blocked.status, 400);
  assert.equal(blocked.headers.get("location"), null);
});

test("清单只申请 Contents 写权限，回调留在 Worker", () => {
  const manifest = appManifest("https://auth.example");
  assert.deepEqual(manifest.default_permissions, { contents: "write" });
  assert.deepEqual(manifest.default_events, []);
  assert.equal(manifest.hook_attributes.active, false);
  assert.equal(manifest.request_oauth_on_install, false);
  assert.deepEqual(manifest.callback_urls, ["https://auth.example/callback"]);
  assert.equal(manifest.public, true);
  assert.equal(publicToken(tokenPayload()).token_type, "bearer");
  assert.throws(() => publicToken({ error: "bad_refresh_token" }), /bad_refresh_token/);
});

test("创建应用的页面不预置密钥，回调只展示 GitHub 返回的结果", async () => {
  const env = testEnv({ GITHUB_CLIENT_ID: "", GITHUB_CLIENT_SECRET: "" });
  const page = await handle(new Request("https://auth.example/setup"), env);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /https:\/\/github.com\/settings\/apps\/new/);
  assert.match(html, /https:\/\/auth\.example\/callback/);
  assert.doesNotMatch(html, /test-client-secret|BEGIN/);
  const state = html.match(/name="state" value="([^"]+)"/)[1];
  env.fetchImpl = async (url) => {
    assert.equal(url, "https://api.github.com/app-manifests/manifest-code/conversions");
    return Response.json({
      id: 123,
      slug: "remember-pages",
      name: "Remember Pages",
      html_url: "https://github.com/apps/remember-pages",
      client_id: "Iv1.testclient",
      client_secret: "generated-client-secret",
      webhook_secret: "generated-webhook-secret",
      pem: "-----BEGIN RSA PRIVATE KEY-----\nsecret\n-----END RSA PRIVATE KEY-----",
    });
  };
  const created = await handle(new Request(`https://auth.example/setup/callback?code=manifest-code&state=${encodeURIComponent(state)}`), env);
  const body = await created.text();
  assert.equal(created.status, 200);
  assert.match(body, /generated-client-secret/);
  assert.match(body, /wrangler secret put GITHUB_CLIENT_SECRET/);
  assert.match(body, /https:\/\/github.com\/apps\/remember-pages\/installations\/new/);
  assert.equal(env.AUTH_CODES.dump().some(([, value]) => value.includes("generated-client-secret")), false);
  const webhook = await handle(new Request("https://auth.example/webhook", { method: "POST", body: '{"reminders.json":true}' }), env);
  assert.equal(webhook.status, 204);
});

test("未配置密钥时登录失败，已有 PAT 不依赖这里", async () => {
  const env = testEnv({ GITHUB_CLIENT_SECRET: "" });
  const response = await handle(new Request("https://auth.example/login?return_to=https%3A%2F%2Fada.github.io%2Fapp&flow=browser-flow-012345"), env);
  assert.equal(response.status, 503);
  const health = await handle(new Request("https://auth.example/health"), env);
  assert.deepEqual(await health.json(), { ok: true, configured: false });
});

test("Worker 配置和源码不包含密钥，也不代理仓库内容", () => {
  const config = readFileSync(new URL("../worker/wrangler.jsonc", import.meta.url), "utf8");
  const github = readFileSync(new URL("../worker/src/github.js", import.meta.url), "utf8");
  assert.doesNotMatch(config, /GITHUB_CLIENT_SECRET|ghu_|ghr_|github_pat_/);
  assert.match(config, /AUTH_CODES/);
  assert.match(config, /"traces": \{ "enabled": true/);
  assert.doesNotMatch(github, /api\.github\.com\/repos|\/contents\/|reminders\.json/);
  assert.match(github, /https:\/\/github.com\/login\/oauth\/access_token/);
  assert.match(github, /app-manifests/);
});
