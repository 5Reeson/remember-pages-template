import { notificationWorkflow, pagesSource } from "./notification-setup.js";
import { createReminder, validateData, completeReminder, skipReminder, snoozeReminder } from "./lib/model.js?v=2.2";
import { nextOccurrence, nextNotifications, effectiveOccurrence, describeSchedule } from "./lib/schedule.js?v=2.2";
import { PRESETS, HOLIDAYS, buildPreset } from "./lib/presets.js";
import { accessTokenStillValid, authOriginKey, createFlow, exchangeRequest, loginUrl, normalizeAuthOrigin, pagesReturnTo, parseAuthError, parseAuthHash, parseFlow, pendingKey, refreshRequest, sessionFromTokenResponse, shouldRefresh, storageKey, suggestedAuthOrigin } from "./lib/session.js?v=2.3";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const field = (form, name) => form.elements.namedItem(name);
const form = $("#add-form");
const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Hong_Kong";
const emptyData = () => ({ version: 2, timeZone: deviceTimeZone, reminders: [] });
const state = { repo: "", token: "", session: null, remember: false, data: emptyData(), sha: null, branch: "main", hasWorkflow: false, deliveries: {}, deliveriesError: "", saving: false, editing: null, imported: null };
const authErrors = { access_denied: "已取消 GitHub 授权。", server_error: "GitHub 登录没有完成，请重试。" };
const categoryNames = { general: "其他", birthday: "生日", anniversary: "纪念日", holiday: "节日", bill: "账单", subscription: "订阅", expiry: "到期事项", care: "家庭关怀", family: "家庭关怀", developer: "开发者事项", custom: "其他", maintenance: "家居维护" };
const timeZone = () => state.data.timeZone || deviceTimeZone;
const toLocalInput = (value) => {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const dateTime = (value) => new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: timeZone() }).format(new Date(value));
const dateOnly = (value) => new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeZone: timeZone() }).format(new Date(value));
const node = (tag, text, className = "") => {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
};
function notice(message, error = false) {
  const box = $("#notice");
  box.textContent = message;
  box.classList.toggle("error", error);
  box.hidden = false;
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => { box.hidden = true; }, error ? 12000 : 6500);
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
let refreshInFlight = null;
async function ensureAccessToken() {
  if (!shouldRefresh(state.session)) return;
  if (!refreshInFlight) refreshInFlight = refreshSession(state.session).finally(() => { refreshInFlight = null; });
  try { await refreshInFlight; } catch (error) {
    if (accessTokenStillValid(state.session)) return;
    throw error;
  }
}
async function refreshSession(session) {
  const request = refreshRequest(session);
  let response;
  try { response = await fetch(request.url, request.init); } catch {
    throw new Error("登录服务暂时无法刷新 GitHub 登录。未过期的访问令牌仍可继续使用；个人访问令牌的连接不经过登录服务。");
  }
  if (!response.ok) throw new Error("GitHub 登录已失效，请重新登录。个人访问令牌的连接不受影响。");
  const next = sessionFromTokenResponse(session, await response.json());
  state.session = next;
  state.token = next.token;
  persistSession(next, state.remember);
}
async function api(path, options = {}) {
  await ensureAccessToken();
  return fetch(`https://api.github.com/repos/${state.repo}${path}`, { ...options, headers: {
    Accept: "application/vnd.github+json", Authorization: `Bearer ${state.token}`, "X-GitHub-Api-Version": "2022-11-28", ...options.headers,
  } });
}
async function readJson(path, fallback) {
  const response = await api(`/contents/${path}`);
  if (response.status === 404) return { data: fallback, sha: null };
  if (!response.ok) throw new Error(`读取 ${path} 失败：HTTP ${response.status}`);
  const file = await response.json();
  return { data: JSON.parse(decode(file.content)), sha: file.sha };
}
async function load() {
  const [reminders, workflow, deliveries] = await Promise.all([
    readJson("reminders.json", emptyData()),
    api("/contents/.github/workflows/remind.yml").catch(() => null),
    readJson("deliveries.json", {}).then((result) => ({ data: result.data })).catch((error) => ({ data: {}, error: error.message })),
  ]);
  validateData(reminders.data);
  state.data = reminders.data;
  state.sha = reminders.sha;
  state.hasWorkflow = workflow?.ok || false;
  state.deliveries = deliveries.data;
  state.deliveriesError = deliveries.error || "";
}
function readJsonStore(store, key) {
  try { return JSON.parse(store.getItem(key) || "null"); } catch { store.removeItem(key); return null; }
}
function persistSession(record, remember) {
  const stored = record.auth === "github" ? record : { repo: record.repo, token: record.token };
  const saved = JSON.stringify(stored);
  if (remember) {
    localStorage.setItem(storageKey, saved);
    sessionStorage.removeItem(storageKey);
  } else if (record.auth === "github") {
    localStorage.removeItem(storageKey);
    sessionStorage.setItem(storageKey, saved);
  } else {
    localStorage.removeItem(storageKey);
    sessionStorage.removeItem(storageKey);
  }
  if (record.authOrigin) localStorage.setItem(authOriginKey, record.authOrigin);
}
function savedConnection() {
  const local = readJsonStore(localStorage, storageKey);
  if (local?.repo && local?.token) return { record: local, remember: true };
  const tab = readJsonStore(sessionStorage, storageKey);
  if (tab?.repo && tab?.token && tab.auth === "github") return { record: tab, remember: false };
  return null;
}
async function connect(record, remember) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(record.repo || "")) throw new Error("仓库格式应为 用户名/仓库名");
  state.repo = record.repo;
  state.token = record.token;
  state.session = record.auth === "github" ? record : { repo: record.repo, token: record.token };
  state.remember = Boolean(remember);
  const response = await api("");
  if (!response.ok) {
    const hint = state.session.auth === "github" ? " 使用 GitHub 登录时，还需把对应的 GitHub App 安装到这个私有仓库（Contents 读写）。" : "";
    throw new Error(`无法连接仓库。请检查仓库名、Token 和 Contents 权限。${hint}`);
  }
  const metadata = await response.json();
  if (!metadata.private) throw new Error("请连接私有仓库，避免公开提醒内容。");
  state.branch = metadata.default_branch || "main";
  await load();
  persistSession(state.session, state.remember);
  $("#setup").hidden = true;
  $("#workspace").hidden = false;
  render();
}
async function save(nextData, message) {
  if (state.saving) return false;
  nextData.version = 2;
  validateData(nextData);
  state.saving = true;
  $$("#workspace button").forEach((button) => { button.disabled = true; });
  try {
    const response = await api("/contents/reminders.json", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      message, content: encode(`${JSON.stringify(nextData, null, 2)}\n`), ...(state.sha ? { sha: state.sha } : {}),
    }) });
    if (response.status === 409) throw new Error("仓库内容已被其他设备或 Agent 修改。请点“刷新”后重试。");
    if (!response.ok) throw new Error(`保存失败：HTTP ${response.status}。请检查 Token 的 Contents 写权限。`);
    const result = await response.json();
    state.data = nextData;
    state.sha = result.content.sha;
    render();
    notice("已提交到你的私有仓库。");
    return true;
  } finally {
    state.saving = false;
    $$("#workspace button").forEach((button) => { button.disabled = false; });
  }
}
function offsetsFrom(value) {
  const days = [...new Set(value.trim().split(/[,，\s]+/).filter(Boolean).map(Number))].sort((a, b) => b - a);
  if (!days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 366)) throw new Error("提前天数填写 0～366 的整数，用逗号分隔。");
  return days;
}
function value(name) { return field(form, name).value; }
function formInput() {
  const type = value("type");
  const time = value("recurringTime") || "09:00";
  let schedule;
  if (type === "once") schedule = { type, at: new Date(value("onceAt")).toISOString() };
  else if (type === "daily") schedule = { type, time };
  else if (type === "weekly") schedule = { type, weekdays: [...form.querySelectorAll('[name="weekdays"]:checked')].map((input) => Number(input.value)), time };
  else if (type === "monthly") schedule = { type, day: field(form, "lastDay").checked ? "last" : Number(value("day")), missingDay: value("missingDay"), time };
  else if (type === "yearly" || type === "lunarYearly") schedule = { type, month: Number(value("month")), day: Number(value("day")), missingDay: value("missingDay"), time, ...(type === "lunarYearly" ? { leapPolicy: value("leapPolicy") } : {}) };
  else if (type === "lunarMonthly") schedule = { type, day: Number(value("day")), missingDay: value("missingDay"), time };
  else if (type === "lunarEve") schedule = { type, time };
  else if (type === "solarTerm") schedule = { type, term: value("term"), time };
  else if (type === "nthWeekday") schedule = { type, month: Number(value("month")), nth: Number(value("nth")), weekday: Number(value("weekday")), time };
  else if (type === "interval") schedule = { type, days: Number(value("intervalDays")), firstAt: new Date(value("firstAt")).toISOString(), time };
  const actionUrl = value("actionUrl").trim();
  if (actionUrl && !["https:", "http:"].includes(new URL(actionUrl).protocol)) throw new Error("处理链接请使用 https:// 或 http:// 地址。");
  return { title: value("title").trim(), note: value("note").trim(), category: value("category"), schedule,
    remindBeforeDays: offsetsFrom(value("offsets")), actionUrl: actionUrl || undefined,
    birthYear: value("category") === "birthday" && value("birthYear") ? Number(value("birthYear")) : undefined,
  };
}
function updateType() {
  const type = value("type");
  const hasMonth = ["yearly", "lunarYearly", "nthWeekday"].includes(type);
  const hasDay = ["monthly", "yearly", "lunarYearly", "lunarMonthly"].includes(type);
  $("#once-fields").hidden = type !== "once";
  $("#weekly-fields").hidden = type !== "weekly";
  $("#calendar-fields").hidden = !(hasMonth || hasDay);
  $("#month-field").hidden = !hasMonth;
  $("#day-field").hidden = !hasDay;
  $("#last-day-field").hidden = type !== "monthly";
  $("#missing-day-field").hidden = !hasDay || (type === "monthly" && field(form, "lastDay").checked);
  $("#leap-month-field").hidden = type !== "lunarYearly";
  $("#solar-term-field").hidden = type !== "solarTerm";
  $("#nth-fields").hidden = type !== "nthWeekday";
  $("#interval-fields").hidden = type !== "interval";
  $("#recurring-time").hidden = type === "once";
  $("#birth-year-field").hidden = value("category") !== "birthday";
  $("#once-at").required = type === "once";
  field(form, "firstAt").required = type === "interval";
  for (const input of form.querySelectorAll("input, select, textarea")) {
    const hidden = input.closest("[hidden]");
    input.disabled = Boolean(hidden && form.contains(hidden));
  }
  if (type === "monthly" && field(form, "lastDay").checked) field(form, "day").disabled = true;
  field(form, "day").max = type.startsWith("lunar") ? "30" : "31";
  renderPreview();
}
function renderPreview() {
  const box = $("#schedule-preview");
  box.replaceChildren();
  try {
    const input = formInput();
    const preview = createReminder({ ...input, title: input.title || "预览提醒" });
    const occurrence = nextOccurrence(preview, new Date(), timeZone());
    if (!occurrence) { box.textContent = "没有找到下一次发生日期。请检查日期规则。"; return; }
    box.append(node("strong", `下一次：${dateTime(occurrence.at)}`));
    box.append(node("span", describeSchedule(input.schedule, timeZone())));
    const notifications = nextNotifications(preview, new Date(), timeZone(), 10).filter((item) => item.occurrenceKey === occurrence.key);
    if (notifications.length) {
      box.append(node("span", `期望通知：${notifications.map((item) => dateTime(item.notifyAt)).join("、")}`));
    }
    box.append(node("small", `时区 ${timeZone()}；实际发信可能晚于期望时间。`));
  } catch {
    box.textContent = "填写有效日期后，这里会显示下一次公历日期和提醒时间。";
  }
}
function setCategory(category) {
  if (![...$("#category").options].some((option) => option.value === category)) {
    const option = node("option", categoryNames[category] || category);
    option.value = category;
    $("#category").append(option);
  }
  field(form, "category").value = category || "general";
}
function fillForm(input) {
  form.reset();
  field(form, "title").value = input.title || input.defaultTitle || "";
  field(form, "note").value = input.note || "";
  field(form, "actionUrl").value = input.actionUrl || "";
  field(form, "birthYear").value = input.birthYear || "";
  setCategory(input.category || "general");
  field(form, "offsets").value = (input.remindBeforeDays || [0]).join(", ");
  const schedule = input.schedule || { type: "once" };
  field(form, "type").value = schedule.type;
  field(form, "recurringTime").value = schedule.time || "09:00";
  if (schedule.at) field(form, "onceAt").value = toLocalInput(schedule.at);
  field(form, "month").value = schedule.month || 1;
  field(form, "day").value = schedule.day === "last" ? 1 : (schedule.day || 1);
  field(form, "lastDay").checked = schedule.day === "last";
  field(form, "missingDay").value = schedule.missingDay || "last";
  field(form, "leapPolicy").value = schedule.leapPolicy || "regular";
  field(form, "term").value = schedule.term || "清明";
  field(form, "nth").value = schedule.nth || 1;
  field(form, "weekday").value = schedule.weekday || 7;
  for (const input of form.querySelectorAll('[name="weekdays"]')) input.checked = schedule.weekdays?.includes(Number(input.value)) || false;
  field(form, "intervalDays").value = schedule.days || 90;
  field(form, "firstAt").value = toLocalInput(schedule.firstAt || new Date(Date.now() + 86400000).toISOString());
  updateType();
}
function resetEditor() {
  state.editing = null;
  $("#compose-heading").textContent = "新增提醒";
  $("#save-label").textContent = "保存提醒";
  $("#cancel-edit").hidden = true;
  $("#preset-description").hidden = true;
  fillForm({ schedule: { type: "once", at: new Date(Date.now() + 3600000).toISOString() } });
}
function openEditor(reminder) {
  state.editing = reminder.id;
  $("#compose-heading").textContent = "编辑提醒";
  $("#save-label").textContent = "保存修改";
  $("#cancel-edit").hidden = false;
  $("#preset-description").hidden = true;
  fillForm(reminder);
  $("#compose-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  field(form, "title").focus({ preventScroll: true });
}
function renderPresets() {
  const list = $("#preset-list");
  list.replaceChildren();
  for (const preset of PRESETS) {
    const button = node("button", "", "preset-button");
    button.type = "button";
    button.append(node("strong", preset.name), node("span", preset.description || categoryNames[preset.category] || ""));
    button.addEventListener("click", () => {
      resetEditor();
      let input;
      try { input = buildPreset(preset.id, {}); }
      catch { input = preset; }
      fillForm({ ...preset, ...input });
      $("#preset-description").textContent = preset.description || "填写日期后保存即可。";
      $("#preset-description").hidden = false;
      $("#compose-panel").scrollIntoView({ behavior: "smooth", block: "start" });
      field(form, "title").focus({ preventScroll: true });
    });
    list.append(button);
  }
  const holidays = $("#holiday-list");
  holidays.replaceChildren();
  for (const holiday of HOLIDAYS) {
    const label = node("label", "", "check-row");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "holiday";
    input.value = holiday.id;
    label.append(input, document.createTextNode(holiday.name));
    holidays.append(label);
  }
}
function safeOccurrence(reminder) {
  try { return nextOccurrence(reminder, new Date(), timeZone()); } catch { return null; }
}
function recordFor(reminder) {
  return Object.values(state.deliveries.notifications || {}).filter((record) => record && record.reminderId === reminder.id)
    .sort((a, b) => Date.parse(b.sentAt || 0) - Date.parse(a.sentAt || 0))[0];
}
function taskButton(text, handler, className = "") {
  const button = node("button", text, className);
  button.type = "button";
  button.addEventListener("click", async () => {
    try { await handler(); } catch (error) { notice(error.message, true); }
  });
  return button;
}
async function mutate(reminder, change, message) {
  const next = structuredClone(state.data);
  const index = next.reminders.findIndex((item) => item.id === reminder.id);
  next.reminders[index] = change(next.reminders[index]);
  await save(next, message);
}
function renderList() {
  const query = $("#search").value.trim().toLowerCase();
  const filter = $("#list-filter").value;
  const now = Date.now();
  const items = state.data.reminders.map((item) => ({ item, occurrence: safeOccurrence(item) })).filter(({ item, occurrence }) => {
    if (query && !`${item.title} ${item.note || ""}`.toLowerCase().includes(query)) return false;
    if (filter === "active" && !item.enabled) return false;
    if (filter === "off" && item.enabled) return false;
    if (filter === "soon" && (!item.enabled || !occurrence || Date.parse(occurrence.at) > now + 7 * 86400000)) return false;
    return true;
  }).sort((a, b) => Number(Boolean(b.item.enabled)) - Number(Boolean(a.item.enabled)) || (a.occurrence ? Date.parse(a.occurrence.at) : Infinity) - (b.occurrence ? Date.parse(b.occurrence.at) : Infinity));
  const list = $("#reminder-list");
  list.replaceChildren();
  if (!items.length) {
    list.append(node("div", state.data.reminders.length ? "没有符合条件的提醒。" : "这里还没有提醒。\n选一个模板，或写下第一件事吧。", "empty"));
    return;
  }
  for (const { item, occurrence } of items) {
    const card = document.createElement("article");
    card.className = `reminder-card${item.enabled ? "" : " off"}`;
    const content = node("div", "", "reminder-content");
    const heading = node("div", "", "card-heading");
    heading.append(node("h3", item.title, "reminder-title"), node("span", categoryNames[item.category] || item.category || "其他", "category-tag"));
    content.append(heading);
    try { content.append(node("p", describeSchedule(item.schedule, timeZone()), "reminder-schedule")); }
    catch { content.append(node("p", "日期规则需要检查", "reminder-schedule")); }
    const nextText = !item.enabled ? "已关闭" : occurrence ? `${Date.parse(occurrence.at) < now ? "发生日期" : "下一次"}：${dateTime(occurrence.at)}` : "没有下一次发生日期";
    content.append(node("p", nextText, "next-date"));
    const offsets = item.remindBeforeDays || [0];
    content.append(node("p", `提醒：${offsets.map((day) => day === 0 ? "当天" : `提前 ${day} 天`).join("、")}`, "reminder-detail"));
    if (item.snooze?.until) content.append(node("p", `已延后至 ${dateTime(item.snooze.until)}`, "reminder-detail"));
    if (item.note) content.append(node("p", item.note, "reminder-note"));
    if (item.actionUrl && /^https?:\/\//i.test(item.actionUrl)) {
      const link = node("a", "打开处理链接 ↗", "action-link");
      link.href = item.actionUrl;
      link.target = "_blank";
      link.rel = "noreferrer noopener";
      content.append(link);
    }
    const record = recordFor(item);
    if (record?.sentAt) {
      const label = `最近通知：${dateTime(record.sentAt)}`;
      const url = record.issueUrl || record.url;
      if (url && /^https:\/\/github\.com\//.test(url)) {
        const link = node("a", `${label} ↗`, "delivery-link");
        link.href = url;
        link.target = "_blank";
        link.rel = "noreferrer";
        content.append(link);
      } else content.append(node("p", label, "reminder-detail"));
    } else if (state.deliveries.sent?.[item.id]) content.append(node("p", "已有通知记录", "reminder-detail"));
    const actions = node("div", "", "card-actions");
    const toggle = taskButton("", () => mutate(item, (current) => ({ ...current, enabled: !current.enabled }), "Toggle reminder"), `toggle${item.enabled ? " on" : ""}`);
    toggle.setAttribute("aria-label", `${item.enabled ? "关闭" : "开启"}：${item.title}`);
    toggle.setAttribute("aria-pressed", String(Boolean(item.enabled)));
    actions.append(toggle);
    let target;
    try { target = effectiveOccurrence(item, new Date(), timeZone()); } catch { target = null; }
    if (item.enabled && target) actions.append(taskButton("完成本次", () => mutate(item, (current) => completeReminder(current, new Date().toISOString(), timeZone()), "Complete reminder occurrence"), "complete-button"));
    const menu = document.createElement("details");
    menu.className = "card-menu";
    menu.append(node("summary", "更多"));
    const menuItems = node("div", "", "card-menu-items");
    menuItems.append(taskButton("编辑", () => openEditor(item)));
    if (item.enabled && target) {
      menuItems.append(taskButton("跳过本次", () => mutate(item, (current) => skipReminder(current, new Date().toISOString(), timeZone()), "Skip reminder occurrence")));
      menuItems.append(taskButton("明天再提醒", () => mutate(item, (current) => snoozeReminder(current, new Date(Date.now() + 86400000).toISOString(), new Date().toISOString(), timeZone()), "Snooze reminder for one day")));
    }
    menuItems.append(taskButton("删除", async () => {
      if (!confirm(`删除「${item.title}」？`)) return;
      const next = structuredClone(state.data);
      next.reminders = next.reminders.filter((reminder) => reminder.id !== item.id);
      if (await save(next, "Delete reminder") && state.editing === item.id) resetEditor();
    }, "delete-button"));
    menu.append(menuItems);
    actions.append(menu);
    card.append(content, actions);
    list.append(card);
  }
}
function renderRuntime() {
  const box = $("#runtime-status");
  box.replaceChildren();
  if (state.deliveriesError) { box.append(node("p", `暂时无法读取通知记录：${state.deliveriesError}`, "runtime-warning")); return; }
  const status = state.deliveries.status;
  if (!status?.lastRunAt && !status?.lastSuccessAt) {
    box.append(node("p", "尚无新版运行记录。工作流运行并保存状态后，这里会显示检查时间。", "muted"));
    return;
  }
  const details = document.createElement("dl");
  details.className = "runtime-grid";
  for (const [label, value] of [
    ["最近尝试", status.lastRunAt ? dateTime(status.lastRunAt) : "暂无"],
    ["最近成功检查", status.lastSuccessAt ? dateTime(status.lastSuccessAt) : "尚未成功"],
    ["最近定时检查", status.lastScheduledSuccessAt ? dateTime(status.lastScheduledSuccessAt) : "尚未观察到定时触发"],
    ["通知渠道", status.channel === "smtp" ? "SMTP 邮件" : status.channel === "github" ? "GitHub 通知" : "未记录"],
    ["本次通知", typeof status.sentCount === "number" ? `${status.sentCount} 条` : "未记录"],
  ]) details.append(node("dt", label), node("dd", value));
  if (status.trigger) details.append(node("dt", "最近触发方式"), node("dd", ({ schedule: "定时触发", workflow_dispatch: "手动运行", push: "提醒清单更新", local: "本地运行" })[status.trigger] || status.trigger));
  box.append(details);
  if (!status.lastScheduledSuccessAt) box.append(node("p", "已有检查记录，但自动定时触发尚待验证；可先在 Actions 手动检查已到期提醒。", "runtime-warning"));
  if (status.error) box.append(node("p", `最近一次失败：${status.error}`, "runtime-warning"));
  if (status.lastSuccessAt && Date.now() - Date.parse(status.lastSuccessAt) > 3 * 3600000) box.append(node("p", "距离上次成功检查已超过 3 小时，请查看 Actions 的运行状态。", "runtime-warning"));
}
function renderNotificationLinks() {
  const connected = Boolean(state.repo);
  $("#notification-links").hidden = !connected;
  $("#notification-connect-hint").hidden = connected;
  if (!connected) return;
  const base = `https://github.com/${state.repo}`;
  const query = new URLSearchParams({ filename: ".github/workflows/remind.yml", value: notificationWorkflow(pagesSource(window.location)) });
  $("#install-notifications").href = `${base}/new/${encodeURIComponent(state.branch)}?${query}`;
  $("#install-notifications").hidden = state.hasWorkflow;
  $("#notification-actions").href = `${base}/actions/workflows/remind.yml`;
  $("#notification-issues").href = `${base}/issues`;
  $("#notification-install-note").textContent = state.hasWorkflow ? `${state.repo} 已有定时工作流。新增规则需使用新版程序，请在运行记录中确认。` : `将定时任务添加到 ${state.repo}；每个数据仓库只需添加一次。`;
}
function render() {
  $("#connected-repo").textContent = state.repo;
  $("#active-count").textContent = state.data.reminders.filter((item) => item.enabled).length;
  $("#total-count").textContent = state.data.reminders.length;
  $("#timezone").value = timeZone();
  renderList();
  renderRuntime();
  renderNotificationLinks();
  renderPreview();
}

$("#connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    await connect({ repo: $("#repo").value.trim(), token: $("#token").value.trim() }, $("#remember").checked);
    $("#token").value = "";
    notice("连接成功。提醒保存在你的私有仓库。");
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const input = formInput();
    if (!state.editing && input.schedule.type === "once" && Date.parse(input.schedule.at) <= Date.now()) throw new Error("请选择未来的提醒时间。");
    const next = structuredClone(state.data);
    if (state.editing) {
      const index = next.reminders.findIndex((item) => item.id === state.editing);
      const old = next.reminders[index];
      if (!old) throw new Error("这条提醒已经不在仓库里，请刷新后重试。");
      next.reminders[index] = { ...old, ...input };
      if (JSON.stringify(old.schedule) !== JSON.stringify(input.schedule)) {
        next.reminders[index].ruleRevision = crypto.randomUUID();
        delete next.reminders[index].completedAt;
        delete next.reminders[index].intervalAnchorAt;
        delete next.reminders[index].snooze;
        next.reminders[index].completedOccurrences = [];
        next.reminders[index].skippedOccurrences = [];
      }
    } else next.reminders.push(createReminder(input));
    if (await save(next, state.editing ? "Edit reminder" : "Add reminder")) resetEditor();
  } catch (error) { notice(error.message, true); }
});
$("#holiday-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const holidayForm = event.currentTarget;
  try {
    const chosen = [...holidayForm.querySelectorAll('[name="holiday"]:checked')].map((input) => input.value);
    if (!chosen.length) throw new Error("请先选择至少一个节日。");
    const selected = HOLIDAYS.filter((item) => chosen.includes(item.id));
    const offsets = offsetsFrom(field(holidayForm, "holidayOffsets").value);
    const time = field(holidayForm, "holidayTime").value;
    const next = structuredClone(state.data);
    const existing = new Set(next.reminders.filter((item) => item.presetId).map((item) => item.presetId.replace(/^holiday:/, "")));
    let added = 0;
    for (const holiday of selected) {
      if (existing.has(holiday.id)) continue;
      next.reminders.push(createReminder({ title: holiday.name, category: "holiday", presetId: holiday.id, schedule: { ...holiday.schedule, time }, remindBeforeDays: offsets }));
      added++;
    }
    if (!added) throw new Error("所选节日已经添加过了，可在列表中编辑或开启。");
    if (await save(next, "Add holiday reminders")) {
      holidayForm.querySelectorAll('[name="holiday"]:checked').forEach((input) => { input.checked = false; });
      notice(`已添加 ${added} 个节日；已有的节日未重复添加。`);
    }
  } catch (error) { notice(error.message, true); }
});
form.addEventListener("input", updateType);
form.addEventListener("change", updateType);
$("#cancel-edit").addEventListener("click", resetEditor);
$("#search").addEventListener("input", renderList);
$("#list-filter").addEventListener("change", renderList);
$("#refresh").addEventListener("click", async () => {
  if (state.saving) return;
  const button = $("#refresh");
  button.disabled = true;
  try { await load(); render(); notice("已读取仓库中的最新提醒和运行记录。"); }
  catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});
