import type { GitSnapshot } from '../workspace/git.js'

export type ControllerPhase =
  | 'starting'
  | 'idle'
  | 'dispatching'
  | 'running'
  | 'waiting-interaction'
  | 'cancelling'
  | 'failed'
  | 'closed'

export interface TranscriptMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'error'
  text: string
  time: number
}

export interface ToolActivity {
  callId: string
  name: string
  summary: string
  status: 'running' | 'done' | 'error'
  startedAt: number
  finishedAt?: number
}

export interface QueuedPrompt {
  id: string
  text: string
  placement: 'queued' | 'steering'
  createdAt: number
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface ContextState {
  pressureTokens?: number
  projectedTokens?: number
  contextWindow?: number
  systemTokens: number
  toolsTokens: number
  messageTokens: number
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface BackgroundJob {
  id: string
  kind: string
  label: string
  status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
  detail?: string
  startedAt: number
  finishedAt?: number
}

export interface SubagentState {
  id: string
  mode: 'one-shot' | 'continuable' | 'diagnostic'
  activity: 'running' | 'inactive' | 'unavailable'
  label?: string
  hasChildren: boolean
}

export interface ModelOption {
  provider: string
  providerName: string
  id: string
  name: string
  reasoningEfforts: Array<{ id: string; name: string }>
}

export interface GoalState {
  id: string
  revision: number
  objective: string
  phase: 'active' | 'paused' | 'blocked' | 'complete'
  roundsStarted: number
  maxGoalRounds: number
  blockedReason?: { code: string; message: string }
}

export type InteractionRequest =
  | {
      kind: 'approval'
      rpcId: string
      sessionId: string
      approvalId: string
      toolName: string
      reason?: string
    }
  | {
      kind: 'question'
      rpcId: string
      sessionId: string
      questions: Array<{
        id: string
        question: string
        options?: Array<{ label: string; description?: string }>
        multiSelect?: boolean
        header?: string
        detail?: string
        intent?: { kind: 'plan-review'; approve: string }
      }>
    }

export interface ControllerState {
  phase: ControllerPhase
  sessionId: string
  cwd: string
  model: string
  running: boolean
  messages: TranscriptMessage[]
  streamingText: string
  reasoningText: string
  tools: ToolActivity[]
  queue: QueuedPrompt[]
  goal: GoalState | null
  interaction: InteractionRequest | null
  error: string | null
  completedTurns: number
  lastSeq: number
  autoDeadline: number | null
  todos: TodoItem[]
  plan: { active: boolean; pending: boolean } | null
  context: ContextState
  jobs: BackgroundJob[]
  subagents: SubagentState[]
  models: ModelOption[]
  git: GitSnapshot
}

export type ControllerOutputEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool'; name: string; status: ToolActivity['status']; summary: string }
  | { type: 'error'; message: string }
