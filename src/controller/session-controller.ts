import { resolve } from 'node:path'
import type { BridgeClient } from '../bridge/client.js'
import type { BridgeNotification } from '../bridge/protocol.js'
import type {
  ControllerOutputEvent,
  ControllerState,
  GoalState,
  InteractionRequest,
  QueuedPrompt,
  ToolActivity,
  TranscriptMessage,
} from './types.js'

export interface SessionControllerOptions {
  client: BridgeTransport
  cwd: string
  model: string
  resumeId?: string
  continueLatest?: boolean
}

export interface BridgeTransport {
  subscribe(listener: (notification: BridgeNotification) => void): () => void
  request<T = unknown>(
    method: Parameters<BridgeClient['request']>[0],
    params?: Record<string, unknown>,
  ): Promise<T>
  close(): Promise<void>
}

type StateListener = () => void

interface RpcEnvelope<T> {
  rpcId: string
  result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback
}

function textFromContent(content: unknown): string {
  return array(content)
    .map((block) => {
      const item = record(block)
      return item?.type === 'text' && typeof item.text === 'string' ? item.text : ''
    })
    .join('')
}

function unwrap<T>(envelope: unknown): T {
  const rpcEnvelope = envelope as RpcEnvelope<T>
  if (!rpcEnvelope?.result) throw new Error('DSH returned an invalid RPC response')
  if (!rpcEnvelope.result.ok) {
    const error = new Error(rpcEnvelope.result.error.message)
    Object.assign(error, { code: rpcEnvelope.result.error.code })
    throw error
  }
  return rpcEnvelope.result.value
}

function goalFromProjection(value: unknown): GoalState | null {
  const projection = record(value)
  if (!projection) return null
  const snapshot = record(projection.goal)
  if (!snapshot) return null
  const phase = snapshot.phase
  if (phase !== 'active' && phase !== 'paused' && phase !== 'blocked' && phase !== 'complete') {
    return null
  }
  const blocked = record(snapshot.blockedReason)
  return {
    id: stringValue(snapshot.id),
    revision: Number(snapshot.revision),
    objective: stringValue(snapshot.objective),
    phase,
    roundsStarted: Number(projection.roundsStarted ?? 0),
    maxGoalRounds: Number(snapshot.maxGoalRounds ?? 16),
    ...(blocked && typeof blocked.code === 'string' && typeof blocked.message === 'string'
      ? { blockedReason: { code: blocked.code, message: blocked.message } }
      : {}),
  }
}

function goalFromChange(value: unknown): GoalState | null | undefined {
  const change = record(value)
  if (!change || change.kind !== 'goal/change') return undefined
  if (change.operation === 'clear') return null
  return goalFromProjection({ goal: change.goal, roundsStarted: change.roundsStarted })
}

function queueFromFrame(value: unknown): QueuedPrompt[] {
  return array(value)
    .map((raw): QueuedPrompt | null => {
      const item = record(raw)
      const message = record(item?.message)
      const placement = item?.placement
      if (placement !== 'queued' && placement !== 'steering') return null
      return {
        id: String(item?.id),
        text: textFromContent(message?.content),
        placement,
        createdAt: Date.now(),
      }
    })
    .filter((item): item is QueuedPrompt => item !== null)
}

export class SessionController {
  private state: ControllerState
  private readonly listeners = new Set<StateListener>()
  private readonly outputListeners = new Set<(event: ControllerOutputEvent) => void>()
  private readonly seenSeqs = new Set<number>()
  private readonly client: BridgeTransport
  private unsubscribeBridge: (() => void) | undefined
  private autoTimer: NodeJS.Timeout | undefined
  private generation = 0

  private constructor(private readonly options: SessionControllerOptions) {
    this.client = options.client
    this.state = {
      phase: 'starting',
      sessionId: '',
      cwd: resolve(options.cwd),
      model: options.model,
      running: false,
      messages: [],
      streamingText: '',
      reasoningText: '',
      tools: [],
      queue: [],
      goal: null,
      interaction: null,
      error: null,
      completedTurns: 0,
      lastSeq: -1,
      autoDeadline: null,
    }
  }

