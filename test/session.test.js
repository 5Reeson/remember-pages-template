import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { accessTokenStillValid, createFlow, exchangeRequest, githubRecord, loginUrl, normalizeAuthOrigin, pagesReturnTo, parseAuthHash, patRecord, refreshRequest, sessionFromTokenResponse, shouldRefresh, suggestedAuthOrigin } from "../site/lib/session.js";

test("个人访问令牌记录保持原来的两个字段", () => {
  assert.deepEqual(patRecord("ada/reminder-data", "github_pat_example"), { repo: "ada/reminder-data", token: "github_pat_example" });
  assert.equal(suggestedAuthOrigin, "");
});

test("登录服务地址可以改成自己的 Worker，但不会接受任意协议", () => {
  assert.equal(normalizeAuthOrigin(" https://auth.example/login "), "https://auth.example");
  assert.equal(normalizeAuthOrigin("http://127.0.0.1:8787/callback"), "http://127.0.0.1:8787");
  for (const value of ["http://evil.example", "javascript:alert(1)", "https://user:pass@auth.example", ""]) {
    assert.equal(normalizeAuthOrigin(value), "");
  }
});

test("返回片段只读取一次性代码，忽略直接放进 URL 的令牌", () => {
  const flow = createFlow();
  assert.match(flow, /^[A-Za-z0-9_-]{22}$/);
  const code = "a".repeat(43);
  assert.deepEqual(parseAuthHash(`#remember_auth=${code}&flow=${flow}`), { code, flow });
  assert.equal(parseAuthHash("#access_token=ghu_test_access_token&refresh_token=ghr_test_refresh_token"), null);
});

test("GitHub 会话在过期前两分钟才刷新，仍有效的访问令牌可以离开登录服务继续使用", () => {
  const fresh = githubRecord({ repo: "ada/data", token: "ghu_test_access_token", authOrigin: "https://auth.example", expiresIn: 28800, refreshToken: "ghr_test_refresh_token", refreshExpiresIn: 100, now: 1_000 });
  assert.equal(shouldRefresh(fresh, 1_000), false);
  assert.equal(accessTokenStillValid(fresh, 1_000), true);
  const due = githubRecord({ repo: "ada/data", token: "ghu_test_access_token", authOrigin: "https://auth.example", expiresIn: 120, refreshToken: "ghr_test_refresh_token", now: 0 });
  assert.equal(shouldRefresh(due, 0), true);
  assert.equal(shouldRefresh(patRecord("ada/data", "github_pat_example"), 0), false);
  const almost = { ...due, expiresAt: 5_000 + 15_001 };
  assert.equal(accessTokenStillValid(almost, 5_000), true);
  assert.equal(accessTokenStillValid({ ...almost, expiresAt: 5_000 + 15_000 }, 5_000), false);
  const rotated = sessionFromTokenResponse(due, { access_token: "ghu_rotated_token", expires_in: 28800, refresh_token: "ghr_rotated_token", refresh_token_expires_in: 50 }, 500);
  assert.equal(rotated.token, "ghu_rotated_token");
  assert.equal(rotated.refreshToken, "ghr_rotated_token");
  assert.equal(rotated.expiresAt, 500 + 28800 * 1000);
  assert.equal(rotated.auth, "github");
});

test("换令牌和刷新请求只携带令牌，不携带提醒内容", () => {
  const flow = "browser-flow-012345";
  const url = new URL(loginUrl("https://auth.example/unused", pagesReturnTo("https://ada.github.io/app/#remember_auth=old"), flow));
  assert.equal(url.origin + url.pathname, "https://auth.example/login");
  assert.equal(url.searchParams.get("return_to"), "https://ada.github.io/app/");
  assert.equal(url.searchParams.get("flow"), flow);
  const exchange = exchangeRequest("https://auth.example", "a".repeat(32));
  assert.deepEqual(JSON.parse(exchange.init.body), { code: "a".repeat(32) });
  const refresh = refreshRequest({ authOrigin: "https://auth.example", refreshToken: "ghr_test_refresh_token" });
  assert.deepEqual(JSON.parse(refresh.init.body), { refresh_token: "ghr_test_refresh_token" });
  assert.equal(exchange.url, "https://auth.example/exchange");
  assert.equal(refresh.url, "https://auth.example/refresh");
});

test("页面 CSP 默认只连接 api.github.com，并给已保存的登录源留出一个位置", () => {
  const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /^\s*<meta http-equiv="Content-Security-Policy"/m);
  assert.match(html, /connect-src https:\/\/api\.github\.com" \+ extra \+/);
  assert.doesNotMatch(html, /connect-src \*/);
  assert.match(html, /id="token"/);
  assert.match(html, /id="github-login"/);
  assert.match(html, /id="auth-origin"/);
  assert.doesNotMatch(html, /workers\.dev/);
});
