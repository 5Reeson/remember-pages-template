import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { createAgentService, errorResult } from "./agent-service.js";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("本地时间 HH:mm，按数据仓库的 timeZone 解释");
const iso = z.string().datetime({ offset: true }).describe("含时区的 ISO 日期时间，例如 2026-12-03T09:00:00+08:00");
const missingDay = z.enum(["last", "skip"]).optional().describe("目标日期在短月不存在时：last 用月末，skip 跳过");
const schedule = z.discriminatedUnion("type", [
  z.object({ type: z.literal("once"), at: iso }),
  z.object({ type: z.literal("daily"), time }),
  z.object({ type: z.literal("weekly"), weekdays: z.array(z.number().int().min(1).max(7)).min(1), time }),
  z.object({ type: z.literal("monthly"), day: z.union([z.number().int().min(1).max(31), z.literal("last")]), time, missingDay }),
  z.object({ type: z.literal("yearly"), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31), time, missingDay }),
  z.object({ type: z.literal("lunarYearly"), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(30), time,
    leapPolicy: z.enum(["regular", "preferLeap", "leapOnly", "both"]).optional(), missingDay }),
  z.object({ type: z.literal("lunarMonthly"), day: z.number().int().min(1).max(30), time, missingDay }),
  z.object({ type: z.literal("lunarEve"), time }),
  z.object({ type: z.literal("solarTerm"), term: z.string().describe("二十四节气中文名，例如 清明、冬至"), time }),
  z.object({ type: z.literal("nthWeekday"), month: z.number().int().min(1).max(12), nth: z.union([z.number().int().min(1).max(5), z.literal(-1)]), weekday: z.number().int().min(1).max(7), time }),
  z.object({ type: z.literal("interval"), days: z.number().int().min(1).max(3650), firstAt: iso, time }),
]);
const input = z.object({
  id: z.string().optional().describe("可选的稳定 id；省略时生成，重复 id 会拒绝创建"),
  title: z.string().min(1).max(100),
  note: z.string().max(1000).optional(),
  enabled: z.boolean().optional(),
  category: z.string().optional(),
  schedule,
  remindBeforeDays: z.array(z.number().int().min(0).max(366)).min(1).max(10).optional().describe("提前多少天通知，例如 [7,1,0]；0 是当天"),
  actionUrl: z.string().url().optional().describe("通知中可打开的相关链接"),
  birthYear: z.number().int().min(1901).max(2100).optional(),
});
const id = z.string().min(1).describe("从 reminders_list 取得的提醒 id");
const fields = z.record(z.string(), z.unknown()).describe("预设参数；先通过 reminders_presets 查看预设和节日目录");
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

export function createReminderServer({ service = createAgentService() } = {}) {
  const server = new McpServer({ name: "remember-pages", version: "2.0.0" });
  const register = (name, description, inputSchema, annotations = readOnly) => {
    server.registerTool(`reminders_${name}`, { description, inputSchema, annotations }, async (args) => {
      try {
        const result = { ok: true, ...await service.execute(name, args) };
        return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        const result = { ok: false, error: errorResult(error) };
        return { isError: true, content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
      }
    });
  };
  register("list", "读取私有仓库中的提醒，附下一次事件与计划通知时间。", z.object({
    includeDisabled: z.boolean().optional(), category: z.string().optional(), query: z.string().optional(),
  }));
  register("presets", "查看可用提醒预设和节日目录；可选 presetId/fields 生成预设草稿，不保存。", z.object({
    presetId: z.string().optional(), fields: fields.optional(),
  }), { ...readOnly, openWorldHint: false });
  register("preview", "预览一条提醒未来的事件与通知时间，不提交仓库。提供 id 或 reminder；完整 reminder 可离线预览。", z.object({
    id: id.optional(), reminder: input.optional(), timeZone: z.string().optional(), limit: z.number().int().min(1).max(20).optional(),
  }));
  register("status", "读取提醒数量与发送程序最近运行记录；不触发发送，状态不等于邮件送达回执。", z.object({}));
  register("create", "在私有仓库创建提醒并提交 commit。提供 reminder 或 presetId/fields 二选一；不会立即发信。", z.object({
    reminder: input.optional(), presetId: z.string().optional(), fields: fields.optional(),
  }), write);
  register("update", "更新指定提醒并提交 commit。schedule 若提供须为完整对象；保持原 id 和未修改字段。", z.object({
    id, patch: input.omit({ id: true }).partial(),
  }), write);
  register("toggle", "开启或关闭指定提醒，不删除数据。", z.object({ id, enabled: z.boolean() }), { ...write, idempotentHint: true });
  register("delete", "删除指定提醒并提交 commit，操作可在 Git 历史中追溯。", z.object({ id }), { ...write, destructiveHint: true });
  register("complete", "完成当前周期；完成后重复的维护提醒从本次完成时间计算下次日期。", z.object({ id }), write);
  register("skip", "跳过当前周期，保留之后的重复规则。", z.object({ id }), write);
  register("snooze", "将当前周期稍后再提醒；until 必须是未来的含时区 ISO 时间。", z.object({ id, until: iso }), write);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const handle = serveStdio(() => createReminderServer());
  process.on("SIGINT", () => { void handle.close(); });
  process.on("SIGTERM", () => { void handle.close(); });
}
