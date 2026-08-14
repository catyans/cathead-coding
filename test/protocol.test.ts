import { describe, expect, it } from 'vitest'
import { BRIDGE_PROTOCOL, bridgeFrameSchema, bridgeRequestSchema } from '../src/bridge/protocol.js'

describe('cathead.bridge/1 protocol', () => {
  it('accepts versioned requests and notifications', () => {
    expect(
      bridgeRequestSchema.parse({
        protocol: BRIDGE_PROTOCOL,
        id: 'r1',
        method: 'session.prompt',
        params: { sessionId: 's1', mode: 'queue' },
      }),
    ).toMatchObject({ id: 'r1', method: 'session.prompt' })
    expect(
      bridgeFrameSchema.parse({ protocol: BRIDGE_PROTOCOL, event: 'mux', payload: { type: 'x' } }),
    ).toMatchObject({ event: 'mux' })
  })

  it('rejects unversioned and unknown methods', () => {
    expect(() =>
      bridgeRequestSchema.parse({ id: 'r1', method: 'session.prompt', params: {} }),
    ).toThrow()
    expect(() =>
      bridgeRequestSchema.parse({
        protocol: BRIDGE_PROTOCOL,
        id: 'r1',
        method: 'session.destroy',
        params: {},
      }),
    ).toThrow()
  })
})
