import test from "node:test";
import assert from "node:assert/strict";
import { nextOccurrence, nextNotifications, dueNotifications, occurrences, zonedTime } from "../site/lib/schedule.js";
import { createReminder, validateData, completeReminder, skipReminder, snoozeReminder } from "../site/lib/model.js";
import { buildPreset, HOLIDAYS } from "../site/lib/presets.js";

const tz = "Asia/Hong_Kong";
const at = (value) => new Date(value);
const reminder = (schedule, extra = {}) => createReminder({ title: "测试", schedule, ...extra }, "2020-01-01T00:00:00Z");
const nextDate = (r, now) => nextOccurrence(r, at(now), tz)?.date;

// Expected Chinese dates/solar terms cross-checked against HKO's public
// calendar tables: /tc/gts/time/calendar/text/files/T2025c.txt, T2027c.txt, T2028c.txt.
test("农历生日逐年换算，跨公历年份仍可找到春节", () => {
  const r = reminder({ type: "lunarYearly", month: 1, day: 1, time: "09:00" });
  assert.equal(nextDate(r, "2026-12-01T16:00:00Z"), "2027-02-06");
  assert.equal(nextDate(r, "2027-03-01T00:00:00Z"), "2028-01-26");
});

test("除夕按腊月最后一天计算，腊月二十九也会提醒", () => {
  const r = reminder({ type: "lunarEve", time: "09:00" });
  assert.equal(nextDate(r, "2026-12-01T00:00:00Z"), "2027-02-05");
  assert.equal(nextDate(r, "2027-03-01T00:00:00Z"), "2028-01-25");
});

test("农历闰月四种策略区分普通月、优先闰月、仅闰月和两次", () => {
  const s = { type: "lunarYearly", month: 6, day: 1, time: "09:00" };
  const dates = (leapPolicy, year = 2025) => occurrences(reminder({ ...s, leapPolicy }), `${year}-01-01`, `${year}-12-31`, tz).map((o) => o.date);
  assert.deepEqual(dates("regular"), ["2025-06-25"]);
  assert.deepEqual(dates("preferLeap"), ["2025-07-25"]);
  assert.deepEqual(dates("leapOnly"), ["2025-07-25"]);
  assert.deepEqual(dates("both"), ["2025-06-25", "2025-07-25"]);
  assert.equal(dates("preferLeap", 2026).length, 1);
  assert.equal(dates("leapOnly", 2026).length, 0);
});

test("农历三十在小月可取最后一天或跳过", () => {
  const s = { type: "lunarYearly", month: 2, day: 30, time: "09:00" };
  assert.equal(nextDate(reminder({ ...s, missingDay: "last" }), "2026-01-01T00:00:00Z"), "2026-04-16");
  assert.equal(occurrences(reminder({ ...s, missingDay: "skip" }), "2026-01-01", "2026-12-31", tz).length, 0);
});

test("清明和冬至取对应年份的节气日期，不固定农历日期", () => {
  assert.equal(nextDate(reminder({ type: "solarTerm", term: "清明", time: "09:00" }), "2028-01-01T00:00:00Z"), "2028-04-04");
  assert.equal(nextDate(reminder({ type: "solarTerm", term: "冬至", time: "09:00" }), "2027-01-01T00:00:00Z"), "2027-12-22");
});

test("母亲节、父亲节与最后一个周五按星期计算", () => {
  assert.equal(nextDate(reminder({ type: "nthWeekday", month: 5, nth: 2, weekday: 7, time: "09:00" }), "2027-01-01T00:00:00Z"), "2027-05-09");
  assert.equal(nextDate(reminder({ type: "nthWeekday", month: 6, nth: 3, weekday: 7, time: "09:00" }), "2027-01-01T00:00:00Z"), "2027-06-20");
  assert.equal(nextDate(reminder({ type: "nthWeekday", month: 2, nth: -1, weekday: 5, time: "09:00" }), "2027-01-01T00:00:00Z"), "2027-02-26");
});

test("月末、短月份缺日和闰日的两种处理方式", () => {
  assert.equal(nextDate(reminder({ type: "monthly", day: "last", time: "09:00" }), "2027-02-01T00:00:00Z"), "2027-02-28");
  assert.equal(nextDate(reminder({ type: "monthly", day: 31, missingDay: "skip", time: "09:00" }), "2027-04-01T00:00:00Z"), "2027-05-31");
  assert.equal(nextDate(reminder({ type: "yearly", month: 2, day: 29, missingDay: "skip", time: "09:00" }), "2027-01-01T00:00:00Z"), "2028-02-29");
  assert.equal(nextDate(reminder({ type: "yearly", month: 2, day: 29, missingDay: "skip", time: "09:00" }), "2025-01-01T00:00:00Z"), "2028-02-29");
  assert.equal(nextDate(reminder({ type: "nthWeekday", month: 2, nth: 5, weekday: 7, time: "09:00" }), "2026-01-01T00:00:00Z"), "2032-02-29");
});

test("提前提醒跨年，已经错过的多个阶段只补最近一个", () => {
  const r = reminder({ type: "yearly", month: 1, day: 1, time: "09:00" }, { remindBeforeDays: [7, 1, 0] });
  const early = dueNotifications(r, at("2026-12-25T01:00:00Z"), tz);
  assert.equal(early.length, 1);
  assert.equal(early[0].occurrenceKey, "yearly:2027");
  assert.equal(early[0].offsetDays, 7);
  const missed = dueNotifications(r, at("2027-01-01T02:00:00Z"), tz);
  assert.equal(missed.length, 1);
  assert.equal(missed[0].offsetDays, 0);
});

