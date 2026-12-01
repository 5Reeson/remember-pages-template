import { Solar, Lunar, LunarMonth, LunarYear } from "../vendor/lunar.js";

export const SOLAR_TERMS = ["小寒", "大寒", "立春", "雨水", "惊蛰", "春分", "清明", "谷雨", "立夏", "小满", "芒种", "夏至", "小暑", "大暑", "立秋", "处暑", "白露", "秋分", "寒露", "霜降", "立冬", "小雪", "大雪", "冬至"];
const DAY = 86400000;
const pad = (n) => String(n).padStart(2, "0");
const formatters = new Map();
export function localParts(value, timeZone = "Asia/Hong_Kong") {
  if (!formatters.has(timeZone)) formatters.set(timeZone, new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }));
  return Object.fromEntries(formatters.get(timeZone).formatToParts(new Date(value)).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
}
const ymd = ({ year, month, day }) => `${year}-${pad(month)}-${pad(day)}`;
export const dateInZone = (value, tz) => ymd(localParts(value, tz));
export const addDays = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
function searchYears(schedule) {
  if (schedule.leapPolicy === "leapOnly") return 80;
  if (schedule.type === "nthWeekday" && schedule.nth === 5) return 40;
  if (schedule.type === "yearly" && schedule.month === 2 && schedule.day === 29 && schedule.missingDay === "skip") return 8;
  return 2;
}

// Convert wall-clock time without depending on the browser/runner's own zone.
// In a DST gap we advance to the next matching wall-clock minute.
export function zonedTime(date, time = "09:00", timeZone = "Asia/Hong_Kong") {
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = time.split(":").map(Number);
  const target = Date.UTC(y, m - 1, d, h, min);
  let guess = target;
  const visited = [];
  for (let i = 0; i < 4; i++) {
    const p = localParts(guess, timeZone);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (wall === target) return new Date(guess).toISOString();
    visited.push(guess);
    guess += target - wall;
    if (visited.includes(guess)) return new Date(Math.max(guess, ...visited)).toISOString();
  }
  return new Date(guess).toISOString();
}

const termDates = new Map();
function termDate(year, term) {
  const key = `${year}:${term}`;
  if (!termDates.has(key)) {
    let result;
    for (const y of [year, year + 1]) {
      const date = Lunar.fromYmd(y, 1, 1).getJieQiTable()[term];
      if (date?.getYear() === year) { result = date.toYmd(); break; }
    }
    termDates.set(key, result);
  }
  return termDates.get(key);
}

function ignored(reminder, key) {
  return reminder.completedOccurrences?.includes(key) || reminder.skippedOccurrences?.includes(key);
}
export function offsets(reminder) {
  return [...new Set(reminder.remindBeforeDays || [0])].sort((a, b) => b - a);
}

