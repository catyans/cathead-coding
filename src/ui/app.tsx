import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Box, Text, useApp, useInput, useStdout } from 'ink'
import TextInput from 'ink-text-input'
import {
  approvalResponse,
  questionResponse,
  type SessionController,
} from '../controller/session-controller.js'
import type { ControllerState, TranscriptMessage } from '../controller/types.js'
import { normalizeDraftChange } from './input.js'
import { CAT, theme } from './theme.js'
import { fitTranscript, truncateToRows } from './viewport.js'

export interface AppProps {
  controller: SessionController
  initialPrompt?: string
}

function phaseLabel(state: ControllerState): string {
  if (state.interaction) return '等你做决定'
  if (state.phase === 'cancelling') return '正在停下当前动作'
  if (state.running) return state.goal?.phase === 'active' ? '自动任务进行中' : '正在工作'
  if (state.goal?.phase === 'paused') return '自动任务已暂停'
  if (state.goal?.phase === 'blocked') return '自动任务遇到阻塞'
  if (state.phase === 'failed') return '运行出错'
  return '尾巴待命中'
}

function roleLabel(message: TranscriptMessage): string {
  if (message.role === 'user') return '你'
  if (message.role === 'assistant') return '猫猫'
  if (message.role === 'error') return '出错了'
  return 'Cathead'
}

function roleColor(message: TranscriptMessage): string {
  if (message.role === 'user') return theme.secondary
  if (message.role === 'error') return theme.danger
  return theme.accent
}

