import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createAgentService, errorResult } from "../src/agent-service.js";

const help = {
  usage: "npm run reminders -- <command> [id] [--json <JSON> | --file <path> | --stdin]",
  commands: ["list", "create", "update", "toggle", "delete", "complete", "skip", "snooze", "status", "preview", "presets"],
  credentials: "DATA_REPO=owner/private-repo；Token 从 DATA_REPO_TOKEN 或 GH_TOKEN 读取",
  examples: [
    'list --json \'{"includeDisabled":false}\'',
    'create --file reminder.json',
    'create --json \'{"presetId":"lunar-birthday","fields":{"title":"妈妈生日","schedule":{"month":8,"day":15}}}\'',
    'update REMINDER_ID --json \'{"patch":{"title":"新的标题"}}\'',
    'toggle REMINDER_ID --json \'{"enabled":false}\'',
    'snooze REMINDER_ID --json \'{"until":"2026-12-03T09:00:00+08:00"}\'',
    'preview --file reminder.json',
  ],
};

async function readStdin(input) {
  let text = "";
  for await (const chunk of input) text += chunk;
  return text;
}

export async function runCli(argv, { service = createAgentService(), stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    if (!argv.length || argv.includes("--help") || argv[0] === "help") {
      stdout.write(`${JSON.stringify({ ok: true, ...help }, null, 2)}\n`);
      return 0;
    }
    const [command, ...options] = argv;
    const args = {};
    let source;
    for (let index = 0; index < options.length; index++) {
      const option = options[index];
      if (["--json", "--file", "--stdin"].includes(option)) {
        if (source) throw new Error("--json、--file、--stdin 只能选择一个");
        source = option;
        const text = option === "--stdin" ? await readStdin(stdin)
          : option === "--file" ? await readFile(options[++index], "utf8")
          : options[++index];
        if (!text) throw new Error(`${option} 缺少 JSON 内容`);
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("参数应为 JSON 对象");
        Object.assign(args, parsed);
      } else if (option.startsWith("--")) {
        throw new Error(`未知选项：${option}；请使用 --help 查看用法`);
      } else if (!args.id) {
        args.id = option;
      } else {
        throw new Error("只能提供一个提醒 id");
      }
    }
    // A bare reminder JSON is convenient for files produced by another program.
    if (["create", "preview"].includes(command) && args.schedule && !args.reminder && !args.presetId) {
      const reminder = { ...args };
      for (const key of Object.keys(args)) delete args[key];
      args.reminder = reminder;
    }
    const result = await service.execute(command, args);
    stdout.write(`${JSON.stringify({ ok: true, ...result }, null, 2)}\n`);
    return 0;
  } catch (error) {
    stderr.write(`${JSON.stringify({ ok: false, error: errorResult(error) })}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