export function occurrences(reminder, from, to, timeZone = "Asia/Hong_Kong", limit = Infinity) {
  const s = reminder.schedule;
  if (!s) return [];
  const result = [];
  const firstYear = Number(from.slice(0, 4)), lastYear = Number(to.slice(0, 4));
  const push = (date, key, at) => {
    if (reminder.ruleRevision) key += `@${reminder.ruleRevision}`;
    if (!date || date < from || date > to || ignored(reminder, key)) return;
    const eventAt = at || zonedTime(date, s.time || "09:00", timeZone);
    if (Date.parse(eventAt) < Date.parse(reminder.createdAt)) return;
    result.push({ key, date, at: eventAt });
  };
  if (s.type === "once") push(dateInZone(s.at, timeZone), `once:${s.at}`, s.at);
  if (s.type === "interval") {
    const anchor = [reminder.completedAt, reminder.intervalAnchorAt].filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
    const at = anchor ? zonedTime(addDays(dateInZone(anchor, timeZone), s.days), s.time || "09:00", timeZone) : s.firstAt;
    push(dateInZone(at, timeZone), `interval:${anchor || s.firstAt}`, at);
  }
  if (["daily", "weekly"].includes(s.type)) {
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
      if (s.type === "daily" || s.weekdays.includes(weekday)) push(date, `${s.type}:${date}`);
      if (result.length >= limit) break;
    }
  }
  if (s.type === "monthly") {
    for (let y = firstYear; y <= lastYear; y++) for (let m = 1; m <= 12; m++) {
      const max = lastDay(y, m);
      if (s.day !== "last" && s.day > max && s.missingDay === "skip") continue;
      const day = s.day === "last" ? max : Math.min(s.day, max);
      push(`${y}-${pad(m)}-${pad(day)}`, `monthly:${y}-${pad(m)}`);
    }
  }
  for (let y = firstYear; y <= lastYear; y++) {
    if (s.type === "yearly") {
      const max = lastDay(y, s.month);
      if (s.day <= max || s.missingDay !== "skip") push(`${y}-${pad(s.month)}-${pad(Math.min(s.day, max))}`, `yearly:${y}`);
    }
    if (s.type === "solarTerm") push(termDate(y, s.term), `solarTerm:${s.term}:${y}`);
    if (s.type === "nthWeekday") {
      const max = lastDay(y, s.month);
      const first = new Date(Date.UTC(y, s.month - 1, 1)).getUTCDay() || 7;
      const last = new Date(Date.UTC(y, s.month - 1, max)).getUTCDay() || 7;
      const day = s.nth === -1 ? max - ((last - s.weekday + 7) % 7) : 1 + ((s.weekday - first + 7) % 7) + (s.nth - 1) * 7;
      if (day <= max) push(`${y}-${pad(s.month)}-${pad(day)}`, `nthWeekday:${y}:${s.month}:${s.nth}:${s.weekday}`);
    }
  }
  if (["lunarYearly", "lunarMonthly", "lunarEve"].includes(s.type)) {
    for (let y = firstYear - 1; y <= lastYear; y++) {
      let months;
      if (s.type === "lunarMonthly") months = LunarYear.fromYear(y).getMonths().filter((m) => m.getYear() === y).map((m) => m.getMonth());
      else {
        const month = s.type === "lunarEve" ? 12 : s.month;
        const leap = LunarMonth.fromYm(y, -month);
        const policy = s.leapPolicy || "regular";
        months = policy === "leapOnly" ? (leap ? [-month] : []) : policy === "both" && leap ? [month, -month] : policy === "preferLeap" && leap ? [-month] : [month];
      }
      for (const m of months) {
        const lunarMonth = LunarMonth.fromYm(y, m);
        if (!lunarMonth) continue;
        const max = lunarMonth.getDayCount();
        const day = s.type === "lunarEve" ? max : s.day;
        if (day > max && s.missingDay === "skip") continue;
        const date = Lunar.fromYmd(y, m, Math.min(day, max)).getSolar().toYmd();
        push(date, `${s.type}:${y}:${m}:${s.type === "lunarEve" ? "last" : s.day}`);
      }
    }
  }
  return result.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function nextOccurrence(reminder, now = new Date(), timeZone = "Asia/Hong_Kong") {
  if (!reminder.enabled) return null;
  const today = dateInZone(now, timeZone);
  if (["once", "interval"].includes(reminder.schedule.type)) {
    return occurrences(reminder, "0001-01-01", "9999-12-31", timeZone)[0] || null;
  }
  // An uncommon leap-month birthday may be several years away.
  const years = searchYears(reminder.schedule);
  const daily = ["daily", "weekly"].includes(reminder.schedule.type);
  const from = daily && Date.parse(zonedTime(today, reminder.schedule.time || "09:00", timeZone)) < +now ? addDays(today, 1) : today;
  return occurrences(reminder, from, `${Number(today.slice(0, 4)) + years}-12-31`, timeZone, daily ? 1 : Infinity).find((o) => Date.parse(o.at) >= +now) || null;
}

// Completing/skipping a repeat on its due date should target today's event,
// including after its clock time has passed, rather than next month's event.
export function effectiveOccurrence(reminder, now = new Date(), timeZone = "Asia/Hong_Kong") {
  if (!reminder.enabled) return null;
  const today = dateInZone(now, timeZone);
  return occurrences(reminder, today, today, timeZone)[0] || nextOccurrence(reminder, now, timeZone);
}

function notificationsFor(reminder, events, timeZone) {
  const notifications = [];
  for (const event of events) {
    if (reminder.snooze?.occurrenceKey === event.key) {
      notifications.push({ key: `${reminder.id}:${event.key}:snooze:${reminder.snooze.id}`, occurrenceKey: event.key, eventAt: event.at, notifyAt: reminder.snooze.until, offsetDays: 0, snoozed: true });
      continue;
    }
    for (const days of offsets(reminder)) {
      const local = localParts(event.at, timeZone);
      const notifyAt = days === 0 ? event.at : zonedTime(addDays(event.date, -days), `${pad(local.hour)}:${pad(local.minute)}`, timeZone);
      if (Date.parse(notifyAt) < Date.parse(reminder.createdAt)) continue;
      notifications.push({ key: `${reminder.id}:${event.key}:before:${days}`, occurrenceKey: event.key, eventAt: event.at, notifyAt, offsetDays: days });
    }
  }
  return notifications.sort((a, b) => Date.parse(a.notifyAt) - Date.parse(b.notifyAt));
}

