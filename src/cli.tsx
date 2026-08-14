import process from 'node:process'
import { resolve } from 'node:path'
import { render } from 'ink'
import { Command } from 'commander'
import { BridgeClient } from './bridge/client.js'
import {
  SessionController,
  approvalResponse,
  questionResponse,
} from './controller/session-controller.js'
import { doctor } from './doctor.js'
import { defaultConfigPath, normalizedRuntimeEnvironment } from './runtime-config.js'
import { App } from './ui/app.js'

const VERSION = '0.2.0'

interface CommonOptions {
  cwd: string
  provider: string
  model: string
  resume?: string
  session?: string
  continue?: boolean
  debug?: boolean
}

interface RunOptions extends CommonOptions {
  auto?: boolean
  output: 'text' | 'jsonl'
}

function common(command: Command): Command {
  return command
    .option('-C, --cwd <directory>', 'workspace directory', process.cwd())
    .option('--provider <provider>', 'DSH provider route', process.env.CATHEAD_PROVIDER ?? 'google')
    .option('--model <model>', 'model id', process.env.CATHEAD_MODEL ?? 'gemini-2.5-flash')
    .option('-c, --continue', 'resume the latest session for this workspace')
    .option('--resume <id>', 'resume an exact session id')
    .option('--session <id>', 'deprecated alias for --resume')
    .option('--debug', 'print runtime diagnostics to stderr')
}

function clientFrom(options: CommonOptions): BridgeClient {
  const cwd = resolve(options.cwd)
  return new BridgeClient({
    cwd,
    configPath: process.env.CATHEAD_DSH_CONFIG ?? defaultConfigPath(),
    env: normalizedRuntimeEnvironment(process.env, {
      cwd,
      provider: options.provider,
      model: options.model,
    }),
    ...(options.debug ? { onStderr: (text: string) => process.stderr.write(text) } : {}),
  })
}

async function controllerFrom(options: CommonOptions): Promise<SessionController> {
  if (options.debug) {
    process.stderr.write(
      `[cathead] cwd=${resolve(options.cwd)} resume=${options.resume ?? options.session ?? '-'} continue=${String(Boolean(options.continue))}\n`,
    )
  }
  return SessionController.create({
    client: clientFrom(options),
    cwd: resolve(options.cwd),
    model: options.model,
    ...(options.resume || options.session ? { resumeId: options.resume ?? options.session } : {}),
    ...(options.continue ? { continueLatest: true } : {}),
  })
}

function enterAlternateScreen(): () => void {
  if (process.env.CATHEAD_NO_ALT_SCREEN || !process.stdout.isTTY) return () => undefined
  process.stdout.write('\u001B[?1049h\u001B[?25l')
  let restored = false
  return () => {
    if (restored) return
    restored = true
    process.stdout.write('\u001B[?25h\u001B[?1049l')
  }
}

async function runOnce(prompt: string, options: RunOptions): Promise<void> {
  const controller = await controllerFrom(options)
  let streamedText = false
  const unsubscribeOutput = controller.onOutput((event) => {
    if (options.output === 'jsonl') {
      process.stdout.write(`${JSON.stringify({ version: 1, ...event })}\n`)
    } else if (event.type === 'text-delta') {
      streamedText = true
      process.stdout.write(event.text)
    } else if (event.type === 'tool' && process.stderr.isTTY) {
      process.stderr.write(
        `${event.status === 'running' ? '◉' : event.status === 'done' ? '✓' : '×'} ${event.name}\n`,
      )
    }
  })
  let interactionRequired = false
  const unsubscribeState = controller.subscribe(() => {
    const state = controller.getSnapshot()
    const interaction = state.interaction
    if (!interaction || interactionRequired) return
    interactionRequired = true
    if (interaction.kind === 'approval') {
      void controller
        .respondToInteraction(approvalResponse(interaction, false))
        .then(() => controller.cancel())
    } else {
      void controller
        .respondToInteraction(questionResponse(interaction, ''))
        .then(() => controller.cancel())
    }
  })
  const startingTurns = controller.getSnapshot().completedTurns
  try {
    if (options.auto) await controller.startAuto(prompt)
    else await controller.send(prompt)
    const state = await controller.waitForCompletion(startingTurns)
    if (options.output === 'text') {
      if (!streamedText) {
        const final = state.messages.findLast((message) => message.role === 'assistant')
        if (final) process.stdout.write(final.text)
      }
      process.stdout.write('\n')
    }
    if (interactionRequired || state.goal?.phase === 'paused' || state.goal?.phase === 'blocked') {
      process.exitCode = 2
    }
  } finally {
    unsubscribeOutput()
    unsubscribeState()
    await controller.close()
  }
}

const program = new Command()
  .name('cathead')
  .description('A delightful, persistent coding agent CLI powered by DeepSeek Harness.')
  .version(VERSION)

common(program)
  .argument('[prompt...]', 'start an interactive session with an optional first task')
  .action(async (promptParts: string[], options: CommonOptions) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      program.error('interactive mode requires a TTY; use `cathead run <task>` for pipes and logs')
    }
    const restoreScreen = enterAlternateScreen()
    let controller: SessionController | undefined
    try {
      controller = await controllerFrom(options)
      const instance = render(
        <App
          controller={controller}
          {...(promptParts.length ? { initialPrompt: promptParts.join(' ') } : {})}
        />,
        { exitOnCtrlC: false },
      )
      await instance.waitUntilExit()
    } finally {
      await controller?.close()
      restoreScreen()
    }
  })

program
  .command('run')
  .description('run a task with stable text or JSONL streaming and exit')
  .argument('<prompt...>', 'task for Cathead Coding')
  .option('--auto', 'continue through goal rounds (16 rounds or 30 minutes)')
  .option('--output <format>', 'text or jsonl', 'text')
  .action(
    async (
      promptParts: string[],
      localOptions: Pick<RunOptions, 'auto' | 'output'>,
      command: Command,
    ) => {
      const options = { ...command.optsWithGlobals(), ...localOptions } as RunOptions
      if (options.output !== 'text' && options.output !== 'jsonl') {
        program.error('--output must be text or jsonl')
      }
      await runOnce(promptParts.join(' '), options)
    },
  )

program
  .command('doctor')
  .description('check the local Cathead Coding environment')
  .action(async () => {
    const checks = await doctor()
    for (const check of checks) {
      process.stdout.write(`${check.ok ? '✓' : '✗'} ${check.name}: ${check.detail}\n`)
    }
    if (checks.some((check) => !check.ok)) process.exitCode = 1
  })

await program.parseAsync(process.argv)
