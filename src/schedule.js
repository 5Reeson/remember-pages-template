const clock = (date, timeZone) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
};

const pad = (value) => String(value).padStart(2, "0");
const wallTime = ({ year, month, day, hour, minute }) =>
  `${year}-${month}-${day}T${hour}:${minute}`;
const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export function dueOccurrence(reminder, now, timeZone) {
  if (!reminder.enabled || !reminder.schedule) return null;

  const { schedule } = reminder;
  const createdAt = Date.parse(reminder.createdAt);
  if (!Number.isFinite(createdAt)) return null;

  if (schedule.type === "once") {
    const dueAt = Date.parse(schedule.at);
    return Number.isFinite(dueAt) && createdAt <= dueAt && now.getTime() >= dueAt
      ? `once:${schedule.at}`
      : null;
  }

  const current = clock(now, timeZone);
  const year = Number(current.year);
  const month = schedule.type === "yearly" ? Number(schedule.month) : Number(current.month);
  const day = Math.min(Number(schedule.day), lastDay(year, month));
  const time = schedule.time;
  if (
    !["monthly", "yearly"].includes(schedule.type) ||
    !Number.isInteger(month) || month < 1 || month > 12 ||
    !Number.isInteger(day) || day < 1 ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)
  ) return null;

  const occurrence = `${year}-${pad(month)}-${pad(day)}T${time}`;
  if (wallTime(current) < occurrence || wallTime(clock(new Date(createdAt), timeZone)) > occurrence) {
    return null;
  }
  return schedule.type === "monthly"
    ? `monthly:${year}-${pad(month)}`
    : `yearly:${year}`;
}

export function describeSchedule(schedule, timeZone) {
  if (schedule.type === "once") {
    return new Intl.DateTimeFormat("zh-CN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(schedule.at));
  }
  if (schedule.type === "monthly") return `每月 ${schedule.day} 日 ${schedule.time}`;
  return `每年 ${schedule.month} 月 ${schedule.day} 日 ${schedule.time}`;
}
