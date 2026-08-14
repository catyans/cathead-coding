import { describe, expect, it } from 'vitest'
import { CAT, shortPath } from '../src/ui/theme.js'

describe('Cathead theme', () => {
  it('ships the recognizable cat mark', () => {
    expect(CAT).toContain('/\\_/\\')
    expect(CAT).toContain('o.o')
  })

  it('shortens paths below the home directory', () => {
    expect(shortPath('/Users/cat/project', '/Users/cat')).toBe('~/project')
    expect(shortPath('/tmp/project', '/Users/cat')).toBe('/tmp/project')
  })
})
