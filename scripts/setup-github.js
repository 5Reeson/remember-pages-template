import { execFileSync } from "node:child_process";
import { notificationWorkflow } from "../site/notification-setup.js";

const repo = process.argv[2];
const sourceRepo = process.argv[3] || "5Reeson/remember-pages-template";
if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  throw new Error("用法：npm run setup:github -- 用户名/reminder-data [公开的程序仓库]");
}
notificationWorkflow(sourceRepo); // Validate before using the API path.
const gh = (args, input) => execFileSync("gh", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
const api = (path, body) => JSON.parse(gh(["api", path, ...(body ? ["--method", "PUT", "--input", "-"] : [])], body ? JSON.stringify(body) : undefined));
function optional(path) {
  try { return api(path); }
  catch (error) {
    if (error.stdout && JSON.parse(error.stdout).status === "404") return null;
    throw error;
  }
}

const ref = gh(["api", `repos/${sourceRepo}/commits/main`, "--jq", ".sha"]);
const workflow = notificationWorkflow(sourceRepo, ref);
let metadata = optional(`repos/${repo}`);
if (!metadata) {
  gh(["repo", "create", repo, "--private", "--add-readme", "--description", "记得：私有提醒数据与 GitHub 通知"]);
  metadata = api(`repos/${repo}`);
}
if (!metadata.private) throw new Error("请选择私有数据仓库");
if (!metadata.has_issues) throw new Error("请先在数据仓库 Settings → General 启用 Issues");
const previous = optional(`repos/${repo}/contents/.github/workflows/remind.yml`);
if (previous && Buffer.from(previous.content, "base64").toString("utf8") !== workflow) {
  throw new Error("数据仓库已有不同的 remind.yml；请手动检查后更新，现有工作流未改动。");
}
if (!optional(`repos/${repo}/contents/reminders.json`)) {
  api(`repos/${repo}/contents/reminders.json`, {
    message: "Initialize private reminders",
    content: Buffer.from(`${JSON.stringify({ version: 1, timeZone: "Asia/Hong_Kong", reminders: [] }, null, 2)}\n`).toString("base64"),
  });
}
if (!previous) api(`repos/${repo}/contents/.github/workflows/remind.yml`, {
  message: "Enable GitHub reminder notifications",
  content: Buffer.from(workflow).toString("base64"),
});
console.log(`已启用：${metadata.html_url}/actions\n程序固定到 ${sourceRepo}@${ref}\n请在 https://github.com/settings/notifications 开启参与通知的 Email；再到 Pages 连接 ${repo}。`);
