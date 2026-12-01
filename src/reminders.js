import { createHash } from "node:crypto";
import { dueOccurrence, describeSchedule } from "./schedule.js";

export async function sendReminders({
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
  log = console.log,
  createTransport = async (options) => (await import("nodemailer")).default.createTransport(options),
} = {}) {
  const channel = env.REMINDER_CHANNEL || "github";
  if (!["github", "smtp"].includes(channel)) throw new Error("REMINDER_CHANNEL 应为 github 或 smtp");
  const required = ["DATA_REPO", "DATA_REPO_TOKEN"];
  if (channel === "smtp") required.push("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_TO");
  const missing = required.filter((name) => !env[name]);
  if (missing.length) {
    log(`未配置 ${channel} 提醒，缺少：${missing.join(", ")}`);
    return { sent: 0, skipped: true };
  }

  const repo = env.DATA_REPO;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("DATA_REPO 应为 owner/repo");
  const apiBase = `https://api.github.com/repos/${repo}`;
  async function request(path, { method = "GET", body, allowMissing = false } = {}) {
    const response = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.DATA_REPO_TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) {
      const hint = response.status === 410 ? "；请在私有仓库 Settings → General 启用 Issues" : "";
      throw new Error(`GitHub ${method} ${path.split("?")[0]} 失败：HTTP ${response.status}${hint}`);
    }
    return response.json();
  }
  async function readJson(path, fallback) {
    const file = await request(`/contents/${path}`, { allowMissing: true });
    return file
      ? { data: JSON.parse(Buffer.from(file.content, "base64").toString("utf8")), sha: file.sha }
      : { data: fallback, sha: null };
  }
  async function writeDeliveries(deliveries) {
    const result = await request("/contents/deliveries.json", {
      method: "PUT",
      body: {
        message: "Record reminder delivery",
        content: Buffer.from(`${JSON.stringify(deliveries.data, null, 2)}\n`).toString("base64"),
        ...(deliveries.sha ? { sha: deliveries.sha } : {}),
      },
    });
    deliveries.sha = result.content.sha;
  }

  // Never copy reminder content into a public repository's Issues.
  const metadata = await request("");
  if (!metadata.private) throw new Error("提醒只能发送到私有数据仓库，请检查 DATA_REPO");
  if (channel === "github" && !metadata.has_issues) throw new Error("请在私有仓库 Settings → General 启用 Issues");
  const assignee = env.REMINDER_ASSIGNEE || (metadata.owner.type === "User" ? metadata.owner.login : "");
  if (channel === "github" && !assignee) throw new Error("组织仓库需要设置 REMINDER_ASSIGNEE 为你自己的 GitHub 用户名");

  const { data } = await readJson("reminders.json", { version: 1, reminders: [] });
  if (!Array.isArray(data.reminders)) throw new Error("reminders.json 格式不正确");
  const timeZone = data.timeZone || "Asia/Hong_Kong";
  const due = data.reminders.flatMap((reminder) => {
    const key = dueOccurrence(reminder, now, timeZone);
    return key ? [{ reminder, key }] : [];
  });
  const deliveries = await readJson("deliveries.json", { version: 1, sent: {} });
  deliveries.data.sent ||= {};
  const pending = due.filter(({ reminder, key }) => deliveries.data.sent[reminder.id] !== key);
  if (!pending.length) {
    log("目前没有尚未发送的到期提醒。");
    return { sent: 0 };
  }

  // Recover from an Issue being created just before the ledger write failed.
  // Closed Issues count too: closing a reminder must not send it again.
  const existing = new Map();
  if (channel === "github") {
    for (let page = 1; ; page++) {
      const issues = await request(`/issues?state=all&per_page=100&page=${page}`);
      for (const issue of issues) {
        if (issue.pull_request) continue;
        const marker = issue.body?.match(/<!-- remember-pages:([a-f0-9]{64}) -->/);
        if (marker) existing.set(marker[1], issue);
      }
      if (issues.length < 100) break;
    }
  }
  const transport = channel === "smtp" ? await createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT),
    secure: Number(env.SMTP_PORT) === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  }) : null;

  let sent = 0;
  for (const { reminder, key } of pending) {
    const text = [reminder.title, reminder.note || "", `计划：${describeSchedule(reminder.schedule, timeZone)}`, `时区：${timeZone}`]
      .filter(Boolean).join("\n\n");
    if (channel === "github") {
      const marker = createHash("sha256").update(JSON.stringify([reminder.id, key])).digest("hex");
      let issue = existing.get(marker);
      if (!issue) {
        issue = await request("/issues", {
          method: "POST",
          body: {
            title: `提醒：${reminder.title}`,
            body: `${text}\n\n处理后可以关闭这条 Issue；下一周期会另建一条。\n\n<!-- remember-pages:${marker} -->`,
            assignees: [assignee],
          },
        });
        existing.set(marker, issue);
        sent++;
      }
      if (!issue.assignees?.some((user) => user.login.toLowerCase() === assignee.toLowerCase())) {
        throw new Error("Issue 已创建但未能指派，请检查 REMINDER_ASSIGNEE 是否有仓库访问权限");
      }
      log(`提醒 Issue：${issue.html_url}`);
    } else {
      await transport.sendMail({
        from: env.SMTP_FROM || env.SMTP_USER,
        to: env.SMTP_TO,
        subject: `提醒：${reminder.title}`,
        text,
      });
      sent++;
    }
    deliveries.data.sent[reminder.id] = key;
    await writeDeliveries(deliveries);
  }
  log(channel === "github" ? `已创建 ${sent} 条提醒 Issue；邮件由 GitHub 通知设置决定。` : `已发送 ${sent} 条邮件提醒。`);
  return { sent };
}