export function nextNotifications(reminder, now = new Date(), timeZone = "Asia/Hong_Kong", limit = 5) {
  if (!reminder.enabled) return [];
  const today = dateInZone(now, timeZone);
  if (["once", "interval"].includes(reminder.schedule.type)) {
    const event = nextOccurrence(reminder, now, timeZone);
    return event ? notificationsFor(reminder, [event], timeZone).filter((n) => Date.parse(n.notifyAt) >= +now).slice(0, limit) : [];
  }
  const daysPerEvent = { daily: 1, weekly: 7, monthly: 32, lunarMonthly: 32 }[reminder.schedule.type];
  const end = daysPerEvent ? addDays(today, Math.max(...offsets(reminder), 0) + daysPerEvent * (limit + 1)) : `${Number(today.slice(0, 4)) + searchYears(reminder.schedule)}-12-31`;
  const start = ["once", "interval"].includes(reminder.schedule.type) ? "1901-01-01" : today;
  const events = includeSnoozed(reminder, occurrences(reminder, start, end, timeZone), timeZone);
  return notificationsFor(reminder, events, timeZone)
    .filter((n) => Date.parse(n.notifyAt) >= +now).slice(0, limit);
}

export function dueNotifications(reminder, now = new Date(), timeZone = "Asia/Hong_Kong") {
  if (!reminder.enabled) return [];
  const today = dateInZone(now, timeZone);
  const start = ["once", "interval"].includes(reminder.schedule.type) ? "1901-01-01" : addDays(today, -7);
  const end = addDays(today, Math.max(...offsets(reminder), 0));
  const notifications = notificationsFor(reminder, includeSnoozed(reminder, occurrences(reminder, start, end, timeZone), timeZone), timeZone);
  // If several stages elapsed during downtime, send the latest one only.
  const latest = new Map();
  for (const n of notifications) if (Date.parse(n.notifyAt) <= +now && (n.snoozed || Date.parse(n.notifyAt) >= +now - 7 * DAY || ["once", "interval"].includes(reminder.schedule.type))) latest.set(n.occurrenceKey, n);
  return [...latest.values()];
}

function includeSnoozed(reminder, events, timeZone) {
  const s = reminder.snooze;
  if (s?.eventAt && !ignored(reminder, s.occurrenceKey) && !events.some((event) => event.key === s.occurrenceKey)) events.push({ key: s.occurrenceKey, at: s.eventAt, date: dateInZone(s.eventAt, timeZone) });
  return events;
}

export function describeSchedule(s, timeZone = "Asia/Hong_Kong") {
  const time = s.time || "09:00";
  const names = ["", "一", "二", "三", "四", "五", "六", "日"];
  if (s.type === "once") return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(s.at));
  if (s.type === "daily") return `每天 ${time}`;
  if (s.type === "weekly") return `每周${s.weekdays.map((d) => names[d]).join("、")} ${time}`;
  if (s.type === "monthly") return `每月 ${s.day === "last" ? "最后一天" : `${s.day} 日`} ${time}`;
  if (s.type === "yearly") return `每年 ${s.month} 月 ${s.day} 日 ${time}`;
  if (s.type === "lunarYearly") return `每年农历 ${s.month} 月 ${s.day} 日 ${time}${s.leapPolicy && s.leapPolicy !== "regular" ? `（${{ preferLeap: "有闰月取闰月，否则取普通月", leapOnly: "仅闰月", both: "普通月及闰月" }[s.leapPolicy]}）` : ""}`;
  if (s.type === "lunarMonthly") return `每个农历月 ${s.day} 日 ${time}`;
  if (s.type === "lunarEve") return `每年除夕（腊月最后一天）${time}`;
  if (s.type === "solarTerm") return `每年${s.term} ${time}`;
  if (s.type === "nthWeekday") return `每年 ${s.month} 月${s.nth === -1 ? "最后" : `第 ${s.nth}`}个周${names[s.weekday]} ${time}`;
  if (s.type === "interval") return `完成后 ${s.days} 天 ${time}`;
  return "未知规则";
}

// Compatibility entry point for the original PoC's consumers.
export function dueOccurrence(reminder, now, timeZone) {
  return dueNotifications(reminder, now, timeZone).find((n) => n.offsetDays === 0)?.occurrenceKey || null;
}
