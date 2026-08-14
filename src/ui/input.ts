export interface DraftChange {
  draft: string
  submit?: string
}

/**
 * Some terminals deliver a pasted string and its final Enter in one input chunk.
 * Keep embedded newlines, but treat a trailing CR/LF run as the submit key.
 */
export function normalizeDraftChange(value: string): DraftChange {
  if (!/[\r\n]+$/.test(value)) return { draft: value }
  return { draft: '', submit: value.replace(/[\r\n]+$/, '') }
}
