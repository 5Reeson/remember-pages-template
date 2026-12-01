import test from "node:test";
import assert from "node:assert/strict";
import { GitHubRepository } from "../src/repository.js";

import { repositoryFixture } from "./fixtures/repository.js";

test("Agent 每次修改从最新 SHA 读取，并保留无关数据和提交链接", async () => {
  const { state, repository } = repositoryFixture();
  state.data.customSetting = "keep me";
  const result = await repository.updateReminders((data) => ({ ...data, timeZone: "Asia/Tokyo" }), "Agent: update timezone");
  assert.equal(state.data.timeZone, "Asia/Tokyo");
  assert.equal(state.data.customSetting, "keep me");
  assert.equal(state.writes[0].sha, "version-1");
  assert.equal(result.sha, "version-2");
  assert.match(result.commitUrl, /commit\/test/);
  await repository.updateReminders((data) => ({ ...data, timeZone: "Asia/Hong_Kong" }));
  assert.equal(state.writes[1].sha, "version-2");
});

test("公开仓库拒绝读取提醒或写入；长连接中更改为公开也会再次检查", async () => {
  const { state, repository } = repositoryFixture();
  await repository.readReminders();
  state.private = false;
  const count = state.requests.filter((request) => request.path === "/contents/reminders.json").length;
  await assert.rejects(repository.readReminders(), { code: "PRIVATE_REPOSITORY_REQUIRED" });
  await assert.rejects(repository.readDeliveries(), { code: "PRIVATE_REPOSITORY_REQUIRED" });
  await assert.rejects(repository.write("reminders.json", state.data, state.sha, "update"), { code: "PRIVATE_REPOSITORY_REQUIRED" });
  assert.equal(state.requests.filter((request) => request.path === "/contents/reminders.json").length, count);
});

test("并发冲突明确返回409，不覆盖其他设备的数据，也不泄露 Token", async () => {
  const { state, repository } = repositoryFixture();
  state.conflict = true;
  await assert.rejects(repository.updateReminders((data) => data), (error) => {
    assert.equal(error.code, "GITHUB_CONFLICT");
    assert.equal(error.status, 409);
    assert.doesNotMatch(error.message, /test-secret-token/);
    return true;
  });
  assert.equal(state.writes.length, 0);
});

test("缺配置不发请求，且 Agent 无法直接改发送账本", async () => {
  assert.throws(() => new GitHubRepository({}), /DATA_REPO/);
  assert.throws(() => new GitHubRepository({ repo: "me/private-data" }), /DATA_REPO_TOKEN/);
  const { state, repository } = repositoryFixture();
  await assert.rejects(repository.write("deliveries.json", {}, "sha", "update"), { code: "INVALID_FILE" });
  assert.equal(state.requests.length, 0);
});