$("#timezone-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const zone = $("#timezone").value.trim();
  try {
    new Intl.DateTimeFormat("zh-CN", { timeZone: zone });
    const next = structuredClone(state.data);
    next.timeZone = zone;
    await save(next, "Update reminder timezone");
  } catch (error) { notice(error instanceof RangeError ? "请输入有效的时区，例如 Asia/Hong_Kong。" : error.message, true); }
});
$("#export-data").addEventListener("click", () => {
  const blob = new Blob([`${JSON.stringify(state.data, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `reminders-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("#import-data").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", async (event) => {
  try {
    const file = event.target.files[0];
    if (!file) return;
    const parsed = JSON.parse(await file.text());
    const data = Array.isArray(parsed) ? { version: 2, timeZone: timeZone(), reminders: parsed } : parsed;
    validateData(data);
    state.imported = data;
    $("#import-summary").textContent = `文件包含 ${data.reminders.length} 条提醒，时区为 ${data.timeZone || timeZone()}。`;
    $("#import-mode").value = "merge";
    $("#import-error").hidden = true;
    $("#import-dialog").showModal();
  } catch (error) { notice(`无法导入：${error.message}`, true); }
  finally { event.target.value = ""; }
});
$("#cancel-import").addEventListener("click", () => $("#import-dialog").close());
$("#import-confirm-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    if (!state.imported) return;
    let next;
    if ($("#import-mode").value === "replace") next = structuredClone(state.imported);
    else {
      next = structuredClone(state.data);
      const byId = new Map(next.reminders.map((item) => [item.id, item]));
      for (const item of state.imported.reminders) byId.set(item.id, item);
      next.reminders = [...byId.values()];
    }
    if (await save(next, "Import reminders")) {
      $("#import-dialog").close();
      state.imported = null;
      resetEditor();
    }
  } catch (error) {
    $("#import-error").textContent = `导入失败：${error.message}`;
    $("#import-error").hidden = false;
  }
});
$("#disconnect").addEventListener("click", () => {
  if (state.saving) return;
  localStorage.removeItem(storageKey);
  sessionStorage.removeItem(storageKey);
  sessionStorage.removeItem(pendingKey);
  Object.assign(state, { repo: "", token: "", session: null, remember: false, data: emptyData(), sha: null, deliveries: {}, editing: null });
  $("#workspace").hidden = true;
  $("#setup").hidden = false;
  $("#token").value = "";
  renderNotificationLinks();
  resetEditor();
  notice("已断开此设备，并清除本地保存的 Token。");
});
$("#github-login").addEventListener("click", () => {
  const repo = $("#repo").value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { notice("仓库格式应为 用户名/仓库名", true); return; }
  const authOrigin = normalizeAuthOrigin($("#auth-origin").value);
  if (!authOrigin) { notice("请填写登录服务地址，例如你部署的 Worker 的 https 源。", true); return; }
  const flow = createFlow();
  localStorage.setItem(authOriginKey, authOrigin);
  sessionStorage.setItem(pendingKey, JSON.stringify({ repo, remember: $("#remember").checked, authOrigin, flow }));
  location.assign(loginUrl(authOrigin, pagesReturnTo(location.href), flow));
});

