import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createAgentService } from "../src/agent-service.js";
import { createReminderServer } from "../src/mcp-server.js";
import { runCli } from "../scripts/reminders-cli.js";
import { repositoryFixture } from "./fixtures/repository.js";

const at = "2026-12-02T01:00:00Z";
const input = { title: "检查订阅续费", note: "看一下账单", schedule: { type: "monthly", day: 15, time: "09:00" }, remindBeforeDays: [7, 0] };
const create = () => {
  const fixture = repositoryFixture();
  return { ...fixture, service: createAgentService({ repository: fixture.repository, now: () => new Date(at) }) };
};

test("Agent 创建、读取、筛选、更新、开关及删除都落同一私有清单", async () => {
  const { state, service } = create();
  const created = await service.execute("create", { reminder: input });
  const id = created.reminder.id;
  assert.ok(id);
  assert.equal(state.data.version, 2);
  assert.match(created.commitUrl, /commit/);
  const listed = await service.execute("list", { query: "续费" });
  assert.equal(listed.reminders.length, 1);
  assert.ok(listed.reminders[0].nextOccurrence);
  assert.ok(listed.reminders[0].nextNotifications.length);
  await service.execute("update", { id, patch: { title: "检查域名续费" } });
  assert.equal(state.data.reminders[0].note, "看一下账单");
  await service.execute("toggle", { id, enabled: false });
  assert.equal((await service.execute("list", { includeDisabled: false })).reminders.length, 0);
  await service.execute("delete", { id });
  assert.equal(state.data.reminders.length, 0);
  assert.ok(state.requests.every((request) => !request.path.includes("issues")));
});

test("完成、跳过、稍后提醒使用共享周期规则且保留其他提醒", async () => {
  const { state, service } = create();
  const first = await service.execute("create", { reminder: { ...input, schedule: { type: "once", at: "2026-12-03T01:00:00Z" } } });
  const second = await service.execute("create", { reminder: input });
  await service.execute("snooze", { id: first.reminder.id, until: "2026-12-04T01:00:00Z" });
  assert.equal(state.data.reminders[0].snooze.until, "2026-12-04T01:00:00Z");
  await service.execute("complete", { id: first.reminder.id });
  assert.ok(state.data.reminders[0].completedAt);
  await service.execute("skip", { id: second.reminder.id });
  assert.ok(state.data.reminders[1].skippedOccurrences.length);
  assert.equal(state.data.reminders.length, 2);
});

test("预设和完整提醒预览可以离线执行，status返回运行记录", async () => {
  const offline = createAgentService({ env: {}, now: () => new Date(at) });
  const presets = await offline.execute("presets");
  assert.ok(presets.presets.length);
  assert.ok(presets.holidays.length);
  const preview = await offline.execute("preview", { reminder: input });
  assert.equal(preview.nextOccurrence.date, "2026-12-15");
  assert.ok(preview.notifications.length);
  const { service } = create();
  const status = await service.execute("status");
  assert.equal(status.lastSuccessAt, "2026-12-02T01:17:00Z");
  assert.equal(status.deliveryStatus.trigger, "schedule");
});

test("未知id、非法开关及改id不会提交", async () => {
  const { state, service } = create();
  await assert.rejects(service.execute("delete", { id: "missing" }), /找不到/);
  const created = await service.execute("create", { reminder: input });
  const writes = state.writes.length;
  await assert.rejects(service.execute("toggle", { id: created.reminder.id, enabled: "false" }), /true 或 false/);
  await assert.rejects(service.execute("update", { id: created.reminder.id, patch: { id: "other" } }), /不能更改/);
  assert.equal(state.writes.length, writes);
});

test("CLI 从stdin读JSON，输出机器可读结果；错误不输出凭证", async () => {
  const { service } = create();
  let output = "", error = "";
  const stdout = { write: (text) => { output += text; } };
  const stderr = { write: (text) => { error += text; } };
  const code = await runCli(["create", "--stdin"], { service, stdin: Readable.from([JSON.stringify(input)]), stdout, stderr });
  assert.equal(code, 0);
  assert.equal(JSON.parse(output).reminder.title, input.title);
  assert.equal(error, "");
  assert.equal(await runCli(["toggle", "missing", "--json", '{"enabled":false}'], { service, stdout, stderr }), 1);
  assert.equal(JSON.parse(error).ok, false);
  assert.doesNotMatch(output + error, /test-secret-token/);
});

test("MCP 实际协议列出11个工具，并通过相同服务写入提醒", async () => {
  const { service, state } = create();
  const server = createReminderServer({ service });
  const client = new Client({ name: "remember-tests", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 11);
    assert.equal(tools.find((tool) => tool.name === "reminders_list").annotations.readOnlyHint, true);
    assert.equal(tools.find((tool) => tool.name === "reminders_delete").annotations.destructiveHint, true);
    const result = await client.callTool({ name: "reminders_create", arguments: { reminder: input } });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.reminder.title, input.title);
    assert.equal(state.data.reminders.length, 1);
    const invalid = await client.callTool({ name: "reminders_toggle", arguments: { id: "whatever", enabled: "yes" } });
    assert.equal(invalid.isError, true);
    assert.equal(state.data.reminders.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test("真实stdio进程可启动、列工具与离线预览；无需配置凭证", async () => {
  const client = new Client({ name: "remember-stdio-tests", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../src/mcp-server.js", import.meta.url).pathname],
    env: { DATA_REPO: "", DATA_REPO_TOKEN: "", GH_TOKEN: "" },
    stderr: "pipe",
  });
  try {
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length, 11);
    const presets = await client.callTool({ name: "reminders_presets", arguments: {} });
    assert.equal(presets.isError, undefined);
    assert.ok(presets.structuredContent.presets.length);
    const unconfigured = await client.callTool({ name: "reminders_list", arguments: {} });
    assert.equal(unconfigured.isError, true);
    assert.equal(unconfigured.structuredContent.error.code, "CONFIGURATION");
  } finally {
    await client.close();
  }
});
