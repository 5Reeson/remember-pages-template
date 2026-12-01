import { notificationWorkflow, pagesSource } from "./notification-setup.js";

const $ = (selector) => document.querySelector(selector);
const field = (form, name) => form.elements.namedItem(name);
const storageKey = "reminder-pages-connection-v1";
const defaultTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Hong_Kong";
const emptyData = () => ({ version: 1, timeZone: defaultTimeZone, reminders: [] });
const state = { repo: "", token: "", data: emptyData(), sha: null, saving: false, branch: "main", hasWorkflow: false };

function notice(message, error = false) {
  const box = $("#notice");
  box.textContent = message;
  box.classList.toggle("error", error);
  box.hidden = false;
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => { box.hidden = true; }, 6500);
}

function encode(text) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decode(base64) {
  const binary = atob(base64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
}

async function api(path, options = {}) {
  const response = await fetch(`https://api.github.com/repos/${state.repo}${path}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${state.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...options.headers,
    },
  });
  return response;
}

async function readReminders() {
  const response = await api("/contents/reminders.json");
  if (response.status === 404) return { data: emptyData(), sha: null };
  if (!response.ok) throw new Error(`读取提醒失败：HTTP ${response.status}`);
  const file = await response.json();
  const data = JSON.parse(decode(file.content));
  if (!Array.isArray(data.reminders)) throw new Error("reminders.json 格式不正确");
  return { data, sha: file.sha };
}

async function connect(repo, token, remember) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("仓库格式应为 用户名/仓库名");
  state.repo = repo;
  state.token = token;
  const response = await api("");
  if (!response.ok) throw new Error("无法连接仓库。请检查仓库名、Token 和权限。");
  const metadata = await response.json();
  if (!metadata.private) throw new Error("请连接私有仓库，避免公开提醒内容。");
  state.branch = metadata.default_branch || "main";
  const [{ data, sha }, workflow] = await Promise.all([
    readReminders(),
    api("/contents/.github/workflows/remind.yml").catch(() => null),
  ]);
  state.hasWorkflow = workflow?.ok || false;
  state.data = data;
  state.sha = sha;
  if (remember) localStorage.setItem(storageKey, JSON.stringify({ repo, token }));
  else localStorage.removeItem(storageKey);
  $("#setup").hidden = true;
  $("#workspace").hidden = false;
  render();
}

async function save(nextData, message) {
  if (state.saving) return;
  state.saving = true;
  document.querySelectorAll("#workspace button").forEach((button) => { button.disabled = true; });
  try {
    const response = await api("/contents/reminders.json", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        content: encode(`${JSON.stringify(nextData, null, 2)}\n`),
        ...(state.sha ? { sha: state.sha } : {}),
      }),
    });
    if (response.status === 409) throw new Error("仓库内容已被别处修改。请刷新页面后重试。");
    if (!response.ok) throw new Error(`保存失败：HTTP ${response.status}。请检查 Token 是否有 Contents 写权限。`);
    const result = await response.json();
    state.data = nextData;
    state.sha = result.content.sha;
    render();
    notice("已提交到你的私有仓库。");
  } finally {
    state.saving = false;
    document.querySelectorAll("#workspace button").forEach((button) => { button.disabled = false; });
  }
}

function scheduleText(schedule) {
  if (schedule.type === "once") {
    return new Intl.DateTimeFormat("zh-CN", {
      dateStyle: "medium", timeStyle: "short", timeZone: state.data.timeZone,
    }).format(new Date(schedule.at));
  }
  if (schedule.type === "monthly") return `每月 ${schedule.day} 日 · ${schedule.time}`;
  return `每年 ${schedule.month} 月 ${schedule.day} 日 · ${schedule.time}`;
}

function render() {
  renderNotificationLinks();
  $("#connected-repo").textContent = state.repo;
  $("#active-count").textContent = state.data.reminders.filter((item) => item.enabled).length;
  $("#total-count").textContent = state.data.reminders.length;
  $("#timezone").value = state.data.timeZone || defaultTimeZone;
  const list = $("#reminder-list");
  list.replaceChildren();
  if (!state.data.reminders.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "这里还没有提醒。\n从左边写下第一件事吧。";
    list.append(empty);
    return;
  }
  for (const item of [...state.data.reminders].reverse()) {
    const card = document.createElement("article");
    card.className = `reminder-card${item.enabled ? "" : " off"}`;
    const content = document.createElement("div");
    const title = document.createElement("h3");
    title.className = "reminder-title";
    title.textContent = item.title;
    const schedule = document.createElement("p");
    schedule.className = "reminder-schedule";
    schedule.textContent = scheduleText(item.schedule);
    content.append(title, schedule);
    if (item.note) {
      const note = document.createElement("p");
      note.className = "reminder-note";
      note.textContent = item.note;
      content.append(note);
    }
    const actions = document.createElement("div");
    actions.className = "card-actions";
    const toggle = document.createElement("button");
    toggle.className = `toggle${item.enabled ? " on" : ""}`;
    toggle.type = "button";
    toggle.setAttribute("aria-label", `${item.enabled ? "关闭" : "开启"}：${item.title}`);
    toggle.setAttribute("aria-pressed", String(item.enabled));
    toggle.addEventListener("click", async () => {
      const next = structuredClone(state.data);
      next.reminders.find((reminder) => reminder.id === item.id).enabled = !item.enabled;
      try { await save(next, "Toggle reminder"); } catch (error) { notice(error.message, true); }
    });
    const remove = document.createElement("button");
    remove.className = "delete-button";
    remove.type = "button";
    remove.textContent = "删除";
    remove.addEventListener("click", async () => {
      if (!confirm(`删除「${item.title}」？`)) return;
      const next = structuredClone(state.data);
      next.reminders = next.reminders.filter((reminder) => reminder.id !== item.id);
      try { await save(next, "Delete reminder"); } catch (error) { notice(error.message, true); }
    });
    actions.append(toggle, remove);
    card.append(content, actions);
    list.append(card);
  }
}

function renderNotificationLinks() {
  const connected = Boolean(state.repo);
  $("#notification-links").hidden = !connected;
  $("#notification-connect-hint").hidden = connected;
  if (!connected) return;
  const base = `https://github.com/${state.repo}`;
  const workflow = notificationWorkflow(pagesSource(window.location));
  const query = new URLSearchParams({ filename: ".github/workflows/remind.yml", value: workflow });
  $("#install-notifications").href = `${base}/new/${encodeURIComponent(state.branch)}?${query}`;
  $("#install-notifications").hidden = state.hasWorkflow;
  $("#notification-actions").href = `${base}/actions/workflows/remind.yml`;
  $("#notification-issues").href = `${base}/issues`;
  $("#notification-install-note").textContent = state.hasWorkflow
    ? `${state.repo} 已有定时工作流。请查看运行记录，并确认已开启 GitHub 邮件通知。`
    : `将定时任务添加到 ${state.repo}；每个数据仓库只需添加一次。`;
}

function updateType() {
  const type = $("#schedule-type").value;
  $("#once-fields").hidden = type !== "once";
  $("#monthly-fields").hidden = type !== "monthly";
  $("#yearly-fields").hidden = type !== "yearly";
  $("#recurring-time").hidden = type === "once";
  $("#once-at").required = type === "once";
}

$("#schedule-type").addEventListener("change", updateType);
$("#connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    await connect(field(form, "repo").value.trim(), field(form, "token").value.trim(), field(form, "remember").checked);
    field(form, "token").value = "";
    notice("连接成功。提醒数据仅保存在你的私有仓库。");
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});

$("#add-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const type = field(form, "type").value;
  let schedule;
  if (type === "once") {
    const at = new Date(field(form, "onceAt").value);
    if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) return notice("请选择未来的提醒时间。", true);
    schedule = { type, at: at.toISOString() };
  } else if (type === "monthly") {
    const day = Number(field(form, "monthlyDay").value);
    if (!Number.isInteger(day) || day < 1 || day > 31) return notice("每月日期应为 1～31。", true);
    schedule = { type, day, time: field(form, "recurringTime").value };
  } else {
    const month = Number(field(form, "yearlyMonth").value);
    const day = Number(field(form, "yearlyDay").value);
    if (month < 1 || month > 12 || day < 1 || day > new Date(2024, month, 0).getDate()) {
      return notice("请输入有效的月和日。", true);
    }
    schedule = { type, month, day, time: field(form, "recurringTime").value };
  }
  const next = structuredClone(state.data);
  next.reminders.push({
    id: crypto.randomUUID(),
    title: field(form, "title").value.trim(),
    note: field(form, "note").value.trim(),
    enabled: true,
    createdAt: new Date().toISOString(),
    schedule,
  });
  if (!next.reminders.at(-1).title) return notice("请填写提醒内容。", true);
  try {
    await save(next, "Add reminder");
    form.reset();
    updateType();
  } catch (error) { notice(error.message, true); }
});

$("#timezone-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const timeZone = $("#timezone").value.trim();
  try { new Intl.DateTimeFormat("zh-CN", { timeZone }); }
  catch { return notice("请输入有效的 IANA 时区，例如 Asia/Hong_Kong。", true); }
  const next = structuredClone(state.data);
  next.timeZone = timeZone;
  try { await save(next, "Update reminder timezone"); } catch (error) { notice(error.message, true); }
});

$("#disconnect").addEventListener("click", () => {
  localStorage.removeItem(storageKey);
  state.repo = "";
  state.token = "";
  state.data = emptyData();
  state.sha = null;
  $("#workspace").hidden = true;
  $("#setup").hidden = false;
  $("#token").value = "";
  renderNotificationLinks();
  notice("已断开此设备，并删除本地保存的 Token。");
});

const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
if (saved?.repo && saved?.token) {
  $("#repo").value = saved.repo;
  connect(saved.repo, saved.token, true).catch((error) => {
    localStorage.removeItem(storageKey);
    notice(`自动连接失败：${error.message}`, true);
  });
}