  static async create(options: SessionControllerOptions): Promise<SessionController> {
    const controller = new SessionController(options)
    await controller.start()
    return controller
  }

  getSnapshot = (): ControllerState => this.state

  subscribe = (listener: StateListener): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onOutput(listener: (event: ControllerOutputEvent) => void): () => void {
    this.outputListeners.add(listener)
    return () => this.outputListeners.delete(listener)
  }

  async send(text: string, mode: 'queue' | 'steer' = 'queue'): Promise<void> {
    const prompt = text.trim()
    if (!prompt) return
    const generation = ++this.generation
    if (!this.state.running) this.patch({ phase: 'dispatching', error: null })
    try {
      unwrap(
        await this.client.request('session.prompt', {
          sessionId: this.state.sessionId,
          mode,
          content: [{ type: 'text', text: prompt }],
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      )
    } catch (error) {
      if (generation === this.generation) this.fail(error)
      throw error
    }
  }

  async cancel(): Promise<void> {
    if (!this.state.running) return
    ++this.generation
    this.patch({ phase: 'cancelling' })
    try {
      unwrap(await this.client.request('session.cancel', { sessionId: this.state.sessionId }))
    } catch (error) {
      this.fail(error)
      throw error
    }
  }

  async updateQueue(
    itemId: string,
    action: { kind: 'remove' } | { kind: 'steer' } | { kind: 'edit'; text: string },
  ): Promise<void> {
    const wireAction =
      action.kind === 'edit'
        ? { kind: 'edit', content: [{ type: 'text', text: action.text }] }
        : action
    unwrap(
      await this.client.request('session.updateQueue', {
        sessionId: this.state.sessionId,
        itemId,
        action: wireAction,
      }),
    )
  }

  async startAuto(objective: string): Promise<void> {
    const prompt = objective.trim()
    if (!prompt) throw new Error('/auto requires an objective')
    const value = unwrap<{ ref: { id: string; revision: number } }>(
      await this.client.request('goal.create', {
        sessionId: this.state.sessionId,
        objective: prompt,
        maxGoalRounds: 16,
      }),
    )
    this.patch({
      goal: {
        id: value.ref.id,
        revision: value.ref.revision,
        objective: prompt,
        phase: 'active',
        roundsStarted: 0,
        maxGoalRounds: 16,
      },
    })
    this.armAutoTimer()
  }

  async continueAuto(guidance?: string): Promise<void> {
    const goal = this.state.goal
    if (!goal) throw new Error('There is no goal to continue')
    const nextCap = goal.roundsStarted + 16
    let ref = { id: goal.id, revision: goal.revision }
    if (goal.maxGoalRounds < nextCap) {
      const edited = unwrap<{ ref: { id: string; revision: number } }>(
        await this.client.request('goal.edit', {
          sessionId: this.state.sessionId,
          ref,
          maxGoalRounds: nextCap,
        }),
      )
      ref = edited.ref
    }
    if (goal.phase !== 'active') {
      const resumed = unwrap<{ ref: { id: string; revision: number } }>(
        await this.client.request('goal.resume', { sessionId: this.state.sessionId, ref }),
      )
      ref = resumed.ref
    }
    this.patch({ goal: { ...goal, ...ref, phase: 'active', maxGoalRounds: nextCap } })
    this.armAutoTimer()
    if (guidance?.trim()) await this.send(guidance, 'steer')
  }

  async pauseAuto(): Promise<void> {
    const goal = this.state.goal
    if (!goal || goal.phase !== 'active') return
    this.clearAutoTimer()
    const paused = unwrap<{ ref: { id: string; revision: number } }>(
      await this.client.request('goal.pause', {
        sessionId: this.state.sessionId,
        ref: { id: goal.id, revision: goal.revision },
      }),
    )
    this.patch({ goal: { ...goal, ...paused.ref, phase: 'paused' }, autoDeadline: null })
    if (this.state.running) await this.cancel()
  }

  async respondToInteraction(value: unknown): Promise<void> {
    const interaction = this.state.interaction
    if (!interaction) return
    await this.client.request('interaction.respond', { rpcId: interaction.rpcId, value })
    this.patch({ interaction: null, phase: this.state.running ? 'running' : 'idle' })
  }

  async waitForCompletion(startingTurns = this.state.completedTurns): Promise<ControllerState> {
    return new Promise((resolveWait, reject) => {
      const check = (): void => {
        const state = this.state
        if (state.phase === 'failed') {
          cleanup()
          reject(new Error(state.error ?? 'Cathead failed'))
          return
        }
        const goalTerminal = !state.goal || state.goal.phase !== 'active'
        if (
          state.completedTurns > startingTurns &&
          !state.running &&
          state.queue.length === 0 &&
          !state.interaction &&
          goalTerminal
        ) {
          cleanup()
          resolveWait(state)
        }
      }
      const cleanup = this.subscribe(check)
      check()
    })
  }

  async close(): Promise<void> {
    this.clearAutoTimer()
    if (this.state.goal?.phase === 'active') {
      try {
        await this.pauseAuto()
      } catch {
        // Runtime shutdown still takes precedence over a stale goal revision.
      }
    }
    this.unsubscribeBridge?.()
    await this.client.close()
    this.patch({ phase: 'closed', running: false })
  }

  private async start(): Promise<void> {
    this.unsubscribeBridge = this.client.subscribe((notification) => this.accept(notification))
    await this.client.request('initialize')

    let sessionId = this.options.resumeId
    if (!sessionId && this.options.continueLatest) {
      const listed = unwrap<{ items: Array<Record<string, unknown>> }>(
        await this.client.request('session.list'),
      )
      const match = listed.items.find(
        (item) =>
          !item.blank &&
          item.parentSessionId === undefined &&
          typeof item.cwd === 'string' &&
          resolve(item.cwd) === this.state.cwd,
      )
      if (match) sessionId = String(match.sessionId)
    }
    if (!sessionId) {
      const created = unwrap<{ sessionId: string }>(
        await this.client.request('session.create', { cwd: this.state.cwd }),
      )
      sessionId = created.sessionId
    }
    this.state = { ...this.state, sessionId }

    const history = unwrap<{
      events: Array<{ event: unknown }>
      projections?: { values?: Record<string, unknown> }
    }>(await this.client.request('session.history', { sessionId, maxMessages: 200 }))
    for (const entry of history.events) this.acceptSessionEvent(entry.event, false)
    const projectedGoal = goalFromProjection(history.projections?.values?.goal)
    if (projectedGoal) this.state = { ...this.state, goal: projectedGoal }
    this.patch({ phase: 'idle' })
  }

  private accept(notification: BridgeNotification): void {
    if (notification.event === 'fatal') {
      const payload = record(notification.payload)
      this.fail(new Error(stringValue(payload?.message, 'Cathead runtime failed')))
      return
    }
    const envelope = record(notification.payload)
    const payload = record(envelope?.payload)
    if (!payload) return
    if (notification.event === 'host') this.acceptHostFrame(payload)
    else this.acceptMuxFrame(envelope!, payload)
  }

  private acceptHostFrame(frame: Record<string, unknown>): void {
    if (stringValue(frame.sessionId) !== this.state.sessionId) return
    if (frame.type === 'host/session-status') {
      const running = frame.running === true
      this.patch({
        running,
        phase: running
          ? 'running'
          : this.state.interaction
            ? 'waiting-interaction'
            : this.state.phase === 'failed'
              ? 'failed'
              : 'idle',
      })
    } else if (frame.type === 'host/agent-error') {
      this.fail(new Error(stringValue(frame.message, 'Agent failed')))
    }
  }

  private acceptMuxFrame(envelope: Record<string, unknown>, frame: Record<string, unknown>): void {
    if (stringValue(frame.sessionId) !== this.state.sessionId) return
    switch (frame.type) {
      case 'session/event':
        this.acceptSessionEvent(frame.event, true)
        break
      case 'session/queue':
        this.patch({ queue: queueFromFrame(frame.items) })
        break
      case 'session/projection':
        if (frame.key === 'goal') {
          const goal = goalFromProjection(frame.value)
          this.patch({ goal })
          if (!goal || goal.phase !== 'active') this.clearAutoTimer()
        }
        break
      case 'approval/requested':
        this.patch({
          phase: 'waiting-interaction',
          interaction: {
            kind: 'approval',
            rpcId: String(envelope.rpcId),
            sessionId: String(frame.sessionId),
            approvalId: String(frame.approvalId),
            toolName: String(frame.toolName),
            ...(typeof frame.reason === 'string' ? { reason: frame.reason } : {}),
          },
        })
        break
      case 'question/requested':
        this.patch({
          phase: 'waiting-interaction',
          interaction: {
            kind: 'question',
            rpcId: String(envelope.rpcId),
            sessionId: String(frame.sessionId),
            questions: array(frame.questions).map((question) => {
              const item = record(question) ?? {}
              return {
                id: String(item.id),
                question: String(item.question),
                ...(Array.isArray(item.options)
                  ? {
                      options: item.options.map((option) => {
                        const choice = record(option) ?? {}
                        return {
                          label: String(choice.label),
                          ...(typeof choice.description === 'string'
                            ? { description: choice.description }
                            : {}),
                        }
                      }),
                    }
                  : {}),
                ...(item.multiSelect === true ? { multiSelect: true } : {}),
              }
            }),
          },
        })
        break
      case 'approval/resolved':
      case 'question/resolved':
        this.patch({ interaction: null, phase: this.state.running ? 'running' : 'idle' })
        break
    }
  }

  private acceptSessionEvent(value: unknown, emitOutput: boolean): void {
    const event = record(value)
    if (!event) return
    const seq = Number(event.seq)
    if (Number.isSafeInteger(seq)) {
      if (this.seenSeqs.has(seq)) return
      this.seenSeqs.add(seq)
    }
    const data = record(event.data) ?? {}
    const type = String(event.type)
    const time = Number(event.time) || Date.now()
    let messages = this.state.messages
    let tools = this.state.tools
    let streamingText = this.state.streamingText
    let reasoningText = this.state.reasoningText
    let completedTurns = this.state.completedTurns
    let goal = this.state.goal

    if (type === 'user/message') {
      const source = record(data.source)
      if (source?.kind === 'user') {
        const text = textFromContent(data.content)
        if (text) messages = [...messages, this.message(event, 'user', text, time)]
      }
    } else if (type === 'assistant/chunk') {
      const chunk = record(data.chunk)
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        streamingText += chunk.text
        if (emitOutput) this.emitOutput({ type: 'text-delta', text: chunk.text })
      } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        reasoningText += chunk.text
      }
    } else if (type === 'assistant/message') {
      const message = record(data.message)
      const text = textFromContent(message?.content)
      if (text) messages = [...messages, this.message(event, 'assistant', text, time)]
      streamingText = ''
      reasoningText = ''
    } else if (type === 'tool/call') {
      const callId = String(data.callId)
      const name = stringValue(data.name, 'tool')
      tools = [
        ...tools.filter((tool) => tool.callId !== callId),
        {
          callId,
          name,
          summary: this.argumentSummary(data.arguments),
          status: 'running' as const,
          startedAt: time,
        },
      ].slice(-12)
      if (emitOutput) this.emitOutput({ type: 'tool', name, status: 'running', summary: '' })
    } else if (type === 'tool/result') {
      const message = record(data.message)
      const resultBlock = record(array(message?.content)[0])
      const callId = stringValue(resultBlock?.toolCallId ?? record(message?.source)?.callId)
      const status: ToolActivity['status'] =
        data.error || resultBlock?.isError === true ? 'error' : 'done'
      const summary = textFromContent(resultBlock?.content).slice(0, 240)
      tools = tools.map((tool) =>
        tool.callId === callId
          ? { ...tool, status, summary: summary || tool.summary, finishedAt: time }
          : tool,
      )
      const tool = tools.find((item) => item.callId === callId)
      if (emitOutput && tool) this.emitOutput({ type: 'tool', name: tool.name, status, summary })
    } else if (type === 'turn/end') {
      completedTurns += 1
    } else if (type === 'goal/change') {
      const nextGoal = goalFromChange(data)
      if (nextGoal !== undefined) goal = nextGoal
      if (!goal || goal.phase !== 'active') this.clearAutoTimer()
    }

    this.state = {
      ...this.state,
      messages,
      tools,
      streamingText,
      reasoningText,
      completedTurns,
      goal,
      lastSeq: Number.isSafeInteger(seq) ? Math.max(this.state.lastSeq, seq) : this.state.lastSeq,
    }
    this.notify()
  }

