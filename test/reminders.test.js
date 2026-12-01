import test from "node:test";
import assert from "node:assert/strict";
import { sendReminders } from "../src/reminders.js";
import { notificationWorkflow, pagesSource } from "../site/notification-setup.js";

const now = new Date("2026-12-01T02:00:00Z");
const env = { DATA_REPO: "me/data", DATA_REPO_TOKEN: "test-token" };
const item = (id = "once") => ({
  id, title: "交电费", note: "查看账单", enabled: true,
  createdAt: "2026-11-01T00:00:00Z",
  schedule: { type: "once", at: "2026-12-01T01:00:00Z" },
});

function fixture(reminders = [item()]) {
  const server = {
    metadata: { private: true, has_issues: true, owner: { type: "User", login: "me" } },
    data: { version: 1, timeZone: "Asia/Hong_Kong", reminders },
    ledger: null, issues: [], posts: [], writes: 0, failWrite: false, failWrites: 0, issueStatus: 201,
  };
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
  const file = (data) => ({ sha: `sha-${server.writes}`, content: Buffer.from(JSON.stringify(data)).toString("base64") });
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer test-token");
    const path = url.slice("https://api.github.com/repos/me/data".length);
    if (!path) return json(server.metadata);
    if (path === "/contents/reminders.json") return json(file(server.data));
    if (path === "/contents/deliveries.json") {
      if (options.method === "PUT") {
        if (server.failWrites > 0) { server.failWrites--; return json({}, 409); }
        if (server.failWrite) { server.failWrite = false; return json({}, 409); }
        const body = JSON.parse(options.body);
        server.ledger = JSON.parse(Buffer.from(body.content, "base64").toString("utf8"));
        server.writes++;
        return json({ content: { sha: `sha-${server.writes}` } });
      }
      return server.ledger ? json(file(server.ledger)) : json({}, 404);
    }
    if (path.startsWith("/issues?")) {
      const query = new URL(url).searchParams;
      assert.equal(query.get("state"), "all");
      const start = (Number(query.get("page")) - 1) * 100;
      return json(server.issues.slice(start, start + 100));
    }
    if (path === "/issues" && options.method === "POST") {
      if (server.issueStatus !== 201) return json({}, server.issueStatus);
      const body = JSON.parse(options.body);
      server.posts.push(body);
      const issue = { ...body, number: server.issues.length + 1, html_url: "https://github.com/me/data/issues/1", assignees: body.assignees.map((login) => ({ login })) };
      server.issues.unshift(issue);
      return json(issue, 201);
    }
    throw new Error(`Unexpected request: ${options.method} ${path}`);
  };
  server.run = (options = {}) => sendReminders({ env, fetchImpl, now, log: () => {}, createTransport: () => { throw new Error("GitHub mode must not touch SMTP"); }, ...options });
  return server;
}

test("默认免 SMTP 模式创建私有 Issue、指派并保存记录；重跑不重复", async () => {
  const server = fixture();
  assert.deepEqual(await server.run(), { sent: 1 });
  assert.equal(server.posts[0].title, "提醒：交电费");
  assert.match(server.posts[0].body, /查看账单/);
  assert.match(server.posts[0].body, /<!-- remember-pages:[a-f0-9]{64} -->/);
  assert.deepEqual(server.posts[0].assignees, ["me"]);
  assert.equal(server.ledger.sent.once, "once:2026-12-01T01:00:00Z");
  assert.deepEqual(await server.run(), { sent: 0 });
  assert.equal(server.posts.length, 1);
});

test("Issue 成功但记录失败，重试会找回已关闭 Issue 并补记，不重复创建", async () => {
  const server = fixture();
  server.failWrites = 2;
  await assert.rejects(server.run(), /409/);
  server.issues[0].state = "closed";
  // Put the reminder after 100 unrelated Issues to exercise pagination too.
  server.issues.unshift(...Array.from({ length: 100 }, () => ({ body: "unrelated" })));
  assert.deepEqual(await server.run(), { sent: 0 });
  assert.equal(server.posts.length, 1);
  assert.ok(server.ledger.sent.once);
});

test("每月及每年各周期建新 Issue，同周期重跑不重复", async () => {
  const server = fixture([
    { ...item("monthly"), schedule: { type: "monthly", day: 1, time: "09:00" } },
    { ...item("yearly"), schedule: { type: "yearly", month: 12, day: 1, time: "09:00" } },
  ]);
  assert.equal((await server.run()).sent, 2);
  assert.equal((await server.run()).sent, 0);
  assert.equal((await server.run({ now: new Date("2027-12-01T02:00:00Z") })).sent, 2);
  assert.equal(server.posts.length, 4);
});

test("未到期或已关闭的提醒不创建 Issue", async () => {
  const server = fixture([{ ...item(), enabled: false }, { ...item("future"), schedule: { type: "once", at: "2027-01-01T00:00:00Z" } }]);
  assert.equal((await server.run()).sent, 0);
  assert.equal(server.posts.length, 0);
});

