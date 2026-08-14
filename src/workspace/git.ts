import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface GitSnapshot {
  available: boolean
  branch: string
  changedFiles: number
  additions: number
  deletions: number
  summary: string
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, {
    cwd,
    timeout: 5000,
    maxBuffer: 512 * 1024,
    encoding: 'utf8',
  })
  return result.stdout.trimEnd()
}

export async function inspectGit(cwd: string): Promise<GitSnapshot> {
  try {
    const [branch, status, unstaged, staged] = await Promise.all([
      git(cwd, ['branch', '--show-current']),
      git(cwd, ['status', '--porcelain=v1']),
      git(cwd, ['diff', '--numstat']),
      git(cwd, ['diff', '--cached', '--numstat']),
    ])
    const totals = [...unstaged.split('\n'), ...staged.split('\n')].reduce(
      (sum, line) => {
        const [added, deleted] = line.split('\t')
        return {
          additions: sum.additions + (Number.isFinite(Number(added)) ? Number(added) : 0),
          deletions: sum.deletions + (Number.isFinite(Number(deleted)) ? Number(deleted) : 0),
        }
      },
      { additions: 0, deletions: 0 },
    )
    const changedFiles = status ? status.split('\n').length : 0
    return {
      available: true,
      branch: branch || 'detached',
      changedFiles,
      ...totals,
      summary: changedFiles
        ? `${changedFiles} files · +${totals.additions} −${totals.deletions}`
        : 'clean',
    }
  } catch {
    return {
      available: false,
      branch: '',
      changedFiles: 0,
      additions: 0,
      deletions: 0,
      summary: 'not a git repository',
    }
  }
}