test("新建时已经过去的提前阶段不会补发，未来阶段仍有效", () => {
  const r = reminder({ type: "yearly", month: 1, day: 1, time: "09:00" }, { createdAt: "2026-12-26T00:00:00Z", remindBeforeDays: [7, 1, 0] });
  assert.deepEqual(dueNotifications(r, at("2026-12-27T01:00:00Z"), tz), []);
  assert.equal(nextNotifications(r, at("2026-12-27T01:00:00Z"), tz)[0].offsetDays, 1);
});

test("完成和跳过只影响本周期，次年/下周仍能找到", () => {
  const r = reminder({ type: "yearly", month: 12, day: 2, time: "09:00" });
  const done = completeReminder(r, "2026-12-02T04:00:00Z", tz);
  assert.equal(done.enabled, true);
  assert.equal(nextDate(done, "2026-12-02T04:00:00Z"), "2027-12-02");
  assert.deepEqual(dueNotifications(done, at("2026-12-02T04:00:00Z"), tz), []);
  const weekly = reminder({ type: "weekly", weekdays: [1], time: "09:00" });
  const skipped = skipReminder(weekly, "2026-12-06T00:00:00Z", tz);
  assert.equal(nextDate(skipped, "2026-12-06T00:00:00Z"), "2026-12-14");
});

test("完成后N天从实际完成日重新计算；跳过也能继续下一次", () => {
  const r = reminder({ type: "interval", firstAt: "2026-12-02T01:00:00Z", days: 30, time: "09:00" });
  const done = completeReminder(r, "2026-12-05T10:00:00Z", tz);
  assert.equal(nextDate(done, "2026-12-05T10:00:00Z"), "2027-01-04");
  const skipped = skipReminder(done, "2027-01-04T04:00:00Z", tz);
  assert.equal(nextDate(skipped, "2027-01-04T04:00:00Z"), "2027-02-03");
});

test("稍后提醒有独立阶段键，完成后不会再发", () => {
  const r = reminder({ type: "once", at: "2026-12-02T01:00:00Z" });
  const snoozed = snoozeReminder(r, "2026-12-03T01:00:00Z", "2026-12-02T02:00:00Z", tz);
  assert.equal(dueNotifications(snoozed, at("2026-12-02T03:00:00Z"), tz).length, 0);
  const due = dueNotifications(snoozed, at("2026-12-03T01:00:00Z"), tz);
  assert.equal(due.length, 1);
  assert.match(due[0].key, /:snooze:/);
  assert.equal(dueNotifications(completeReminder(snoozed, "2026-12-03T02:00:00Z", tz), at("2026-12-03T03:00:00Z"), tz).length, 0);
});

test("稍后提醒可跨越七天补发窗口，不会丢失延后一个月的年度提醒", () => {
  const r = reminder({ type: "yearly", month: 12, day: 2, time: "09:00" });
  const snoozed = snoozeReminder(r, "2027-01-02T01:00:00Z", "2026-12-02T02:00:00Z", tz);
  assert.equal(nextNotifications(snoozed, at("2026-12-03T00:00:00Z"), tz)[0].notifyAt, "2027-01-02T01:00:00Z");
  assert.equal(dueNotifications(snoozed, at("2027-01-02T02:00:00Z"), tz).length, 1);
  assert.ok(dueNotifications(snoozed, at("2027-12-02T02:00:00Z"), tz).some((n) => n.occurrenceKey === "yearly:2027"));
});

test("修改日期规则使用新周期键，旧日期的通知不会误压掉新日期", () => {
  const r = reminder({ type: "monthly", day: 2, time: "09:00" });
  const old = dueNotifications(r, at("2026-12-02T02:00:00Z"), tz)[0];
  const edited = { ...r, ruleRevision: "new-rule", schedule: { ...r.schedule, day: 5 } };
  const current = dueNotifications(edited, at("2026-12-05T02:00:00Z"), tz)[0];
  assert.notEqual(current.occurrenceKey, old.occurrenceKey);
});

test("按用户时区而非执行机器时区换算，提前天数跨DST保持当地时刻", () => {
  assert.equal(zonedTime("2027-03-13", "09:00", "America/New_York"), "2027-03-13T14:00:00.000Z");
  assert.equal(zonedTime("2027-03-14", "09:00", "America/New_York"), "2027-03-14T13:00:00.000Z");
  const r = reminder({ type: "once", at: "2027-03-14T13:00:00Z" }, { remindBeforeDays: [1, 0] });
  assert.equal(nextNotifications(r, at("2027-03-12T00:00:00Z"), "America/New_York")[0].notifyAt, "2027-03-13T14:00:00.000Z");
});

test("新模板不带虚构出生年份；全部节日规则可校验并预览", () => {
  const birthday = buildPreset("lunar-birthday", { title: "妈妈生日" });
  assert.equal(birthday.birthYear, undefined);
  assert.deepEqual(birthday.remindBeforeDays, [7, 0]);
  for (const holiday of HOLIDAYS) {
    const r = createReminder(buildPreset(holiday.id), "2026-12-01T16:00:00Z");
    assert.ok(nextDate(r, "2026-12-01T16:00:00Z"), holiday.id);
  }
});

test("非法日期、重复ID、危险处理链接在写入前被拒绝", () => {
  assert.throws(() => reminder({ type: "yearly", month: 2, day: 30 }), /公历月日/);
  assert.throws(() => reminder({ type: "weekly", weekdays: [0], time: "09:00" }), /每周/);
  assert.throws(() => reminder({ type: "daily", time: "09:00" }, { actionUrl: "javascript:alert(1)" }), /http/);
  const r = reminder({ type: "daily", time: "09:00" });
  assert.throws(() => validateData({ version: 2, timeZone: tz, reminders: [r, r] }), /重复的提醒 id/);
});
