import { describe, expect, it } from 'vitest'
import { normalizeDraftChange } from '../src/ui/input.js'

describe('normalizeDraftChange', () => {
  it('submits text when paste and Enter arrive in one chunk', () => {
    expect(normalizeDraftChange('分析这个文件夹\r')).toEqual({
      draft: '',
      submit: '分析这个文件夹',
    })
  })

  it('preserves embedded newlines in a pasted prompt', () => {
    expect(normalizeDraftChange('第一行\n第二行')).toEqual({ draft: '第一行\n第二行' })
    expect(normalizeDraftChange('第一行\n第二行\r')).toEqual({
      draft: '',
      submit: '第一行\n第二行',
    })
  })
})
