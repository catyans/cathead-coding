import process from 'node:process'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { boot } from '@deepseek-ai/dsh-app-boot'
import { RpcId } from '@deepseek-ai/dsh-host-apiproxy'
import type { ApiProxy } from '@deepseek-ai/dsh-host-apiproxy/api'
import type { ClientResponse, RpcRequest } from '@deepseek-ai/dsh-host-apiproxy/api/rpc'
import {
  BRIDGE_PROTOCOL,
  bridgeRequestSchema,
  serializeError,
  type BridgeNotification,
  type BridgeRequest,
  type BridgeResponse,
} from './protocol.js'

function write(frame: BridgeNotification | BridgeResponse): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

function rpc(payload: Record<string, unknown>): RpcRequest<Record<string, unknown>> {
  return { rpcId: RpcId(crypto.randomUUID()), payload }
}

async function invoke(api: ApiProxy, request: BridgeRequest): Promise<unknown> {
  const params = request.params
  switch (request.method) {
    case 'initialize':
      return {
        protocol: BRIDGE_PROTOCOL,
        capabilities: {
          streaming: true,
          queue: true,
          steer: true,
          cancel: true,
          goals: true,
          approvals: true,
          questions: true,
          resume: true,
        },
      }
    case 'session.list':
      return api.sessions.list(rpc(params) as Parameters<ApiProxy['sessions']['list']>[0])
    case 'session.create':
      return api.sessions.create(rpc(params) as Parameters<ApiProxy['sessions']['create']>[0])
    case 'session.history':
      return api.sessions.history(rpc(params) as Parameters<ApiProxy['sessions']['history']>[0])
    case 'session.prompt':
      return api.sessions.prompt(rpc(params) as Parameters<ApiProxy['sessions']['prompt']>[0])
    case 'session.cancel':
      return api.sessions.cancel(rpc(params) as Parameters<ApiProxy['sessions']['cancel']>[0])
    case 'session.updateQueue':
      return api.sessions.updateQueue(
        rpc(params) as Parameters<ApiProxy['sessions']['updateQueue']>[0],
      )
    case 'goal.create':
      return api.goals.create(rpc(params) as Parameters<ApiProxy['goals']['create']>[0])
    case 'goal.edit':
      return api.goals.edit(rpc(params) as Parameters<ApiProxy['goals']['edit']>[0])
    case 'goal.pause':
      return api.goals.pause(rpc(params) as Parameters<ApiProxy['goals']['pause']>[0])
    case 'goal.resume':
      return api.goals.resume(rpc(params) as Parameters<ApiProxy['goals']['resume']>[0])
    case 'interaction.respond': {
      const response: ClientResponse = {
        type: 'client-response',
        rpcId: RpcId(String(params.rpcId)),
        result: { ok: true, value: params.value },
      }
      return api.respond(response)
    }
    case 'shutdown':
      return { accepted: true }
  }
}

async function pump(
  event: 'mux' | 'host',
  iterable: AsyncIterable<unknown>,
  signal: AbortSignal,
): Promise<void> {
  try {
    for await (const payload of iterable) {
      write({ protocol: BRIDGE_PROTOCOL, event, payload })
    }
  } catch (error) {
    if (!signal.aborted) {
      write({ protocol: BRIDGE_PROTOCOL, event: 'fatal', payload: serializeError(error) })
    }
  }
}

async function main(): Promise<void> {
  const configPath = resolve(process.env.CATHEAD_DSH_CONFIG ?? process.argv[2] ?? '')
  if (!configPath) throw new Error('Cathead runtime requires a Cordis config path')

  const ctx = await boot('cathead-runtime', configPath)
  const api = ctx.apiProxy
  const streamAbort = new AbortController()
  const mux = api.events.mux(
    rpc({}) as Parameters<ApiProxy['events']['mux']>[0],
    streamAbort.signal,
  )
  const host = api.events.host(
    rpc({}) as Parameters<ApiProxy['events']['host']>[0],
    streamAbort.signal,
  )
  void pump('mux', mux, streamAbort.signal)
  void pump('host', host, streamAbort.signal)

  const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
  let shuttingDown = false
  for await (const line of input) {
    if (!line.trim()) continue
    const parsed = bridgeRequestSchema.safeParse(JSON.parse(line))
    if (!parsed.success) {
      write({
        protocol: BRIDGE_PROTOCOL,
        id: 'invalid',
        error: { code: 'invalid-request', message: parsed.error.message },
      })
      continue
    }
    const request = parsed.data as BridgeRequest
    try {
      const result = await invoke(api, request)
      write({ protocol: BRIDGE_PROTOCOL, id: request.id, result })
      if (request.method === 'shutdown') {
        shuttingDown = true
        break
      }
    } catch (error) {
      write({ protocol: BRIDGE_PROTOCOL, id: request.id, error: serializeError(error) })
    }
  }

  streamAbort.abort()
  await ctx.fiber.dispose()
  if (!shuttingDown) process.exitCode = 0
}

main().catch((error: unknown) => {
  write({ protocol: BRIDGE_PROTOCOL, event: 'fatal', payload: serializeError(error) })
  process.exitCode = 1
})
