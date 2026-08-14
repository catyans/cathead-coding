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

  it('truncates one oversized message instead of overflowing the terminal', () => {
    const fitted = fitTranscript([message('long', 'x'.repeat(400))], 5, 20)
    expect(fitted).toHaveLength(1)
    expect(fitted[0]?.text.endsWith('…')).toBe(true)
    expect(fitted[0]!.text.length).toBeLessThan(400)
  })

  it('clamps streaming text by wrapped rows', () => {
    expect(truncateToRows('a'.repeat(100), 20, 2)).toHaveLength(40)
  })
})
