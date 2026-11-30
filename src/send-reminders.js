import nodemailer from "nodemailer";
import { dueOccurrence, describeSchedule } from "./schedule.js";

const required = ["DATA_REPO", "DATA_REPO_TOKEN", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_TO"];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.log(`未配置邮件提醒，缺少：${missing.join(", ")}`);
  process.exit(0);
}

const repo = process.env.DATA_REPO;
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("DATA_REPO 应为 owner/repo");

const apiBase = `https://api.github.com/repos/${repo}/contents`;
const headers = {
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${process.env.DATA_REPO_TOKEN}`,
  "X-GitHub-Api-Version": "2022-11-28",
};

async function readJson(path, fallback) {
  const response = await fetch(`${apiBase}/${path}`, { headers });
  if (response.status === 404) return { data: fallback, sha: null };
  if (!response.ok) throw new Error(`读取 ${path} 失败：HTTP ${response.status}`);
  const file = await response.json();
  return { data: JSON.parse(Buffer.from(file.content, "base64").toString("utf8")), sha: file.sha };
}

async function writeJson(path, data, sha) {
  const response = await fetch(`${apiBase}/${path}`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: `Record reminder delivery`,
      content: Buffer.from(`${JSON.stringify(data, null, 2)}\n`).toString("base64"),
      ...(sha ? { sha } : {}),
    }),
  });
  if (!response.ok) throw new Error(`保存 ${path} 失败：HTTP ${response.status}`);
  return (await response.json()).content.sha;
}

const { data } = await readJson("reminders.json", { version: 1, timeZone: "Asia/Hong_Kong", reminders: [] });
if (!Array.isArray(data.reminders)) throw new Error("reminders.json 格式不正确");
const timeZone = data.timeZone || "Asia/Hong_Kong";
const now = new Date();
const due = data.reminders.flatMap((reminder) => {
  const key = dueOccurrence(reminder, now, timeZone);
  return key ? [{ reminder, key }] : [];
});
if (!due.length) {
  console.log("目前没有到期的提醒。");
  process.exit(0);
}

const deliveries = await readJson("deliveries.json", { version: 1, sent: {} });
deliveries.data.sent ||= {};
const transport = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT),
  secure: Number(process.env.SMTP_PORT) === 465,
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
});

let sent = 0;
for (const { reminder, key } of due) {
  if (deliveries.data.sent[reminder.id] === key) continue;
  await transport.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: process.env.SMTP_TO,
    subject: `提醒：${reminder.title}`,
    text: [
      reminder.title,
      reminder.note || "",
      `计划：${describeSchedule(reminder.schedule, timeZone)}`,
      `时区：${timeZone}`,
    ].filter(Boolean).join("\n\n"),
  });
  deliveries.data.sent[reminder.id] = key;
  deliveries.sha = await writeJson("deliveries.json", deliveries.data, deliveries.sha);
  sent++;
}
console.log(`已发送 ${sent} 条提醒。`);
