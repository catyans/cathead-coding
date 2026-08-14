import { describe, expect, it, vi } from 'vitest'
import {
  SessionController,
  approvalResponse,
  questionResponse,
  questionsResponse,
  type BridgeTransport,
} from '../src/controller/session-controller.js'
import {
  BRIDGE_PROTOCOL,
  type BridgeNotification,
  type BridgeMethod,
} from '../src/bridge/protocol.js'

function ok<T>(value: T) {
  return { rpcId: 'rpc', result: { ok: true as const, value } }
}

class FakeBridge implements BridgeTransport {
  readonly calls: Array<{ method: BridgeMethod; params: Record<string, unknown> }> = []
  private readonly listeners = new Set<(notification: BridgeNotification) => void>()
  private seq = 0

  constructor(private readonly overrides: Partial<Record<BridgeMethod, unknown>> = {}) {}

  subscribe(listener: (notification: BridgeNotification) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  request<T = unknown>(method: BridgeMethod, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params })
    const responses: Partial<Record<BridgeMethod, unknown>> = {
      initialize: { protocol: BRIDGE_PROTOCOL },
      'session.list': ok({ items: [] }),
      'session.create': ok({ sessionId: 'session-test' }),
      'session.history': ok({ events: [], hasMore: false, projections: { values: {} } }),
      'session.models': ok({ groups: [] }),
      'subagent.list': ok({ entries: [], parentAvailable: true }),
      'session.prompt': ok({ accepted: true }),
      'session.cancel': ok({ accepted: true }),
      'session.updateQueue': ok({ accepted: true }),
      'goal.create': ok({ ref: { id: 'goal-1', revision: 1 } }),
      'goal.edit': ok({ ref: { id: 'goal-1', revision: 2 } }),
      'goal.pause': ok({ ref: { id: 'goal-1', revision: 3 } }),
      'goal.resume': ok({ ref: { id: 'goal-1', revision: 4 } }),
      'interaction.respond': { accepted: true },
      shutdown: { accepted: true },
    }
    return Promise.resolve((this.overrides[method] ?? responses[method]) as T)
  }

  close(): Promise<void> {
    return Promise.resolve()
  }

  host(payload: Record<string, unknown>): void {
    this.emit('host', { rpcId: 'push', payload })
  }

  mux(payload: Record<string, unknown>, rpcId = 'push'): void {
    this.emit('mux', { rpcId, payload })
  }

  sessionEvent(type: string, data: Record<string, unknown>): void {
    this.mux({
      type: 'session/event',
      sessionId: 'session-test',
      event: { type, seq: this.seq++, time: Date.now(), data },
    })
  }

  private emit(event: 'mux' | 'host', payload: unknown): void {
    for (const listener of this.listeners) {
      listener({ protocol: BRIDGE_PROTOCOL, event, payload })
    }
  }
}

async function setup(overrides: Partial<Record<BridgeMethod, unknown>> = {}) {
  const bridge = new FakeBridge(overrides)
  const controller = await SessionController.create({
    client: bridge,
    cwd: process.cwd(),
    model: 'fake-model',
  })
  return { bridge, controller }
}

