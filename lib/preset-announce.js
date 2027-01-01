const MARK = '**开工先报动向'

const RULE = '      - **开工先报动向（这一句不算汇报）**：每轮一接到消息，在调用任何工具之前，先用一两句话告诉用户「我接下来要做什么、大概几步」，然后再执行；不许闷头做完才开口。\n'

const ANCHOR = /(\n\s+规矩：\r?\n)(\s+- 有就报，报\*\*增量\*\*)/

const QUIET = /没有就\*\*一个字都别说\*\*：([^\n]*?)（[^）\n]*不必先[^\n）]*打招呼）([。；]?)/g

const QUIET_NEXT = '没有就**别再汇报**：$1（开头那句动向之外，中途不必再打招呼）$2'

export function ensureAnnounceRule(text) {
  const src = String(text || '')
  if (src.includes(MARK)) return { text: src, changed: false }
  if (!ANCHOR.test(src)) return { text: src, changed: false }
  const rule = src.includes('\r\n') ? RULE.replace(/\n/g, '\r\n') : RULE
  const next = src.replace(ANCHOR, `$1${rule}$2`).replace(QUIET, QUIET_NEXT)
  return { text: next, changed: next !== src }
}
