/** Declarative command catalogue shared by the chat input and command menu. */
export const CHAT_SLASH_COMMANDS = [
  { command: 'delivery', label: '/delivery · 复杂需求生成', description: '启动分析、方案、规划、任务拆分、隔离执行与复核流程' },
  { command: 'requirement', label: '/requirement', description: '开始需求分析、代码分析、澄清与评测' },
  { command: 'requirement-modeling', label: '/requirement-modeling', description: '将已明确需求建模为标准化规格与验收文档' },
  { command: 'spec', label: '/spec', description: '基于需求建模和代码证据构建并校验实施规格' },
  { command: 'dsl', label: '/dsl', description: '从已确认的规格生成 DSL，可用 /dsl java-domain 提前检查 Java 目标' },
  { command: 'coding', label: '/coding', description: '确定性生成参考代码，使用 /coding java-domain 生成并验证 Java/Maven 领域模块' },
  { command: 'verify-host', label: '/verify-host', description: '预览宿主补丁，或用 /verify-host run 在隔离副本运行 Maven 验收' },
  { command: 'file', label: '/file', description: '添加一个或多个文件到当前消息' },
  { command: 'folder', label: '/folder', description: '添加一个文件夹到当前消息' },
] as const

export type ChatSlashCommand = typeof CHAT_SLASH_COMMANDS[number]['command']

export interface SlashPopoverItem {
  kind: 'command' | 'skill'
  /** Token typed after `/`. */
  name: string
  /** Text shown in the row. */
  label: string
  description: string
}

/** Skills are named with `[a-z0-9._-]`, so the trigger token must accept dots and underscores. */
export function activeSlashCommand(input: string, isSymposium: boolean): string | null {
  const match = input.match(/^\/([a-z0-9._-]*)$/i)
  return !isSymposium && match ? match[1].toLowerCase() : null
}

/**
 * One flat list keeps the existing single-index keyboard model: commands first, then
 * skills. A skill that shares a command's name stays listed — the group header and the
 * row's own kind tell them apart, and hiding an installed skill would be worse.
 */
export function buildSlashPopoverItems(
  query: string,
  skills: ReadonlyArray<{ name: string; description: string }>,
  options: { allowDelivery?: boolean } = {},
): SlashPopoverItem[] {
  const commands: SlashPopoverItem[] = CHAT_SLASH_COMMANDS
    .filter((item) => item.command !== 'delivery' || options.allowDelivery !== false)
    .filter((item) => item.command.startsWith(query))
    .map((item) => ({ kind: 'command', name: item.command, label: item.label, description: item.description }))
  const skillItems: SlashPopoverItem[] = skills
    .filter((skill) => skill.name.toLowerCase().startsWith(query))
    .map((skill) => ({ kind: 'skill', name: skill.name, label: `/${skill.name}`, description: skill.description }))
  return [...commands, ...skillItems]
}

export function parseDeliveryCommand(input: string): { requirement: string; title: string } | null {
  const match = input.trim().match(/^\/delivery(?:\s+([\s\S]*))?$/i)
  if (!match) return null
  const requirement = match[1]?.trim() ?? ''
  // The complete requirement is preserved; only the display title is shortened.
  const title = requirement.split(/\r?\n/, 1)[0].slice(0, 80).replace(/[\uD800-\uDBFF]$/, '')
  return { requirement, title }
}

export const deliveryCommandCopy = {
  zh: { title: '复杂需求生成', hint: '填写需求并可附加文档、图片或引用，发送后在右侧“流程”查看。', cancel: '退出复杂需求命令', busy: '正在创建复杂需求流程…', empty: '请在 /delivery 后填写需求内容，再发送以启动流程。', project: '请在本地项目的普通会话中使用 /delivery。', failed: '复杂需求流程创建失败，请重试。' },
  en: { title: 'Complex delivery', hint: 'Add requirements, documents, images or quotations and send. Follow Workflow on the right.', cancel: 'Exit delivery command', busy: 'Creating delivery…', empty: 'Describe the requirement after /delivery, then send to start.', project: 'Use /delivery in a local project chat.', failed: 'Could not create the delivery. Retry to continue.' },
  ja: { title: '複雑な要件の生成', hint: '要件と資料・画像・引用を添えて送信し、右側のフローで確認できます。', cancel: 'フローコマンドを終了', busy: 'フローを作成中…', empty: '/delivery の後に要件を入力して送信してください。', project: 'ローカルプロジェクトの通常チャットで /delivery を使用してください。', failed: 'フローを作成できませんでした。再試行してください。' },
}