test("拒绝公开仓库，避免提醒内容泄漏", async () => {
  const server = fixture();
  server.metadata.private = false;
  await assert.rejects(server.run(), /私有数据仓库/);
  assert.equal(server.posts.length, 0);
});

test("Issues 关闭或权限不足时失败，不记录为已发送", async () => {
  const server = fixture();
  server.metadata.has_issues = false;
  await assert.rejects(server.run(), /启用 Issues/);
  server.metadata.has_issues = true;
  server.issueStatus = 403;
  await assert.rejects(server.run(), /403/);
  assert.deepEqual(server.ledger.sent, {});
  assert.deepEqual(server.ledger.notifications, {});
  assert.match(server.ledger.status.error, /403/);
});

test("组织仓库须明确收件用户，不能指派给组织", async () => {
  const server = fixture();
  server.metadata.owner.type = "Organization";
  await assert.rejects(server.run(), /REMINDER_ASSIGNEE/);
  await server.run({ env: { ...env, REMINDER_ASSIGNEE: "member" } });
  assert.deepEqual(server.posts[0].assignees, ["member"]);
});

test("SMTP 模式仍发送邮件并使用相同周期记录", async () => {
  const server = fixture();
  const mails = [];
  const smtpEnv = { ...env, REMINDER_CHANNEL: "smtp", SMTP_HOST: "smtp.test", SMTP_PORT: "465", SMTP_USER: "me@test", SMTP_PASS: "fake", SMTP_TO: "me@test" };
  await server.run({ env: smtpEnv, createTransport: async (options) => {
    assert.equal(options.secure, true);
    return { sendMail: async (mail) => mails.push(mail) };
  } });
  assert.equal(mails[0].subject, "提醒：交电费");
  assert.equal(server.posts.length, 0);
  assert.ok(server.ledger.sent.once);
});

test("缺少配置时不请求 GitHub，也不尝试发信", async () => {
  const run = (env) => sendReminders({ env, log: () => {}, fetchImpl: () => { throw new Error("No network expected"); } });
  assert.deepEqual(await run({}), { sent: 0, skipped: true });
  assert.deepEqual(await run({ ...env, REMINDER_CHANNEL: "smtp" }), { sent: 0, skipped: true });
  await assert.rejects(run({ REMINDER_CHANNEL: "invalid" }), /github 或 smtp/);
});

test("不同提前阶段分别记录，一次性邮件不出现下一周期文案", async () => {
  const r = { ...item(), remindBeforeDays: [7, 1, 0] };
  const server = fixture([r]);
  assert.equal((await server.run({ now: new Date("2026-11-24T01:00:00Z") })).sent, 1);
  assert.match(server.posts[0].title, /提前 7 天/);
  assert.equal((await server.run({ now: new Date("2026-11-24T02:00:00Z") })).sent, 0);
  assert.equal((await server.run({ now: new Date("2026-11-30T01:00:00Z") })).sent, 1);
  assert.equal((await server.run()).sent, 1);
  assert.equal(Object.keys(server.ledger.notifications).length, 3);
  assert.doesNotMatch(server.posts[2].body, /下一周期/);
});

test("旧账本迁移不重发已经通知的周期，保留真实自动运行状态", async () => {
  const server = fixture();
  server.ledger = { version: 1, sent: { once: "once:2026-12-01T01:00:00Z" } };
  assert.equal((await server.run({ env: { ...env, GITHUB_EVENT_NAME: "schedule" } })).sent, 0);
  assert.equal(server.posts.length, 0);
  assert.equal(server.ledger.version, 2);
  assert.equal(server.ledger.status.lastScheduledSuccessAt, now.toISOString());
  await server.run({ env: { ...env, GITHUB_EVENT_NAME: "workflow_dispatch" } });
  assert.equal(server.ledger.status.lastScheduledSuccessAt, now.toISOString());
  assert.equal(server.ledger.status.trigger, "workflow_dispatch");
});

test("私有仓库工作流使用机器人 Token 和最小所需权限", () => {
  const workflow = notificationWorkflow("me/pages", "a".repeat(40));
  assert.match(workflow, /contents: write\n  issues: write/);
  assert.match(workflow, /repository: me\/pages/);
  assert.match(workflow, /DATA_REPO_TOKEN: \$\{\{ github.token \}\}/);
  assert.match(workflow, /REMINDER_CHANNEL: github/);
  assert.doesNotMatch(workflow, /SMTP|secrets\./);
  assert.throws(() => notificationWorkflow("bad\nrepo"));
  assert.equal(pagesSource(new URL("https://me.github.io/pages/")), "me/pages");
  assert.equal(pagesSource(new URL("https://me.github.io/")), "me/me.github.io");
});
