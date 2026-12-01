import assert from "node:assert/strict";
import { GitHubRepository } from "../../src/repository.js";

export function repositoryFixture() {
  const state = {
    private: true,
    data: { version: 1, timeZone: "Asia/Hong_Kong", reminders: [] },
    deliveries: { version: 2, status: { lastSuccessAt: "2026-12-02T01:17:00Z", trigger: "schedule" } },
    sha: "version-1", writes: [], requests: [], conflict: false,
  };
  const repository = new GitHubRepository({ repo: "me/private-data", token: "test-secret-token", fetchImpl: async (url, options) => {
    const path = new URL(url).pathname.replace("/repos/me/private-data", "");
    state.requests.push({ path, method: options.method });
    assert.equal(options.headers.Authorization, "Bearer test-secret-token");
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (path === "") return json({ private: state.private, default_branch: "main" });
    if (path === "/contents/reminders.json") {
      if (options.method === "GET") return json({ sha: state.sha, content: Buffer.from(JSON.stringify(state.data)).toString("base64") });
      const body = JSON.parse(options.body);
      if (state.conflict) return json({}, 409);
      assert.equal(body.sha, state.sha);
      state.writes.push(body);
      state.data = JSON.parse(Buffer.from(body.content, "base64").toString("utf8"));
      state.sha = `version-${state.writes.length + 1}`;
      return json({ content: { sha: state.sha }, commit: { html_url: "https://github.com/me/private-data/commit/test" } });
    }
    if (path === "/contents/deliveries.json") return json({ sha: "deliveries-sha", content: Buffer.from(JSON.stringify(state.deliveries)).toString("base64") });
    throw new Error(`Unexpected request: ${options.method} ${path}`);
  } });
  return { state, repository };
}

