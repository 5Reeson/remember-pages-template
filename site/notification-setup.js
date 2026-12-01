// Shared by the browser setup link and the local setup command.
export function notificationWorkflow(sourceRepo, ref = "main") {
  if (!/^[\w.-]+\/[\w.-]+$/.test(sourceRepo) || !/^(main|[a-f0-9]{40})$/.test(ref)) {
    throw new Error("无效的提醒程序仓库或版本");
  }
  return `name: Send reminders

on:
  schedule:
    - cron: '7 * * * *'
  push:
    paths: ['reminders.json']
  workflow_dispatch:

permissions:
  contents: write
  issues: write

concurrency:
  group: send-reminders
  cancel-in-progress: false

jobs:
  send:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v7
        with:
          repository: ${sourceRepo}
          ref: ${ref}
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 22
          cache: npm
      - run: npm ci --omit=dev
      - run: npm run send
        env:
          DATA_REPO: \${{ github.repository }}
          DATA_REPO_TOKEN: \${{ github.token }}
          REMINDER_CHANNEL: github
          REMINDER_ASSIGNEE: \${{ vars.REMINDER_ASSIGNEE }}
`;
}

export function pagesSource(location) {
  if (location.hostname.endsWith(".github.io")) {
    const owner = location.hostname.slice(0, -10);
    return `${owner}/${location.pathname.split("/").filter(Boolean)[0] || location.hostname}`;
  }
  return "5Reeson/remember-pages-template";
}
