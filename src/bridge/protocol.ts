import { z } from 'zod'

export const BRIDGE_PROTOCOL = 'cathead.bridge/1' as const

export type BridgeMethod =
  | 'initialize'
  | 'session.list'
  | 'session.search'
  | 'session.create'
  | 'session.history'
  | 'session.models'
  | 'session.selectModel'
  | 'session.rename'
  | 'session.fork'
  | 'session.prompt'
  | 'session.cancel'
  | 'session.updateQueue'
  | 'goal.create'
  | 'goal.edit'
  | 'goal.pause'
  | 'goal.resume'
  | 'subagent.list'
  | 'subagent.history'
  | 'subagent.prompt'
  | 'subagent.interrupt'
  | 'interaction.respond'
  | 'shutdown'

export interface BridgeRequest {
  protocol: typeof BRIDGE_PROTOCOL
  id: string
  method: BridgeMethod
  params: Record<string, unknown>
}

export interface BridgeResponse {
  protocol: typeof BRIDGE_PROTOCOL
  id: string
  result?: unknown
  error?: { code: string; message: string; details?: unknown }
}

export interface BridgeNotification {
  protocol: typeof BRIDGE_PROTOCOL
  event: 'mux' | 'host' | 'fatal'
  payload: unknown
}

export type BridgeFrame = BridgeResponse | BridgeNotification

export const bridgeRequestSchema = z.object({
  protocol: z.literal(BRIDGE_PROTOCOL),
  id: z.string().min(1),
  method: z.enum([
    'initialize',
    'session.list',
    'session.search',
    'session.create',
    'session.history',
    'session.models',
    'session.selectModel',
    'session.rename',
    'session.fork',
    'session.prompt',
    'session.cancel',
    'session.updateQueue',
    'goal.create',
    'goal.edit',
    'goal.pause',
    'goal.resume',
    'subagent.list',
    'subagent.history',
    'subagent.prompt',
    'subagent.interrupt',
    'interaction.respond',
    'shutdown',
  ]),
  params: z.record(z.string(), z.unknown()),
})

export const bridgeFrameSchema = z.object({
  protocol: z.literal(BRIDGE_PROTOCOL),
  id: z.string().optional(),
  event: z.enum(['mux', 'host', 'fatal']).optional(),
  result: z.unknown().optional(),
  error: z
    .object({ code: z.string(), message: z.string(), details: z.unknown().optional() })
    .optional(),
  payload: z.unknown().optional(),
})

export function serializeError(error: unknown): {
  code: string
  message: string
  details?: unknown
} {
  if (typeof error === 'object' && error !== null) {
    const value = error as Record<string, unknown>
    return {
      code: typeof value.code === 'string' ? value.code : 'internal',
      message:
        error instanceof Error
          ? error.message
          : typeof value.message === 'string'
            ? value.message
            : 'Unknown runtime error',
      ...(value.details === undefined ? {} : { details: value.details }),
    }
  }
  return { code: 'internal', message: String(error) }
}
