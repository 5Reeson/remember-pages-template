import {
  createReminder, validateReminder, completeReminder, skipReminder, snoozeReminder,
} from "../site/lib/model.js";
import { nextOccurrence, nextNotifications, describeSchedule } from "../site/lib/schedule.js";
import { PRESETS, HOLIDAYS, buildPreset } from "../site/lib/presets.js";
import { RepositoryError, repositoryFromEnv } from "./repository.js";

const mutations = new Set(["create", "update", "toggle", "delete", "complete", "skip", "snooze"]);

function requiredId(args) {
  if (typeof args.id !== "string" || !args.id.trim()) throw new Error("请提供提醒 id");
  return args.id;
}

function date(value, fallback) {
  const result = value ? new Date(value) : fallback;
  if (!Number.isFinite(result.getTime())) throw new Error("时间应为含时区的 ISO 日期时间");
  return result;
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} 应为 JSON 对象`);
  return value;
}

export function createAgentService({ repository, env = process.env, now = () => new Date() } = {}) {
  let repo = repository;
  const getRepo = () => repo ||= repositoryFromEnv(env);

  function preview(reminder, at, timeZone, limit = 5) {
    validateReminder(reminder);
    new Intl.DateTimeFormat("zh-CN", { timeZone });
    return {
      reminder,
      timeZone,
      scheduleDescription: describeSchedule(reminder.schedule, timeZone),
      nextOccurrence: nextOccurrence(reminder, at, timeZone),
      notifications: nextNotifications(reminder, at, timeZone, limit),
      note: "通知时间是计划时间；实际发送需等待 GitHub Actions 检查，并可能延迟。",
    };
  }

  async function execute(command, args = {}) {
    object(args, "参数");
    const at = command === "preview" ? date(args.now, now()) : now();
    if (command === "presets") {
      return {
        presets: PRESETS,
        holidays: HOLIDAYS,
        ...(args.presetId ? { reminder: buildPreset(args.presetId, object(args.fields || {}, "fields")) } : {}),
      };
    }
    if (command === "preview" && args.reminder) {
      const reminder = createReminder(args.reminder, at.toISOString());
      return preview(reminder, at, args.timeZone || "Asia/Hong_Kong", args.limit);
    }
    if (command === "list" || command === "preview" || command === "status") {
      const repository = getRepo();
      const { data } = await repository.readReminders();
      const timeZone = data.timeZone || "Asia/Hong_Kong";
      if (command === "list") {
        const reminders = data.reminders.filter((reminder) =>
          (args.includeDisabled !== false || reminder.enabled) &&
          (!args.category || reminder.category === args.category) &&
          (!args.query || `${reminder.title} ${reminder.note || ""}`.toLowerCase().includes(String(args.query).toLowerCase()))
        );
        return { repository: repository.repo, timeZone, reminders: reminders.map((reminder) => ({
          ...reminder,
          nextOccurrence: nextOccurrence(reminder, at, timeZone),
          nextNotifications: nextNotifications(reminder, at, timeZone, 3),
        })) };
      }
      if (command === "status") {
        const { data: deliveries } = await repository.readDeliveries();
        return {
          repository: repository.repo,
          timeZone,
          total: data.reminders.length,
          enabled: data.reminders.filter((item) => item.enabled).length,
          deliveryStatus: deliveries.status || null,
          lastSuccessAt: deliveries.status?.lastSuccessAt || deliveries.lastSuccessAt || null,
          lastScheduledSuccessAt: deliveries.status?.lastScheduledSuccessAt || null,
          note: "状态来自发送程序的运行记录；Issue 创建成功不等于邮件已入箱。",
        };
      }
      const reminder = data.reminders.find((item) => item.id === requiredId(args));
      if (!reminder) throw new RepositoryError("找不到这条提醒", "REMINDER_NOT_FOUND");
      return preview(reminder, at, timeZone, args.limit);
    }
    if (!mutations.has(command)) throw new Error(`未知命令：${command}`);

    let changed;
    const result = await getRepo().updateReminders((data) => {
      data.version = 2;
      const timeZone = data.timeZone || "Asia/Hong_Kong";
      if (command === "create") {
        if (Boolean(args.reminder) === Boolean(args.presetId)) throw new Error("请提供 reminder 或 presetId，二选一");
        const input = args.presetId ? buildPreset(args.presetId, object(args.fields || {}, "fields")) : object(args.reminder, "reminder");
        changed = createReminder(input, at.toISOString());
        if (data.reminders.some((item) => item.id === changed.id)) throw new Error("提醒 id 已存在，请更新该提醒或使用新 id");
        data.reminders.push(changed);
        return data;
      }
      const index = data.reminders.findIndex((item) => item.id === requiredId(args));
      if (index === -1) throw new RepositoryError("找不到这条提醒", "REMINDER_NOT_FOUND");
      const current = data.reminders[index];
      if (command === "delete") {
        changed = { id: current.id, deleted: true };
        data.reminders.splice(index, 1);
        return data;
      }
      if (command === "update") {
        const patch = object(args.patch, "patch");
        if (patch.id && patch.id !== current.id) throw new Error("不能更改提醒 id");
        changed = { ...current, ...patch, id: current.id };
        if (patch.schedule && JSON.stringify(patch.schedule) !== JSON.stringify(current.schedule)) {
          changed.ruleRevision = crypto.randomUUID();
          delete changed.completedAt;
          delete changed.intervalAnchorAt;
          delete changed.snooze;
          changed.completedOccurrences = [];
          changed.skippedOccurrences = [];
        }
      } else if (command === "toggle") {
        if (typeof args.enabled !== "boolean") throw new Error("enabled 应为 true 或 false");
        changed = { ...current, enabled: args.enabled };
      } else if (command === "complete") {
        changed = completeReminder(current, at.toISOString(), timeZone);
      } else if (command === "skip") {
        changed = skipReminder(current, at.toISOString(), timeZone);
      } else if (command === "snooze") {
        if (!args.until) throw new Error("请提供 until，表示稍后提醒的 ISO 时间");
        changed = snoozeReminder(current, args.until, at.toISOString(), timeZone);
      }
      validateReminder(changed);
      data.reminders[index] = changed;
      return data;
    }, `Agent: ${command} reminder`);
    return { repository: getRepo().repo, reminder: changed, commitUrl: result.commitUrl, sha: result.sha };
  }
  return { execute };
}

export function errorResult(error) {
  return {
    code: error.code || "INVALID_REQUEST",
    message: error.message || "请求失败",
    ...(error.status ? { status: error.status } : {}),
  };
}