  private message(
    event: Record<string, unknown>,
    role: TranscriptMessage['role'],
    text: string,
    time: number,
  ): TranscriptMessage {
    return { id: `${stringValue(event.seq, 'event')}-${role}`, role, text, time }
  }

  clearTranscript(): void {
    this.patch({ messages: [], tools: [], streamingText: '', reasoningText: '' })
  }

  private argumentSummary(value: unknown): string {
    if (typeof value !== 'string') return ''
    try {
      const parsed = JSON.parse(value) as unknown
      return JSON.stringify(parsed).slice(0, 180)
    } catch {
      return value.slice(0, 180)
    }
  }

  private armAutoTimer(): void {
    this.clearAutoTimer()
    const autoDeadline = Date.now() + 30 * 60 * 1000
    this.patch({ autoDeadline })
    this.autoTimer = setTimeout(
      () => {
        void this.pauseAuto().catch((error: unknown) => this.fail(error))
      },
      30 * 60 * 1000,
    )
    this.autoTimer.unref()
  }

  private clearAutoTimer(): void {
    if (this.autoTimer) clearTimeout(this.autoTimer)
    this.autoTimer = undefined
    if (this.state.autoDeadline !== null) this.state = { ...this.state, autoDeadline: null }
  }

  private fail(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    this.patch({ phase: 'failed', running: false, error: message })
    this.emitOutput({ type: 'error', message })
  }

  private emitOutput(event: ControllerOutputEvent): void {
    for (const listener of this.outputListeners) listener(event)
  }

  private patch(patch: Partial<ControllerState>): void {
    this.state = { ...this.state, ...patch }
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}

export function approvalResponse(
  interaction: Extract<InteractionRequest, { kind: 'approval' }>,
  allow: boolean,
) {
  return {
    sessionId: interaction.sessionId,
    approvalId: interaction.approvalId,
    outcome: allow ? 'allowed-once' : 'rejected',
  }
}

export function questionResponse(
  interaction: Extract<InteractionRequest, { kind: 'question' }>,
  answer: string,
) {
  const first = interaction.questions[0]
  const numeric = Number(answer)
  const option =
    Number.isSafeInteger(numeric) && numeric > 0 ? first?.options?.[numeric - 1] : undefined
  const exact = first?.options?.find((candidate) => candidate.label === answer)
  const selected = option?.label ?? exact?.label
  return {
    sessionId: interaction.sessionId,
    answers: interaction.questions.map((question, index) => ({
      id: question.id,
      selected: index === 0 && selected ? [selected] : [],
      ...(index === 0 && answer && !selected ? { custom: answer } : {}),
    })),
  }
}
