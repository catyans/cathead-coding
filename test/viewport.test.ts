import { describe, expect, it } from 'vitest'
import type { TranscriptMessage } from '../src/controller/types.js'
import { fitTranscript, truncateToRows } from '../src/ui/viewport.js'

function message(id: string, text = id): TranscriptMessage {
  return { id, role: 'assistant', text, time: 0 }
}

describe('terminal viewport', () => {
  it('keeps the newest complete messages inside the row budget', () => {
    const fitted = fitTranscript(
      [message('one'), message('two'), message('three'), message('four')],
      9,
      60,
    )
    expect(fitted.map((item) => item.id)).toEqual(['two', 'three', 'four'])
  })

  it('budgets one oversized assistant message without corrupting its Markdown source', () => {
    const fitted = fitTranscript([message('long', 'x'.repeat(400))], 5, 20)
    expect(fitted).toHaveLength(1)
    expect(fitted[0]?.text).toHaveLength(400)
    expect(fitted[0]?.maxRows).toBe(3)
  })

  it('clamps streaming text by wrapped rows', () => {
    expect(truncateToRows('a'.repeat(100), 20, 2)).toHaveLength(40)
  })
})
