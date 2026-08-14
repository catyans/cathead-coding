import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { defaultRuntimePath } from './bridge/client.js'
import { defaultConfigPath } from './runtime-config.js'

export interface DoctorCheck {
  name: string
  ok: boolean
  detail: string
}

export async function doctor(): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = []
  const major = Number(process.versions.node.split('.')[0])
  checks.push({ name: 'Node.js', ok: major >= 22, detail: process.version })
  const hasGemini = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY)
  checks.push({
    name: 'Gemini credential',
    ok: hasGemini,
    detail: hasGemini ? 'configured' : 'set GEMINI_API_KEY',
  })
  for (const [name, path] of [
    ['Cathead runtime', defaultRuntimePath()],
    ['DSH config', defaultConfigPath()],
  ] as const) {
    try {
      await access(path, constants.R_OK)
      checks.push({ name, ok: true, detail: path })
    } catch {
      checks.push({ name, ok: false, detail: `not readable: ${path}` })
    }
  }
  return checks
}