export function App({ controller, initialPrompt }: AppProps) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  )
  const { exit } = useApp()
  const { stdout } = useStdout()
  const [draft, setDraftState] = useState('')
  const [notice, setNotice] = useState('')
  const draftRef = useRef('')
  const submitRef = useRef<(raw: string, mode?: 'queue' | 'steer') => void>(() => undefined)
  const exitArmedAt = useRef(0)
  const initialSent = useRef(false)
  const terminalRows = stdout.rows ?? 30
  const terminalColumns = stdout.columns ?? 80
  const toolRows = Math.min(3, state.tools.length)
  const accessoryRows =
    (state.goal ? 3 : 0) +
    (state.queue.length ? 1 : 0) +
    (state.interaction
      ? 3 +
        (state.interaction.kind === 'question'
          ? Math.min(4, state.interaction.questions[0]?.options?.length ?? 0)
          : 1)
      : 0)
  const streamingRows = state.streamingText ? 4 : 0
  const transcriptBudget = terminalRows - 13 - toolRows - accessoryRows - streamingRows
  const visibleMessages = fitTranscript(state.messages, transcriptBudget, terminalColumns - 4)
  const visibleStreamingText = truncateToRows(state.streamingText, terminalColumns - 4, 3)

  const setDraft = useCallback((value: string) => {
    const normalized = normalizeDraftChange(value)
    if (normalized.submit !== undefined) {
      draftRef.current = ''
      setDraftState('')
      queueMicrotask(() => submitRef.current(normalized.submit!))
      return
    }
    draftRef.current = normalized.draft
    setDraftState(normalized.draft)
  }, [])

  const close = useCallback(async () => {
    setNotice('正在收好会话…')
    await controller.close()
    exit()
  }, [controller, exit])

  const runCommand = useCallback(
    async (raw: string): Promise<boolean> => {
      const [command = '', ...parts] = raw.slice(1).trim().split(/\s+/)
      const rest = parts.join(' ')
      switch (command) {
        case 'auto':
          await controller.startAuto(rest)
          setNotice('已启动自动任务：最多 16 轮或 30 分钟')
          return true
        case 'continue':
          await controller.continueAuto(rest || undefined)
          setNotice('自动任务继续，新额度为 16 轮或 30 分钟')
          return true
        case 'pause':
          await controller.pauseAuto()
          setNotice('自动任务已暂停')
          return true
        case 'cancel':
          await controller.cancel()
          setNotice('已取消当前 turn，队列仍保留')
          return true
        case 'steer':
          await controller.send(rest, 'steer')
          setNotice('补充要求将在下一个工具边界注入')
          return true
        case 'queue': {
          const [action, indexText, ...textParts] = parts
          if (!action) {
            setNotice(
              state.queue.length
                ? state.queue.map((item, index) => `${index + 1}. ${item.text}`).join(' · ')
                : '队列是空的',
            )
            return true
          }
          const index = Number(indexText) - 1
          const item = state.queue[index]
          if (!item) throw new Error('找不到这个队列项')
          if (action === 'remove') await controller.updateQueue(item.id, { kind: 'remove' })
          else if (action === 'steer') await controller.updateQueue(item.id, { kind: 'steer' })
          else if (action === 'edit') {
            await controller.updateQueue(item.id, { kind: 'edit', text: textParts.join(' ') })
          } else throw new Error('用法：/queue [remove|edit|steer] <编号> [文本]')
          return true
        }
        case 'clear':
          controller.clearTranscript()
          setNotice('已清空当前屏幕；持久会话历史没有删除')
          return true
        case 'help':
          setNotice('/auto · /continue · /pause · /cancel · /steer · /queue · /clear · /exit')
          return true
        case 'exit':
        case 'quit':
          await close()
          return true
        default:
          return false
      }
    },
    [close, controller, state.queue],
  )

  const submit = useCallback(
    async (raw: string, mode: 'queue' | 'steer' = 'queue') => {
      const prompt = raw.trim()
      if (!prompt) return
      setDraft('')
      setNotice('')
      try {
        if (prompt.startsWith('/') && (await runCommand(prompt))) return
        await controller.send(prompt, mode)
        if (state.running && mode === 'queue') setNotice('已排到下一 turn')
        if (mode === 'steer') setNotice('已安排在下一个工具边界注入')
      } catch (error) {
        setNotice(error instanceof Error ? error.message : String(error))
      }
    },
    [controller, runCommand, setDraft, state.running],
  )
  submitRef.current = (raw, mode = 'queue') => {
    void submit(raw, mode)
  }

  useEffect(() => {
    if (!initialSent.current && initialPrompt) {
      initialSent.current = true
      void submit(initialPrompt)
    }
  }, [initialPrompt, submit])

  useInput((input, key) => {
    if (state.interaction?.kind === 'approval') {
      if (input.toLowerCase() === 'y') {
        void controller.respondToInteraction(approvalResponse(state.interaction, true))
      } else if (input.toLowerCase() === 'n' || key.escape) {
        void controller.respondToInteraction(approvalResponse(state.interaction, false))
      }
      return
    }
    if (state.interaction?.kind === 'question' && key.return) {
      const answer = draftRef.current.trim()
      setDraft('')
      void controller.respondToInteraction(questionResponse(state.interaction, answer))
      return
    }
    if (key.escape && state.running) {
      void controller.cancel()
      return
    }
    if (key.ctrl && input === 'c') {
      if (state.running) {
        void controller.cancel()
      } else if (draftRef.current) {
        setDraft('')
      } else if (Date.now() - exitArmedAt.current < 1500) {
        void close()
      } else {
        exitArmedAt.current = Date.now()
        setNotice('再按一次 Ctrl-C 退出，或继续输入')
      }
      return
    }
    if (key.ctrl && input === 'd' && !draftRef.current) {
      void close()
      return
    }
    if (key.return && !state.interaction) {
      void submit(draftRef.current, key.meta ? 'steer' : 'queue')
    }
  })

  return (
    <Box flexDirection="column" paddingX={1} height={stdout.rows}>
      <Box borderStyle="round" borderColor={theme.accent} paddingX={1}>
        <Text color={theme.accent}>{CAT}</Text>
        <Box flexDirection="column" marginLeft={2} flexGrow={1}>
          <Text bold color={theme.accent}>
            Cathead Coding <Text color={theme.muted}>v0.2</Text>
          </Text>
          <Text color={theme.secondary}>{state.model}</Text>
          <Text color={theme.muted} wrap="truncate-end">
            {state.cwd}
          </Text>
        </Box>
        <Text color={state.running ? theme.warning : theme.muted}>● {phaseLabel(state)}</Text>
      </Box>

      <Box flexDirection="column" flexGrow={1} paddingY={1}>
        {visibleMessages.length === 0 ? (
          <Box justifyContent="center" marginTop={2}>
            <Text color={theme.muted}>把任务交给猫猫吧。它会留在这里，直到你主动离开。</Text>
          </Box>
        ) : (
          visibleMessages.map((message) => (
            <Box key={message.id} flexDirection="column" marginBottom={1}>
              <Text bold color={roleColor(message)}>
                {roleLabel(message)}
              </Text>
              <Text {...(message.role === 'error' ? { color: theme.danger } : {})}>
                {message.text}
              </Text>
            </Box>
          ))
        )}

        {visibleStreamingText ? (
          <Box flexDirection="column" marginBottom={1}>
            <Text bold color={theme.accent}>
              猫猫 <Text color={theme.warning}>●</Text>
            </Text>
            <Text>{visibleStreamingText}</Text>
          </Box>
        ) : null}

        {state.tools.slice(-3).map((tool) => (
          <Box key={tool.callId}>
            <Text color={tool.status === 'error' ? theme.danger : theme.secondary}>
              {tool.status === 'running' ? '◉' : tool.status === 'done' ? '✓' : '×'} {tool.name}
            </Text>
            {tool.summary ? <Text color={theme.muted}> · {tool.summary.slice(0, 100)}</Text> : null}
          </Box>
        ))}
      </Box>

      {state.goal ? (
        <Box borderStyle="single" borderColor={theme.secondary} paddingX={1}>
          <Text color={theme.secondary}>
            目标 {state.goal.phase} · {state.goal.roundsStarted}/{state.goal.maxGoalRounds}
          </Text>
          <Text color={theme.muted} wrap="truncate-end">
            {' '}
            {state.goal.objective}
          </Text>
        </Box>
      ) : null}

      {state.queue.length ? (
        <Box>
          <Text color={theme.warning}>队列 {state.queue.length}：</Text>
          <Text color={theme.muted} wrap="truncate-end">
            {state.queue.map((item, index) => `${index + 1}. ${item.text}`).join(' · ')}
          </Text>
        </Box>
      ) : null}

      {state.interaction?.kind === 'approval' ? (
        <Box borderStyle="round" borderColor={theme.warning} paddingX={1} flexDirection="column">
          <Text bold color={theme.warning}>
            需要工作区外权限：{state.interaction.toolName}
          </Text>
          <Text>{state.interaction.reason ?? 'Agent 请求一次性升权。'}</Text>
          <Text color={theme.muted}>Y 允许一次 · N 拒绝</Text>
        </Box>
      ) : state.interaction?.kind === 'question' ? (
        <Box borderStyle="round" borderColor={theme.warning} paddingX={1} flexDirection="column">
          <Text bold color={theme.warning}>
            {state.interaction.questions[0]?.question ?? 'Agent 有一个问题'}
          </Text>
          {state.interaction.questions[0]?.options?.map((option, index) => (
            <Text key={option.label}>
              {index + 1}. {option.label} {option.description ? `— ${option.description}` : ''}
            </Text>
          ))}
        </Box>
      ) : null}

      <Box
        borderStyle="round"
        borderColor={state.interaction ? theme.warning : theme.accent}
        paddingX={1}
      >
        <Text bold color={theme.accent}>
          ❯{' '}
        </Text>
        <TextInput
          value={draft}
          onChange={setDraft}
          placeholder={
            state.interaction?.kind === 'question' ? '输入选项或回答后回车' : '继续交代任务…'
          }
          focus={state.interaction?.kind !== 'approval'}
          highlightPastedText
        />
      </Box>

      <Box justifyContent="space-between">
        <Text color={notice ? theme.warning : theme.muted}>
          {notice || 'Enter 排队 · Alt-Enter steer · Esc 取消'}
        </Text>
        <Text color={theme.muted}>会话 {state.sessionId.slice(0, 12)}</Text>
      </Box>
    </Box>
  )
}
