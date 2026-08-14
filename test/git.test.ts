import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectGit } from '../src/workspace/git.js'

const exec = promisify(execFile)
const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('inspectGit', () => {
  it('reports branch and worktree line changes without invoking a shell', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cathead-git-'))
    directories.push(directory)
    await exec('git', ['init', '-b', 'main'], { cwd: directory })
    await exec('git', ['config', 'user.email', 'cathead@example.test'], { cwd: directory })
    await exec('git', ['config', 'user.name', 'Cathead Test'], { cwd: directory })
    await writeFile(join(directory, 'cat.txt'), 'one\n')
    await exec('git', ['add', 'cat.txt'], { cwd: directory })
    await exec('git', ['commit', '-m', 'initial'], { cwd: directory })
    await writeFile(join(directory, 'cat.txt'), 'one\ntwo\n')

    await expect(inspectGit(directory)).resolves.toMatchObject({
      available: true,
      branch: 'main',
      changedFiles: 1,
      additions: 1,
      deletions: 0,
      summary: '1 files · +1 −0',
    })
  })

  it('returns a stable unavailable snapshot outside a repository', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cathead-not-git-'))
    directories.push(directory)
    await expect(inspectGit(directory)).resolves.toMatchObject({
      available: false,
      summary: 'not a git repository',
    })
  })
})
