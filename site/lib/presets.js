const atNine = (schedule) => ({ time: "09:00", ...schedule });
export const HOLIDAYS = [
  { id: "new-year", name: "元旦", group: "公历节日", schedule: atNine({ type: "yearly", month: 1, day: 1 }) },
  { id: "new-years-eve", name: "跨年夜", group: "公历节日", schedule: { type: "yearly", month: 12, day: 31, time: "18:00" } },
  { id: "valentines", name: "情人节", group: "公历节日", schedule: atNine({ type: "yearly", month: 2, day: 14 }) },
  { id: "labour", name: "劳动节", group: "公历节日", schedule: atNine({ type: "yearly", month: 5, day: 1 }) },
  { id: "national", name: "国庆节", group: "公历节日", schedule: atNine({ type: "yearly", month: 10, day: 1 }) },
  { id: "christmas", name: "圣诞节", group: "公历节日", schedule: atNine({ type: "yearly", month: 12, day: 25 }) },
  { id: "spring-festival", name: "春节", group: "农历节日", schedule: atNine({ type: "lunarYearly", month: 1, day: 1, leapPolicy: "regular" }) },
  { id: "lunar-eve", name: "除夕", group: "农历节日", schedule: atNine({ type: "lunarEve" }) },
  { id: "lantern", name: "元宵节", group: "农历节日", schedule: atNine({ type: "lunarYearly", month: 1, day: 15, leapPolicy: "regular" }) },
  { id: "dragon-boat", name: "端午节", group: "农历节日", schedule: atNine({ type: "lunarYearly", month: 5, day: 5, leapPolicy: "regular" }) },
  { id: "qixi", name: "七夕", group: "农历节日", schedule: atNine({ type: "lunarYearly", month: 7, day: 7, leapPolicy: "regular" }) },
  { id: "mid-autumn", name: "中秋节", group: "农历节日", schedule: atNine({ type: "lunarYearly", month: 8, day: 15, leapPolicy: "regular" }) },
  { id: "double-ninth", name: "重阳节", group: "农历节日", schedule: atNine({ type: "lunarYearly", month: 9, day: 9, leapPolicy: "regular" }) },
  { id: "laba", name: "腊八节", group: "农历节日", schedule: atNine({ type: "lunarYearly", month: 12, day: 8, leapPolicy: "regular" }) },
  { id: "qingming", name: "清明", group: "节气", schedule: atNine({ type: "solarTerm", term: "清明" }) },
  { id: "winter-solstice", name: "冬至", group: "节气", schedule: atNine({ type: "solarTerm", term: "冬至" }) },
  { id: "mothers-day", name: "母亲节", group: "按星期计算", schedule: atNine({ type: "nthWeekday", month: 5, nth: 2, weekday: 7 }) },
  { id: "fathers-day", name: "父亲节", group: "按星期计算", schedule: atNine({ type: "nthWeekday", month: 6, nth: 3, weekday: 7 }) },
];

export const PRESETS = [
  { id: "birthday", name: "家人生日", category: "birthday", description: "公历或农历；出生年份可留空", defaultTitle: "家人生日", remindBeforeDays: [7, 0], schedule: atNine({ type: "yearly", month: 1, day: 1 }) },
  { id: "lunar-birthday", name: "农历生日", category: "birthday", description: "每年自动换算公历，明确闰月与大小月策略", defaultTitle: "家人农历生日", remindBeforeDays: [7, 0], schedule: atNine({ type: "lunarYearly", month: 1, day: 1, leapPolicy: "regular", missingDay: "last" }) },
  { id: "anniversary", name: "纪念日", category: "anniversary", description: "结婚、恋爱、入职等重要日子", defaultTitle: "纪念日", remindBeforeDays: [7, 0], schedule: atNine({ type: "yearly", month: 1, day: 1 }) },
  { id: "rent", name: "房租 / 账单", category: "bill", description: "按每月日期或月末提醒，附上处理链接", defaultTitle: "交房租", remindBeforeDays: [3, 0], schedule: atNine({ type: "monthly", day: 1, missingDay: "last" }) },
  { id: "subscription", name: "订阅续费", category: "subscription", description: "每月或每年续费前提醒", defaultTitle: "订阅续费", remindBeforeDays: [7, 1], schedule: atNine({ type: "monthly", day: 1 }) },
  { id: "trial", name: "试用结束", category: "subscription", description: "填实际结束日期，提前决定是否续费", defaultTitle: "试用即将结束", remindBeforeDays: [7, 1], schedule: { type: "once" } },
  { id: "expiry", name: "证件 / 合同到期", category: "expiry", description: "填写实际到期日，提前准备材料", defaultTitle: "证件到期", remindBeforeDays: [30, 7, 1], schedule: { type: "once" } },
  { id: "developer-expiry", name: "域名 / 证书 / Token", category: "developer", description: "手动登记到期日，支持脚本和 Agent 更新", defaultTitle: "域名 / 证书到期", remindBeforeDays: [30, 7, 1], schedule: { type: "once" } },
  { id: "family", name: "联系家人", category: "family", description: "每周给家里打个电话", defaultTitle: "给家里打电话", remindBeforeDays: [0], schedule: { type: "weekly", weekdays: [7], time: "19:00" } },
  { id: "maintenance", name: "家居维护", category: "maintenance", description: "从上次完成日期重新计算周期", defaultTitle: "更换滤芯", remindBeforeDays: [7, 0], schedule: { type: "interval", days: 90, time: "09:00" } },
  { id: "temporary", name: "临时提醒", category: "custom", description: "一次性的约定、预约或待办", defaultTitle: "", remindBeforeDays: [0], schedule: { type: "once" } },
];

export function buildPreset(presetId, fields = {}) {
  const preset = PRESETS.find((p) => p.id === presetId);
  const holiday = HOLIDAYS.find((h) => h.id === presetId || `holiday:${h.id}` === presetId);
  if (!preset && !holiday) throw new Error("找不到该提醒预设");
  const base = preset || { defaultTitle: holiday.name, category: "holiday", remindBeforeDays: [3, 0], schedule: holiday.schedule };
  return {
    title: base.defaultTitle, note: "", enabled: true, category: base.category,
    remindBeforeDays: [...base.remindBeforeDays], presetId,
    ...structuredClone(fields),
    schedule: { ...structuredClone(base.schedule), ...structuredClone(fields.schedule || {}) },
  };
}
