import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { defaultConfigPath, normalizedRuntimeEnvironment } from '../src/runtime-config.js'

describe('normalizedRuntimeEnvironment', () => {
  it('supports the Google Generative AI alias without replacing an explicit key', () => {
    expect(
      normalizedRuntimeEnvironment(
        { GOOGLE_GENERATIVE_AI_API_KEY: 'alias' },
        { cwd: process.cwd(), provider: 'google', model: 'gemini' },
      ).GEMINI_API_KEY,
    ).toBe('alias')
    expect(
      normalizedRuntimeEnvironment(
        {
          GEMINI_API_KEY: 'direct',
          GOOGLE_GENERATIVE_AI_API_KEY: 'alias',
        },
        { cwd: process.cwd(), provider: 'google', model: 'gemini' },
      ).GEMINI_API_KEY,
    ).toBe('direct')
  })

  it('locates the bundled Cordis configuration in source execution', () => {
    expect(existsSync(defaultConfigPath())).toBe(true)
    expect(defaultConfigPath()).toMatch(/config\/cordis\.yml$/)
  })
})
