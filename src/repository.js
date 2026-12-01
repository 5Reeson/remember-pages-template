import { validateData } from "../site/lib/model.js";

export class RepositoryError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = "RepositoryError";
    this.code = code;
    this.status = status;
  }
}

export class GitHubRepository {
  constructor({ repo, token, fetchImpl = fetch } = {}) {
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      throw new RepositoryError("请设置 DATA_REPO，格式为 owner/repo", "CONFIGURATION");
    }
    if (!token) throw new RepositoryError("请设置 DATA_REPO_TOKEN 或 GH_TOKEN", "CONFIGURATION");
    this.repo = repo;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  async request(path, { method = "GET", body, allowMissing = false } = {}) {
    let response;
    try {
      response = await this.fetchImpl(`https://api.github.com/repos/${this.repo}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new RepositoryError("无法连接 GitHub，请检查网络后重试", "NETWORK");
    }
    if (response.status === 404 && allowMissing) return null;
    if (response.status === 409) {
      throw new RepositoryError("仓库内容已被别处修改，请重新读取后重试", "GITHUB_CONFLICT", 409);
    }
    if (!response.ok) {
      throw new RepositoryError(`GitHub 请求失败：HTTP ${response.status}；请检查仓库名与 Token 的 Contents 权限`, "GITHUB_REQUEST", response.status);
    }
    return response.json();
  }

  async assertPrivate() {
    const metadata = await this.request("");
    if (!metadata.private) {
      throw new RepositoryError("仅允许使用私有提醒数据仓库", "PRIVATE_REPOSITORY_REQUIRED");
    }
    return metadata;
  }

  async read(name, fallback) {
    if (!["reminders.json", "deliveries.json"].includes(name)) {
      throw new RepositoryError("只能读取提醒清单或通知记录", "INVALID_FILE");
    }
    await this.assertPrivate();
    const file = await this.request(`/contents/${name}`, { allowMissing: true });
    if (!file) return { data: structuredClone(fallback), sha: null };
    return {
      data: JSON.parse(Buffer.from(file.content, "base64").toString("utf8")),
      sha: file.sha,
    };
  }

  async readReminders() {
    const result = await this.read("reminders.json", { version: 2, timeZone: "Asia/Hong_Kong", reminders: [] });
    validateData(result.data);
    return result;
  }

  readDeliveries() {
    return this.read("deliveries.json", { version: 2, sent: {}, notifications: {}, status: null });
  }

  async write(name, data, sha, message) {
    if (name !== "reminders.json") throw new RepositoryError("Agent 仅能修改提醒清单，不能修改通知记录", "INVALID_FILE");
    validateData(data);
    await this.assertPrivate();
    const result = await this.request("/contents/reminders.json", {
      method: "PUT",
      body: {
        message,
        content: Buffer.from(`${JSON.stringify(data, null, 2)}\n`).toString("base64"),
        ...(sha ? { sha } : {}),
      },
    });
    return { data, sha: result.content.sha, commitUrl: result.commit?.html_url || null };
  }

  async updateReminders(mutator, message = "Update reminders from Agent") {
    const { data, sha } = await this.readReminders();
    const next = await mutator(structuredClone(data));
    validateData(next);
    return this.write("reminders.json", next, sha, message);
  }
}

export function repositoryFromEnv(env = process.env) {
  return new GitHubRepository({ repo: env.DATA_REPO, token: env.DATA_REPO_TOKEN || env.GH_TOKEN });
}
