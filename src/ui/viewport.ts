import type { TranscriptMessage } from '../controller/types.js'

function wrappedRows(text: string, width: number): number {
  return text
    .split('\n')
    .reduce((rows, line) => rows + Math.max(1, Math.ceil(Array.from(line).length / width)), 0)
}

export function truncateToRows(text: string, width: number, rows: number): string {
  const safeWidth = Math.max(12, width)
  const limit = safeWidth * Math.max(1, rows)
  const characters = Array.from(text)
  if (wrappedRows(text, safeWidth) <= rows) return text
  return `${characters.slice(0, Math.max(1, limit - 1)).join('')}…`
}

export function fitTranscript(
  messages: TranscriptMessage[],
  rowBudget: number,
  width: number,
): TranscriptMessage[] {
  const safeWidth = Math.max(12, width)
  let remaining = Math.max(3, rowBudget)
  const selected: TranscriptMessage[] = []

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    const fullRows = Math.min(6, wrappedRows(message.text, safeWidth)) + 2
    if (fullRows <= remaining) {
      selected.unshift({ ...message, text: truncateToRows(message.text, safeWidth, 6) })
      remaining -= fullRows
      continue
    }
    if (selected.length === 0) {
      selected.unshift({
        ...message,
        text: truncateToRows(message.text, safeWidth, Math.max(1, remaining - 2)),
      })
    }
    break
  }
  return selected
}
