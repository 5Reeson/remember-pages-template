import { SOLAR_TERMS, effectiveOccurrence } from "./schedule.js?v=2.2";

const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const dateTime = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) && /[zZ]|[+-]\d\d:\d\d$/.test(value);
const fail = (message) => { throw new Error(message); };

export function validateReminder(reminder) {
  if (!reminder || typeof reminder !== "object") fail("提醒必须是对象");
  if (typeof reminder.id !== "string" || !reminder.id.trim() || reminder.id.length > 200) fail("提醒需要唯一 id");
  if (typeof reminder.title !== "string" || !reminder.title.trim() || reminder.title.length > 100) fail("提醒标题应为 1～100 字");
  if (reminder.note != null && (typeof reminder.note !== "string" || reminder.note.length > 1000)) fail("备注最多 1000 字");
  if (typeof reminder.enabled !== "boolean") fail("enabled 必须是布尔值");
  if (!dateTime(reminder.createdAt)) fail("createdAt 需要含时区的有效日期时间");
  if (reminder.completedAt && !dateTime(reminder.completedAt)) fail("completedAt 日期无效");
  if (reminder.intervalAnchorAt && !dateTime(reminder.intervalAnchorAt)) fail("intervalAnchorAt 日期无效");
  if (reminder.ruleRevision != null && (typeof reminder.ruleRevision !== "string" || reminder.ruleRevision.length > 200)) fail("日期规则版本无效");
  if (reminder.actionUrl) {
    let url;
    try { url = new URL(reminder.actionUrl); } catch { fail("处理链接格式无效"); }
    if (!["https:", "http:"].includes(url.protocol)) fail("处理链接只支持 http/https");
  }
  if (reminder.birthYear != null && !integer(reminder.birthYear, 1901, 2100)) fail("出生年份应在 1901～2100 之间，未知可留空");
  if (reminder.remindBeforeDays != null && (!Array.isArray(reminder.remindBeforeDays) || !reminder.remindBeforeDays.length || reminder.remindBeforeDays.length > 10 || reminder.remindBeforeDays.some((d) => !integer(d, 0, 366)))) fail("提前提醒天数应为 0～366 的整数，最多 10 个阶段");
  for (const key of ["completedOccurrences", "skippedOccurrences"]) if (reminder[key] && (!Array.isArray(reminder[key]) || reminder[key].some((v) => typeof v !== "string"))) fail(`${key} 应为周期键数组`);
  const s = reminder.schedule;
  if (!s || typeof s !== "object") fail("缺少提醒规则 schedule");
  const types = ["once", "daily", "weekly", "monthly", "yearly", "lunarYearly", "lunarMonthly", "lunarEve", "solarTerm", "nthWeekday", "interval"];
  if (!types.includes(s.type)) fail("不支持的重复规则");
  if (s.type === "once" && !dateTime(s.at)) fail("临时提醒需要含时区的有效 at");
  if (s.type !== "once" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time || "09:00")) fail("提醒时间应为 HH:mm");
  if (s.type === "weekly" && (!Array.isArray(s.weekdays) || !s.weekdays.length || s.weekdays.some((d) => !integer(d, 1, 7)))) fail("每周提醒需要选择周一到周日（1～7）");
  if (s.type === "monthly" && s.day !== "last" && !integer(s.day, 1, 31)) fail("每月日期应为 1～31 或 last");
  if (["yearly", "lunarYearly", "nthWeekday"].includes(s.type) && !integer(s.month, 1, 12)) fail("月份应为 1～12");
  if (s.type === "yearly" && !integer(s.day, 1, new Date(Date.UTC(2024, s.month, 0)).getUTCDate())) fail("公历月日无效");
  if (["lunarYearly", "lunarMonthly"].includes(s.type) && !integer(s.day, 1, 30)) fail("农历日期应为初一至三十（1～30）");
  if (s.leapPolicy && !["regular", "preferLeap", "leapOnly", "both"].includes(s.leapPolicy)) fail("农历闰月策略无效");
  if (s.missingDay && !["last", "skip"].includes(s.missingDay)) fail("不存在日期的处理方式应为 last 或 skip");
  if (s.type === "solarTerm" && !SOLAR_TERMS.includes(s.term)) fail("请选择有效的二十四节气");
  if (s.type === "nthWeekday" && (!(s.nth === -1 || integer(s.nth, 1, 5)) || !integer(s.weekday, 1, 7))) fail("按星期计算需要第 1～5 个或最后一个周一至周日");
  if (s.type === "interval" && (!integer(s.days, 1, 3650) || !dateTime(s.firstAt))) fail("维护提醒需要 1～3650 天的周期和首次日期 firstAt");
  if (reminder.snooze && (!dateTime(reminder.snooze.until) || typeof reminder.snooze.occurrenceKey !== "string" || typeof reminder.snooze.id !== "string")) fail("稍后提醒格式无效");
  return reminder;
}

export function validateData(data) {
  if (!data || ![1, 2].includes(data.version) || !Array.isArray(data.reminders)) fail("提醒文件应包含 version（1 或 2）和 reminders 数组");
  try { new Intl.DateTimeFormat("zh-CN", { timeZone: data.timeZone || "Asia/Hong_Kong" }); } catch { fail("提醒文件的时区无效"); }
  const ids = new Set();
  for (const reminder of data.reminders) {
    validateReminder(reminder);
    if (ids.has(reminder.id)) fail(`重复的提醒 id：${reminder.id}`);
    ids.add(reminder.id);
  }
  return data;
}

export function createReminder(input, nowISO = new Date().toISOString()) {
  const reminder = { id: crypto.randomUUID(), title: "", note: "", enabled: true, createdAt: nowISO, category: "custom", remindBeforeDays: [0], ...structuredClone(input) };
  reminder.title = reminder.title.trim();
  reminder.note = reminder.note?.trim() || "";
  return validateReminder(reminder);
}

function target(reminder, nowISO, timeZone) {
  const occurrence = effectiveOccurrence(reminder, new Date(nowISO), timeZone);
  if (!occurrence) fail("没有可处理的本次提醒");
  return occurrence;
}
export function completeReminder(reminder, nowISO = new Date().toISOString(), timeZone = "Asia/Hong_Kong") {
  const next = structuredClone(reminder);
  const occurrence = target(next, nowISO, timeZone);
  next.completedAt = nowISO;
  if (next.schedule.type === "once") next.enabled = false;
  if (next.schedule.type !== "interval") next.completedOccurrences = [...new Set([...(next.completedOccurrences || []), occurrence.key])];
  delete next.snooze;
  return validateReminder(next);
}
export function skipReminder(reminder, nowISO = new Date().toISOString(), timeZone = "Asia/Hong_Kong") {
  const next = structuredClone(reminder);
  const occurrence = target(next, nowISO, timeZone);
  next.skippedOccurrences = [...new Set([...(next.skippedOccurrences || []), occurrence.key])];
  if (next.schedule.type === "interval") next.intervalAnchorAt = nowISO;
  delete next.snooze;
  return validateReminder(next);
}
export function snoozeReminder(reminder, untilISO, nowISO = new Date().toISOString(), timeZone = "Asia/Hong_Kong") {
  if (!dateTime(untilISO) || Date.parse(untilISO) <= Date.parse(nowISO)) fail("稍后提醒需要未来的日期时间");
  const next = structuredClone(reminder);
  const occurrence = target(next, nowISO, timeZone);
  next.snooze = { until: untilISO, occurrenceKey: occurrence.key, eventAt: occurrence.at, id: crypto.randomUUID() };
  return validateReminder(next);
}
