import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BRIDGE_PROTOCOL,
  bridgeFrameSchema,
  type BridgeMethod,
  type BridgeNotification,
} from './protocol.js'

export interface BridgeClientOptions {
  cwd: string
  configPath: string
  runtimePath?: string
  env?: NodeJS.ProcessEnv
  onStderr?: (text: string) => void
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

export class BridgeClient {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<string, PendingRequest>()
  private readonly listeners = new Set<(notification: BridgeNotification) => void>()
  private closed = false
  private readonly exited: Promise<void>

  constructor(options: BridgeClientOptions) {
    const runtimePath = resolve(options.runtimePath ?? defaultRuntimePath())
    this.child = spawn(process.execPath, [runtimePath, resolve(options.configPath)], {
      cwd: resolve(options.cwd),
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.exited = new Promise((resolveExit) => this.child.once('exit', () => resolveExit()))

    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => this.acceptLine(line))
    this.child.stderr.on('data', (chunk: Buffer) => options.onStderr?.(chunk.toString()))
    this.child.once('error', (error) => this.failAll(error))
    this.child.once('exit', (code, signal) => {
      if (!this.closed) {
        this.failAll(new Error(`Cathead runtime exited (${signal ?? code ?? 'unknown'})`))
      }
    })
  }

  subscribe(listener: (notification: BridgeNotification) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  request<T = unknown>(method: BridgeMethod, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Cathead runtime is closed'))
    const id = randomUUID()
    return new Promise<T>((resolveRequest, reject) => {
      const timeoutMs = method === 'shutdown' ? 3000 : 60000
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Cathead runtime request timed out: ${method}`))
      }, timeoutMs)
      timer.unref()
      this.pending.set(id, {
        resolve: (value) => resolveRequest(value as T),
        reject,
        timer,
      })
      const frame = { protocol: BRIDGE_PROTOCOL, id, method, params }
      this.child.stdin.write(`${JSON.stringify(frame)}\n`, (error) => {
        if (error) {
          const pending = this.pending.get(id)
          if (pending) clearTimeout(pending.timer)
          this.pending.delete(id)
          reject(error)
        }
      })
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    try {
      await this.request('shutdown')
    } catch {
      // The child may already have exited; cleanup below remains idempotent.
    }
    this.closed = true
    this.child.stdin.end()
    await Promise.race([
      this.exited,
      new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 1500)),
    ])
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGTERM')
    this.failAll(new Error('Cathead runtime closed'))
  }

  private acceptLine(line: string): void {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      this.failAll(new Error(`Cathead runtime emitted invalid JSON: ${line.slice(0, 160)}`))
      return
    }
    const parsed = bridgeFrameSchema.safeParse(value)
    if (!parsed.success) {
      this.failAll(new Error(`Cathead runtime emitted an invalid frame: ${parsed.error.message}`))
      return
    }
    const frame = parsed.data
    if ('event' in frame && frame.event) {
      const notification: BridgeNotification = {
        protocol: frame.protocol,
        event: frame.event,
        payload: frame.payload,
      }
      for (const listener of this.listeners) listener(notification)
      return
    }
    if (!('id' in frame) || !frame.id) return
    const pending = this.pending.get(frame.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(frame.id)
    if (frame.error) {
      const error = new Error(frame.error.message)
      Object.assign(error, { code: frame.error.code, details: frame.error.details })
      pending.reject(error)
    } else {
      pending.resolve(frame.result)
    }
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}

export function defaultRuntimePath(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [join(here, 'runtime.js'), join(here, '..', '..', 'dist', 'runtime.js')]
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!
}
