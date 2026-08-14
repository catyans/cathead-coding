import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Box, Text, useApp, useInput, useStdout } from 'ink'
import {
  approvalResponse,
  questionsResponse,
  type SessionController,
} from '../controller/session-controller.js'
import type { ControllerState, TranscriptMessage } from '../controller/types.js'
import { Markdown, markdownBlockCount, markdownPreview } from './markdown.js'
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

function toolLabel(name: string): string {
  if (name.includes('bash')) return '终端'
  if (name.includes('read')) return '读取'
  if (name.includes('write') || name.includes('edit')) return '编辑'
  if (name.includes('subagent')) return '子 Agent'
  if (name.includes('todo')) return '任务清单'
  return name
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
  const [cursor, setCursorState] = useState(0)
  const [notice, setNotice] = useState('')
  const [questionIndex, setQuestionIndex] = useState(0)
  const [markdownBlock, setMarkdownBlock] = useState(0)
  const questionAnswers = useRef<string[]>([])
  const history = useRef<string[]>([])
  const historyIndex = useRef(-1)
  const draftRef = useRef('')
  const cursorRef = useRef(0)
  const submitRef = useRef<(raw: string, mode?: 'queue' | 'steer') => void>(() => undefined)
  const exitArmedAt = useRef(0)
  const initialSent = useRef(false)
  const terminalRows = stdout.rows ?? 30
  const terminalColumns = stdout.columns ?? 80
  const toolRows = Math.min(3, state.tools.length)
  const reasoningRows = state.reasoningText ? 1 : 0
  const interactionDetailRows =
    state.interaction?.kind === 'question' && state.interaction.questions[0]?.detail ? 6 : 0
  const accessoryRows =
    (state.goal ? 3 : 0) +
    (state.todos.length ? Math.min(6, state.todos.length + 2) : 0) +
    (state.jobs.length || state.subagents.length ? 1 : 0) +
    (state.queue.length ? 1 : 0) +
    (state.interaction
      ? 3 +
        interactionDetailRows +
        (state.interaction.kind === 'question'
          ? Math.min(4, state.interaction.questions[0]?.options?.length ?? 0)
          : 1)
      : 0)
  const streamingRows = state.streamingText ? 4 : 0
  const transcriptBudget =
    terminalRows - 13 - toolRows - reasoningRows - accessoryRows - streamingRows
  const visibleMessages = fitTranscript(state.messages, transcriptBudget, terminalColumns - 4)
  const visibleStreamingText = truncateToRows(state.streamingText, terminalColumns - 4, 3)
  const currentQuestion =
    state.interaction?.kind === 'question' ? state.interaction.questions[questionIndex] : undefined
  const latestAssistant = state.messages.findLast((message) => message.role === 'assistant')
  const markdownBlocks = latestAssistant ? markdownBlockCount(latestAssistant.text) : 0

  const setDraft = useCallback((value: string, nextCursor = value.length) => {
    draftRef.current = value
    cursorRef.current = Math.min(nextCursor, value.length)
    setDraftState(value)
    setCursorState(cursorRef.current)
  }, [])

  const insertDraft = useCallback(
    (value: string) => {
      const at = cursorRef.current
      const next = `${draftRef.current.slice(0, at)}${value}${draftRef.current.slice(at)}`
      setDraft(next, at + value.length)
    },
    [setDraft],
  )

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
        case 'sessions': {
          const sessions = await controller.listSessions(rest || undefined)
          setNotice(
            sessions.length
              ? sessions
                  .slice(0, 6)
                  .map(
                    (item) =>
                      `${typeof item.sessionId === 'string' ? item.sessionId.slice(0, 12) : 'session'} ${typeof item.cwd === 'string' ? item.cwd : ''}`,
                  )
                  .join(' · ')
              : '没有匹配的会话',
          )
          return true
        }
        case 'rename':
          setNotice(`会话已命名为 ${await controller.renameSession(rest)}`)
          return true
        case 'fork':
          setNotice(`已分叉：cathead --resume ${await controller.forkSession()}`)
          return true
        case 'models':
          await controller.refreshCatalog()
          setNotice(
            controller
              .getSnapshot()
              .models.slice(0, 8)
              .map((model) => `${model.provider}/${model.id}`)
              .join(' · ') || '没有可用模型',
          )
          return true
        case 'model': {
          const [route = '', effort] = parts
          const slash = route.indexOf('/')
          if (slash < 1) throw new Error('用法：/model <provider>/<model> [reasoning-effort]')
          await controller.selectModel(route.slice(0, slash), route.slice(slash + 1), effort)
          setNotice(`模型已切换为 ${route}${effort ? ` · ${effort}` : ''}`)
          return true
        }
        case 'context': {
          const context = controller.getSnapshot().context
          setNotice(
            context.contextWindow
              ? `上下文 ${context.projectedTokens ?? context.pressureTokens ?? 0}/${context.contextWindow} · 累计输出 ${context.outputTokens}`
              : `累计输入 ${context.uncachedInputTokens} · 输出 ${context.outputTokens}`,
          )
          return true
        }
        case 'diff':
          await controller.refreshWorkspace()
          setNotice(
            `Git ${controller.getSnapshot().git.branch || '—'} · ${controller.getSnapshot().git.summary}`,
          )
          return true
        case 'agents':
          await controller.refreshCatalog()
          setNotice(
            controller
              .getSnapshot()
              .subagents.map((agent) => `${agent.label ?? agent.id.slice(0, 8)}:${agent.activity}`)
              .join(' · ') || '没有子 Agent',
          )
          return true
        case 'help':
          setNotice(
            '/plan · /compact · /sessions · /rename · /fork · /models · /model · /context · /diff · /agents · /auto · /queue · /exit',
          )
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
        history.current = [...history.current.filter((item) => item !== prompt), prompt].slice(-100)
        historyIndex.current = -1
        const commandText = await controller.send(prompt, mode)
        if (commandText) setNotice(commandText)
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

  useEffect(() => {
    questionAnswers.current = []
    setQuestionIndex(0)
  }, [state.interaction?.rpcId])

  useEffect(() => {
    setMarkdownBlock(0)
  }, [latestAssistant?.id])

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
      const answers = [...questionAnswers.current]
      answers[questionIndex] = answer
      setDraft('')
      if (questionIndex < state.interaction.questions.length - 1) {
        questionAnswers.current = answers
        setQuestionIndex((index) => index + 1)
      } else {
        void controller.respondToInteraction(questionsResponse(state.interaction, answers))
      }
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
    if (key.pageDown && latestAssistant && !state.interaction) {
      setMarkdownBlock((block) => Math.min(Math.max(0, markdownBlocks - 1), block + 1))
      return
    }
    if (key.pageUp && latestAssistant && !state.interaction) {
      setMarkdownBlock((block) => Math.max(0, block - 1))
      return
    }
    if (key.return && !state.interaction) {
      if (key.shift || key.ctrl) {
        insertDraft('\n')
        return
      }
      void submit(draftRef.current, key.meta ? 'steer' : 'queue')
      return
    }
    if (key.leftArrow) {
      const next = Math.max(0, cursorRef.current - 1)
      cursorRef.current = next
      setCursorState(next)
      return
    }
    if (key.rightArrow) {
      const next = Math.min(draftRef.current.length, cursorRef.current + 1)
      cursorRef.current = next
      setCursorState(next)
      return
    }
    if (key.home) {
      const next = draftRef.current.lastIndexOf('\n', Math.max(0, cursorRef.current - 1)) + 1
      cursorRef.current = next
      setCursorState(next)
      return
    }
    if (key.end) {
      const found = draftRef.current.indexOf('\n', cursorRef.current)
      const next = found < 0 ? draftRef.current.length : found
      cursorRef.current = next
      setCursorState(next)
      return
    }
    if (key.backspace) {
      const at = cursorRef.current
      if (at > 0)
        setDraft(`${draftRef.current.slice(0, at - 1)}${draftRef.current.slice(at)}`, at - 1)
      return
    }
    if (key.delete) {
      const at = cursorRef.current
      setDraft(`${draftRef.current.slice(0, at)}${draftRef.current.slice(at + 1)}`, at)
      return
    }
    if ((key.upArrow || key.downArrow) && !draftRef.current.includes('\n')) {
      if (!history.current.length) return
      historyIndex.current = key.upArrow
        ? Math.min(history.current.length - 1, historyIndex.current + 1)
        : Math.max(-1, historyIndex.current - 1)
      const selected =
        historyIndex.current < 0
          ? ''
          : (history.current[history.current.length - 1 - historyIndex.current] ?? '')
      setDraft(selected)
      return
    }
    if (key.tab) {
      insertDraft('  ')
      return
    }
    if (input && !key.ctrl && !key.meta) {
      if (input.endsWith('\r') && !input.slice(0, -1).includes('\n')) {
        const at = cursorRef.current
        const value = input.slice(0, -1)
        const next = `${draftRef.current.slice(0, at)}${value}${draftRef.current.slice(at)}`
        setDraft('')
        queueMicrotask(() => submitRef.current(next))
        return
      }
      insertDraft(input)
    }
  })

  return (
    <Box flexDirection="column" paddingX={1} height={stdout.rows}>
      <Box borderStyle="round" borderColor={theme.accent} paddingX={1}>
        <Text color={theme.accent}>{CAT}</Text>
        <Box flexDirection="column" marginLeft={2} flexGrow={1}>
          <Text bold color={theme.accent}>
            Cathead Coding <Text color={theme.muted}>v0.3</Text>
          </Text>
          <Text color={theme.secondary}>{state.model}</Text>
          <Text color={theme.muted} wrap="truncate-end">
            {state.cwd}
          </Text>
        </Box>
        <Box flexDirection="column" alignItems="flex-end">
          <Text color={state.running ? theme.warning : theme.muted}>● {phaseLabel(state)}</Text>
          <Text color={theme.muted}>
            {state.plan?.active ? 'PLAN · ' : ''}
            {state.context.contextWindow
              ? `${Math.round(((state.context.projectedTokens ?? state.context.pressureTokens ?? 0) / state.context.contextWindow) * 100)}% ctx`
              : 'ctx —'}
            {' · '}
            {state.git.available ? `${state.git.branch} ${state.git.summary}` : 'no git'}
          </Text>
        </Box>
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
              {message.role === 'assistant' ? (
                <Markdown>
                  {markdownPreview(
                    message.text,
                    Math.max(24, terminalColumns - 6),
                    message.maxRows,
                    message.id === latestAssistant?.id ? markdownBlock : 0,
                  )}
                </Markdown>
              ) : (
                <Text {...(message.role === 'error' ? { color: theme.danger } : {})}>
                  {message.text}
                </Text>
              )}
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

        {state.reasoningText ? (
          <Text color={theme.muted} italic wrap="truncate-end">
            ◌ 正在思考 · {truncateToRows(state.reasoningText, terminalColumns - 8, 1)}
          </Text>
        ) : null}

        {state.tools.slice(-3).map((tool) => (
          <Box key={tool.callId} flexDirection="column" paddingLeft={1}>
            <Text color={tool.status === 'error' ? theme.danger : theme.secondary}>
              {tool.status === 'running' ? '◉' : tool.status === 'done' ? '✓' : '×'}{' '}
              {toolLabel(tool.name)}
              {tool.name !== toolLabel(tool.name) ? (
                <Text color={theme.muted}> · {tool.name}</Text>
              ) : null}
            </Text>
            {tool.summary ? (
              <Text color={theme.muted} wrap="truncate-end">
                └ {tool.summary.slice(0, Math.max(40, terminalColumns - 10))}
              </Text>
            ) : null}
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

      {state.todos.length ? (
        <Box borderStyle="single" borderColor={theme.secondary} paddingX={1} flexDirection="column">
          <Text bold color={theme.secondary}>
            任务 {state.todos.filter((todo) => todo.status === 'completed').length}/
            {state.todos.length}
          </Text>
          {state.todos.slice(0, 4).map((todo, index) => (
            <Text
              key={`${todo.content}-${index}`}
              color={
                todo.status === 'in_progress'
                  ? theme.warning
                  : todo.status === 'completed'
                    ? theme.success
                    : theme.muted
              }
            >
              {todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '●' : '○'}{' '}
              {todo.content}
            </Text>
          ))}
        </Box>
      ) : null}

      {state.jobs.length || state.subagents.length ? (
        <Box>
          <Text color={theme.secondary}>
            {state.jobs
              .map((job) => `${job.status === 'running' ? '◉' : '✓'} ${job.label}`)
              .join(' · ')}
            {state.jobs.length && state.subagents.length ? ' · ' : ''}
            {state.subagents
              .map((agent) => `🐾 ${agent.label ?? agent.id.slice(0, 8)}:${agent.activity}`)
              .join(' · ')}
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
            {currentQuestion?.header ? `${currentQuestion.header} · ` : ''}
            {currentQuestion?.question ?? 'Agent 有一个问题'}
          </Text>
          {currentQuestion?.detail ? (
            <Markdown>
              {truncateToRows(currentQuestion.detail, Math.max(24, terminalColumns - 8), 6)}
            </Markdown>
          ) : null}
          {currentQuestion?.options?.map((option, index) => (
            <Text key={option.label}>
              {index + 1}. {option.label} {option.description ? `— ${option.description}` : ''}
            </Text>
          ))}
          <Text color={theme.muted}>
            问题 {questionIndex + 1}/{state.interaction.questions.length}
            {currentQuestion?.multiSelect ? ' · 多选用逗号分隔' : ''}
          </Text>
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
        {draft ? (
          <Text>
            {draft.slice(0, cursor)}
            <Text inverse>{draft[cursor] ?? ' '}</Text>
            {draft.slice(cursor + (draft[cursor] ? 1 : 0))}
          </Text>
        ) : (
          <Text color={theme.muted}>
            {state.interaction?.kind === 'question' ? '输入选项或回答后回车' : '继续交代任务…'}
            <Text inverse> </Text>
          </Text>
        )}
      </Box>

      <Box justifyContent="space-between">
        <Box flexGrow={1} marginRight={1}>
          <Text color={notice ? theme.warning : theme.muted} wrap="truncate-end">
            {notice ||
              `Enter 发送 · Alt-Enter steer · ↑ 历史 · PgUp/PgDn 阅读${markdownBlocks > 1 ? ` ${markdownBlock + 1}/${markdownBlocks}` : ''} · Esc 取消`}
          </Text>
        </Box>
        <Text color={theme.muted}>会话 {state.sessionId.slice(0, 12)}</Text>
      </Box>
    </Box>
  )
}
