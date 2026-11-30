import test from "node:test";
import assert from "node:assert/strict";
import { dueOccurrence } from "../src/schedule.js";

const reminder = (schedule, createdAt = "2026-01-01T00:00:00Z") => ({
  enabled: true, createdAt, schedule,
});

test("一次性提醒到期后返回固定周期键", () => {
  const item = reminder({ type: "once", at: "2026-06-01T09:00:00Z" });
  assert.equal(dueOccurrence(item, new Date("2026-06-01T08:59:00Z"), "Asia/Hong_Kong"), null);
  assert.equal(dueOccurrence(item, new Date("2026-06-01T09:00:00Z"), "Asia/Hong_Kong"), "once:2026-06-01T09:00:00Z");
});

test("每月 31 日在短月按最后一天发送", () => {
  const item = reminder({ type: "monthly", day: 31, time: "09:00" });
  assert.equal(dueOccurrence(item, new Date("2026-02-28T00:59:00Z"), "Asia/Hong_Kong"), null);
  assert.equal(dueOccurrence(item, new Date("2026-02-28T01:00:00Z"), "Asia/Hong_Kong"), "monthly:2026-02");
});

test("每年 2 月 29 日在非闰年按 2 月 28 日发送", () => {
  const item = reminder({ type: "yearly", month: 2, day: 29, time: "09:00" });
  assert.equal(dueOccurrence(item, new Date("2026-02-28T01:00:00Z"), "Asia/Hong_Kong"), "yearly:2026");
  assert.equal(dueOccurrence(item, new Date("2028-02-28T01:00:00Z"), "Asia/Hong_Kong"), null);
  assert.equal(dueOccurrence(item, new Date("2028-02-29T01:00:00Z"), "Asia/Hong_Kong"), "yearly:2028");
});

test("重复提醒不会补发创建之前已经过去的本周期", () => {
  const item = reminder({ type: "monthly", day: 1, time: "09:00" }, "2026-06-01T02:00:00Z");
  assert.equal(dueOccurrence(item, new Date("2026-06-02T00:00:00Z"), "Asia/Hong_Kong"), null);
  assert.equal(dueOccurrence(item, new Date("2026-07-01T01:00:00Z"), "Asia/Hong_Kong"), "monthly:2026-07");
});

test("关闭的提醒不会发送", () => {
  const item = { ...reminder({ type: "once", at: "2026-06-01T09:00:00Z" }), enabled: false };
  assert.equal(dueOccurrence(item, new Date("2026-06-02T00:00:00Z"), "Asia/Hong_Kong"), null);
});