describe('SessionController', () => {
  it('stays alive across turns and folds streaming output without duplicates', async () => {
    const { bridge, controller } = await setup()
    await controller.send('记住 41')
    bridge.host({ type: 'host/session-status', sessionId: 'session-test', running: true })
    bridge.sessionEvent('turn/start', { turn: 1 })
    bridge.sessionEvent('user/message', {
      role: 'user',
      content: [{ type: 'text', text: '记住 41' }],
      source: { kind: 'user' },
    })
    bridge.sessionEvent('assistant/chunk', {
      turn: 1,
      step: 1,
      chunk: { type: 'text-delta', index: 0, text: '记住了' },
    })
    bridge.sessionEvent('assistant/message', {
      turn: 1,
      step: 1,
      message: { role: 'assistant', content: [{ type: 'text', text: '记住了' }] },
    })
    bridge.sessionEvent('turn/end', { turn: 1, reason: { kind: 'completed' } })
    bridge.host({ type: 'host/session-status', sessionId: 'session-test', running: false })

    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', completedTurns: 1 })
    expect(controller.getSnapshot().messages.map((message) => message.text)).toEqual([
      '记住 41',
      '记住了',
    ])
    expect(controller.getSnapshot().streamingText).toBe('')

    await controller.send('加一')
    expect(bridge.calls.filter((call) => call.method === 'session.prompt')).toHaveLength(2)
    await controller.close()
  })

  it('keeps authoritative queued and steering input while the agent runs', async () => {
    const { bridge, controller } = await setup()
    bridge.host({ type: 'host/session-status', sessionId: 'session-test', running: true })
    bridge.mux({
      type: 'session/queue',
      sessionId: 'session-test',
      items: [
        {
          id: 'q1',
          placement: 'queued',
          message: { role: 'user', content: [{ type: 'text', text: '下一件事' }] },
        },
        {
          id: 'q2',
          placement: 'steering',
          message: { role: 'user', content: [{ type: 'text', text: '先看测试' }] },
        },
      ],
    })
    expect(controller.getSnapshot().queue.map((item) => item.placement)).toEqual([
      'queued',
      'steering',
    ])
    await controller.updateQueue('q1', { kind: 'edit', text: '改后的任务' })
    expect(bridge.calls.at(-1)).toMatchObject({
      method: 'session.updateQueue',
      params: { itemId: 'q1', action: { kind: 'edit' } },
    })
    await controller.cancel()
    expect(bridge.calls.at(-1)?.method).toBe('session.cancel')
    await controller.close()
  })

  it('starts bounded auto goals and renews them in 16-round tranches', async () => {
    const { bridge, controller } = await setup()
    await controller.startAuto('完成整个任务')
    expect(controller.getSnapshot().goal).toMatchObject({ maxGoalRounds: 16, phase: 'active' })
    expect(controller.getSnapshot().autoDeadline).toBeGreaterThan(Date.now())

    bridge.mux({
      type: 'session/projection',
      sessionId: 'session-test',
      key: 'goal',
      seq: 3,
      value: {
        goal: {
          id: 'goal-1',
          revision: 2,
          objective: '完成整个任务',
          phase: 'paused',
          maxGoalRounds: 16,
        },
        roundsStarted: 16,
      },
    })
    await controller.continueAuto('补充验证')
    expect(bridge.calls.some((call) => call.method === 'goal.edit')).toBe(true)
    expect(bridge.calls.some((call) => call.method === 'goal.resume')).toBe(true)
    expect(bridge.calls.at(-1)).toMatchObject({
      method: 'session.prompt',
      params: { mode: 'steer' },
    })
    await controller.close()
  })

  it('surfaces answerable approvals and returns allow-once payloads', async () => {
    const { bridge, controller } = await setup()
    bridge.mux(
      {
        type: 'approval/requested',
        sessionId: 'session-test',
        approvalId: 'approval-1',
        toolName: 'bash',
        reason: 'needs wider access',
      },
      'interaction-1',
    )
    const interaction = controller.getSnapshot().interaction
    expect(interaction).toMatchObject({ kind: 'approval', rpcId: 'interaction-1' })
    if (!interaction || interaction.kind !== 'approval') throw new Error('approval missing')
    await controller.respondToInteraction(approvalResponse(interaction, true))
    expect(bridge.calls.at(-1)).toMatchObject({
      method: 'interaction.respond',
      params: { value: { outcome: 'allowed-once' } },
    })
    await controller.close()
  })

  it('maps numeric and custom question answers to the interaction protocol', async () => {
    const { bridge, controller } = await setup()
    bridge.mux(
      {
        type: 'question/requested',
        sessionId: 'session-test',
        questions: [
          {
            id: 'language',
            question: 'Which language?',
            options: [{ label: 'TypeScript' }, { label: 'Rust' }],
          },
        ],
      },
      'question-1',
    )
    const interaction = controller.getSnapshot().interaction
    if (!interaction || interaction.kind !== 'question') throw new Error('question missing')
    expect(questionResponse(interaction, '2').answers[0]).toEqual({
      id: 'language',
      selected: ['Rust'],
    })
    expect(questionResponse(interaction, 'Go').answers[0]).toEqual({
      id: 'language',
      selected: [],
      custom: 'Go',
    })
    await controller.close()
  })

  it('maps multi-question and multi-select answers without losing plan-review intent', async () => {
    const { bridge, controller } = await setup()
    bridge.mux(
      {
        type: 'question/requested',
        sessionId: 'session-test',
        questions: [
          {
            id: 'review',
            header: 'Review plan',
            question: 'Proceed?',
            detail: '# Plan\n- test it',
            intent: { kind: 'plan-review', approve: 'Approve' },
            options: [{ label: 'Approve' }, { label: 'Revise' }],
          },
          {
            id: 'checks',
            question: 'Which checks?',
            multiSelect: true,
            options: [{ label: 'Unit' }, { label: 'E2E' }, { label: 'Lint' }],
          },
        ],
      },
      'question-many',
    )
    const interaction = controller.getSnapshot().interaction
    if (!interaction || interaction.kind !== 'question') throw new Error('question missing')
    expect(interaction.questions[0]).toMatchObject({
      header: 'Review plan',
      detail: '# Plan\n- test it',
      intent: { kind: 'plan-review', approve: 'Approve' },
    })
    expect(questionsResponse(interaction, ['1', '1,3']).answers).toEqual([
      { id: 'review', selected: ['Approve'] },
      { id: 'checks', selected: ['Unit', 'Lint'] },
    ])
    await controller.close()
  })

  it('projects plan, todo, context, jobs, and subagent state into the client view', async () => {
    const { bridge, controller } = await setup({
      'subagent.list': ok({
        parentAvailable: true,
        entries: [
          {
            kind: 'agent',
            id: 'agent-1',
            mode: 'continuable',
            activity: 'running',
            label: 'tester',
            hasChildren: false,
          },
        ],
      }),
    })
    bridge.mux({
      type: 'session/projection',
      sessionId: 'session-test',
      key: 'plan',
      value: { active: true, pending: false },
    })
    bridge.mux({
      type: 'session/projection',
      sessionId: 'session-test',
      key: 'todos',
      value: [
        { content: 'render Markdown', status: 'completed' },
        { content: 'run tests', status: 'in_progress' },
      ],
    })
    bridge.mux({
      type: 'session/projection',
      sessionId: 'session-test',
      key: 'contextPressure',
      value: { pressureTokens: 1000, projectedTokens: 1200, contextWindow: 8000 },
    })
    bridge.mux({
      type: 'session/projection',
      sessionId: 'session-test',
      key: 'tokenUsage',
      value: {
        uncachedInputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 300,
        cacheWriteTokens: 20,
      },
    })
    bridge.mux({
      type: 'session/jobs',
      sessionId: 'session-test',
      jobs: [{ id: 'job-1', kind: 'bash', label: 'vitest', status: 'running', startedAt: 1 }],
    })
    await vi.waitFor(() => expect(controller.getSnapshot().subagents).toHaveLength(1))
    expect(controller.getSnapshot()).toMatchObject({
      plan: { active: true, pending: false },
      todos: [
        { content: 'render Markdown', status: 'completed' },
        { content: 'run tests', status: 'in_progress' },
      ],
      context: {
        pressureTokens: 1000,
        projectedTokens: 1200,
        contextWindow: 8000,
        outputTokens: 200,
      },
      jobs: [{ id: 'job-1', status: 'running' }],
      subagents: [{ id: 'agent-1', activity: 'running' }],
    })
    await controller.close()
  })

  it('folds tool calls and nested tool results into one completed activity', async () => {
    const { bridge, controller } = await setup()
    bridge.sessionEvent('tool/call', {
      callId: 'call-1',
      name: 'fs_read',
      arguments: JSON.stringify({ path: 'package.json' }),
    })
    bridge.sessionEvent('tool/result', {
      message: {
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call-1',
            content: [{ type: 'text', text: 'read 120 bytes' }],
          },
        ],
      },
    })
    expect(controller.getSnapshot().tools).toEqual([
      expect.objectContaining({
        callId: 'call-1',
        name: 'fs_read',
        status: 'done',
        summary: 'read 120 bytes',
      }),
    ])
    await controller.close()
  })

  it('clears partial reasoning and settles running tools when a turn is cancelled', async () => {
    const { bridge, controller } = await setup()
    bridge.sessionEvent('assistant/chunk', {
      turn: 1,
      step: 1,
      chunk: { type: 'reasoning-delta', index: 0, text: 'unfinished thought' },
    })
    bridge.sessionEvent('tool/call', {
      callId: 'call-running',
      name: 'bash',
      arguments: JSON.stringify({ command: 'sleep 10' }),
    })
    bridge.sessionEvent('turn/end', { turn: 1, reason: { kind: 'cancelled' } })
    expect(controller.getSnapshot()).toMatchObject({
      reasoningText: '',
      streamingText: '',
      completedTurns: 1,
      tools: [{ callId: 'call-running', status: 'error' }],
    })
    await controller.close()
  })

  it('resumes the first non-blank workspace session without creating a new one', async () => {
    const cwd = process.cwd()
    const bridge = new FakeBridge({
      'session.list': ok({
        items: [
          { sessionId: 'newer', cwd, updatedAt: 20 },
          { sessionId: 'blank', cwd, blank: true, updatedAt: 30 },
          { sessionId: 'older', cwd, updatedAt: 10 },
          { sessionId: 'other', cwd: '/tmp/elsewhere' },
        ],
      }),
      'session.history': ok({ events: [], hasMore: false, projections: { values: {} } }),
    })
    const controller = await SessionController.create({
      client: bridge,
      cwd,
      model: 'fake-model',
      continueLatest: true,
    })
    expect(controller.getSnapshot().sessionId).toBe('newer')
    expect(bridge.calls.some((call) => call.method === 'session.create')).toBe(false)
    expect(bridge.calls.find((call) => call.method === 'session.history')?.params).toMatchObject({
      sessionId: 'newer',
    })
    await controller.close()
  })

  it('pauses an auto goal when its 30-minute safety timer expires', async () => {
    vi.useFakeTimers()
    try {
      const { bridge, controller } = await setup()
      await controller.startAuto('bounded work')
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
      expect(bridge.calls.some((call) => call.method === 'goal.pause')).toBe(true)
      expect(controller.getSnapshot()).toMatchObject({
        autoDeadline: null,
        goal: { phase: 'paused' },
      })
      await controller.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not let an old duplicate event append twice', async () => {
    const { bridge, controller } = await setup()
    const frame = {
      type: 'session/event',
      sessionId: 'session-test',
      event: {
        type: 'assistant/message',
        seq: 9,
        time: Date.now(),
        data: { message: { role: 'assistant', content: [{ type: 'text', text: '一次' }] } },
      },
    }
    bridge.mux(frame)
    bridge.mux(frame)
    expect(controller.getSnapshot().messages).toHaveLength(1)
    await controller.close()
  })
})
