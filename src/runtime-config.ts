import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function defaultConfigPath(): string {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    resolve(moduleDirectory, '..', 'config', 'cordis.yml'),
    resolve(moduleDirectory, '..', '..', 'config', 'cordis.yml'),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!
}

export function normalizedRuntimeEnvironment(
  source: NodeJS.ProcessEnv,
  options: { cwd: string; provider: string; model: string },
): NodeJS.ProcessEnv {
  const env = { ...source }
  if (!env.GEMINI_API_KEY && env.GOOGLE_GENERATIVE_AI_API_KEY) {
    env.GEMINI_API_KEY = env.GOOGLE_GENERATIVE_AI_API_KEY
  }
  const catheadHome = resolve(env.CATHEAD_HOME ?? join(homedir(), '.cathead'))
  env.DSH_CWD = resolve(options.cwd)
  env.DSH_HOME = env.DSH_HOME ?? catheadHome
  env.DSH_SESSION_ROOT = resolve(env.CATHEAD_SESSION_ROOT ?? join(catheadHome, 'sessions'))
  env.CATHEAD_STORAGE_ROOT = resolve(env.CATHEAD_STORAGE_ROOT ?? join(catheadHome, 'storage'))
  env.CATHEAD_QUERY_PATH = resolve(
    env.CATHEAD_QUERY_PATH ?? join(catheadHome, 'session-query.sqlite'),
  )
  env.CATHEAD_PROVIDER = options.provider
  env.CATHEAD_MODEL = options.model
  env.CATHEAD_DSH_CONFIG = resolve(env.CATHEAD_DSH_CONFIG ?? defaultConfigPath())
  return env
}
