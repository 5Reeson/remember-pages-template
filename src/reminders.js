import { createHash } from "node:crypto";
import { dueNotifications, describeSchedule } from "./schedule.js";
import { validateData } from "../site/lib/model.js";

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
  validateData(data);
  const timeZone = data.timeZone || "Asia/Hong_Kong";
  const due = data.reminders.flatMap((reminder) => {
    return dueNotifications(reminder, now, timeZone).map((notification) => ({ reminder, ...notification }));
  });
  const deliveries = await readJson("deliveries.json", { version: 2, sent: {} });
  if (deliveries.data.version === 1) deliveries.data.legacySent = { ...deliveries.data.sent };
  deliveries.data.version = 2;
  deliveries.data.sent ||= {};
  deliveries.data.notifications ||= {};
  const trigger = env.GITHUB_EVENT_NAME || "local";
  const status = deliveries.data.status ||= {};
  status.lastRunAt = now.toISOString();
  status.trigger = trigger;
  status.channel = channel;
  const pending = due.filter(({ reminder, key, occurrenceKey }) => !deliveries.data.notifications[key] && deliveries.data.legacySent?.[reminder.id] !== occurrenceKey);
  if (!pending.length) {
    status.lastSuccessAt = now.toISOString();
    if (trigger === "schedule") status.lastScheduledSuccessAt = now.toISOString();
    status.sentCount = 0;
    delete status.error;
    await writeDeliveries(deliveries);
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
  try {
  for (const notification of pending) {
    const { reminder, key, occurrenceKey, eventAt, offsetDays, snoozed } = notification;
    const phase = snoozed ? "稍后提醒" : offsetDays ? `提前 ${offsetDays} 天` : "到期提醒";
    const dateText = new Intl.DateTimeFormat("zh-CN", { timeZone, dateStyle: "full", timeStyle: "short" }).format(new Date(eventAt));
    const text = [reminder.title, reminder.note || "", `本次日期：${dateText}`, `通知阶段：${phase}`, `计划：${describeSchedule(reminder.schedule, timeZone)}`, `时区：${timeZone}`, reminder.actionUrl ? `处理链接：${reminder.actionUrl}` : ""]
      .filter(Boolean).join("\n\n");
    let issueUrl;
    if (channel === "github") {
      // Preserve the original marker for day-of reminders during v1 migration.
      const markerParts = snoozed ? [reminder.id, key] : offsetDays ? [reminder.id, occurrenceKey, offsetDays] : [reminder.id, occurrenceKey];
      const marker = createHash("sha256").update(JSON.stringify(markerParts)).digest("hex");
      let issue = existing.get(marker);
      if (!issue) {
        issue = await request("/issues", {
          method: "POST",
          body: {
            title: offsetDays ? `提前 ${offsetDays} 天｜${reminder.title}` : `提醒：${reminder.title}`,
            body: `${text}\n\n处理后可以关闭这条 Issue。${reminder.schedule.type === "once" ? "这是一次性提醒。" : "这不会关闭后续周期；要暂停请在提醒页面关闭开关。"}\n\n<!-- remember-pages:${marker} -->`,
            assignees: [assignee],
          },
        });
        existing.set(marker, issue);
        sent++;
      }
      if (!issue.assignees?.some((user) => user.login.toLowerCase() === assignee.toLowerCase())) {
        throw new Error("Issue 已创建但未能指派，请检查 REMINDER_ASSIGNEE，并在该 Issue 手动指派后重跑");
      }
      issueUrl = issue.html_url;
      log(`提醒 Issue：${issue.html_url}`);
    } else {
      await transport.sendMail({
        from: env.SMTP_FROM || env.SMTP_USER,
        to: env.SMTP_TO,
        subject: offsetDays ? `提前 ${offsetDays} 天｜${reminder.title}` : `提醒：${reminder.title}`,
        text,
      });
      sent++;
    }
    if (offsetDays === 0 && !snoozed) deliveries.data.sent[reminder.id] = occurrenceKey;
    deliveries.data.notifications[key] = { reminderId: reminder.id, occurrenceKey, offsetDays, eventAt, sentAt: now.toISOString(), ...(issueUrl ? { issueUrl } : {}), channel };
    await writeDeliveries(deliveries);
  }
  status.lastSuccessAt = now.toISOString();
  if (trigger === "schedule") status.lastScheduledSuccessAt = now.toISOString();
  status.sentCount = sent;
  delete status.error;
  await writeDeliveries(deliveries);
  } catch (error) {
    status.error = error.message;
    try { await writeDeliveries(deliveries); } catch { /* Preserve the original error. */ }
    throw error;
  }
  log(channel === "github" ? `已创建 ${sent} 条提醒 Issue；邮件由 GitHub 通知设置决定。` : `已发送 ${sent} 条邮件提醒。`);
  return { sent };
}