$("#browser-timezone").textContent = `一次性日期按当前设备时区 ${deviceTimeZone} 输入。`;
renderPresets();
resetEditor();
async function finishGitHubLogin(parsed) {
  const pending = readJsonStore(sessionStorage, pendingKey);
  if (!pending?.repo || pending.flow !== parsed.flow) {
    notice("这次 GitHub 登录和当前页面发起的连接对不上，已忽略。", true);
    return false;
  }
  sessionStorage.removeItem(pendingKey);
  const authOrigin = normalizeAuthOrigin(pending.authOrigin);
  if (!authOrigin) throw new Error("登录服务地址无效。请重新填写后再登录。");
  const request = exchangeRequest(authOrigin, parsed.code);
  const response = await fetch(request.url, request.init);
  if (!response.ok) throw new Error("登录服务没有完成令牌交换。请重新使用 GitHub 登录。");
  const record = sessionFromTokenResponse({ repo: pending.repo, authOrigin }, await response.json());
  $("#repo").value = pending.repo;
  await connect(record, pending.remember);
  $("#token").value = "";
  notice("已使用 GitHub 登录。提醒仍直接保存在你的私有仓库。");
  return true;
}
function prefillAuthOrigin() {
  const origin = normalizeAuthOrigin(localStorage.getItem(authOriginKey) || "") || normalizeAuthOrigin(suggestedAuthOrigin);
  if (origin && !$("#auth-origin").value) $("#auth-origin").value = origin;
}
async function boot() {
  prefillAuthOrigin();
  const hash = location.hash;
  const parsed = parseAuthHash(hash);
  const authError = parseAuthError(hash);
  const flow = parseFlow(hash);
  if (parsed || authError) history.replaceState(null, "", `${location.pathname}${location.search}`);
  if (authError) {
    const pending = readJsonStore(sessionStorage, pendingKey);
    if (pending?.flow && pending.flow === flow) {
      sessionStorage.removeItem(pendingKey);
      notice(authErrors[authError] || "GitHub 登录没有完成，请重试。", true);
    }
  }
  if (parsed) {
    try { if (await finishGitHubLogin(parsed)) return; } catch (error) {
      notice(error.message, true);
      return;
    }
  }
  const saved = savedConnection();
  if (!saved) return;
  $("#repo").value = saved.record.repo;
  if (saved.record.authOrigin) $("#auth-origin").value = saved.record.authOrigin;
  try { await connect(saved.record, saved.remember); } catch (error) {
    localStorage.removeItem(storageKey);
    sessionStorage.removeItem(storageKey);
    notice(`自动连接失败：${error.message}`, true);
  }
}
boot();
