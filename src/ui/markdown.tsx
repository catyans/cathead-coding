import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import { marked, type Token, type Tokens } from 'marked'
import { theme } from './theme.js'

function wrappedRows(text: string, width: number): number {
  return text
    .split('\n')
    .reduce((rows, line) => rows + Math.max(1, Math.ceil(Array.from(line).length / width)), 0)
}

function clipPlain(text: string, width: number, rows: number): string {
  const limit = Math.max(1, width * rows - 1)
  const characters = Array.from(text)
  return characters.length > limit ? `${characters.slice(0, limit).join('')}…` : text
}

function inline(tokens: Token[] | undefined, keyPrefix: string): ReactNode[] {
  if (!tokens) return []
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`
    switch (token.type) {
      case 'strong':
        return (
          <Text key={key} bold>
            {inline((token as Tokens.Strong).tokens, key)}
          </Text>
        )
      case 'em':
        return (
          <Text key={key} italic>
            {inline((token as Tokens.Em).tokens, key)}
          </Text>
        )
      case 'codespan':
        return (
          <Text key={key} color={theme.warning} backgroundColor="#252A38">
            {(token as Tokens.Codespan).text}
          </Text>
        )
      case 'del':
        return (
          <Text key={key} strikethrough>
            {inline((token as Tokens.Del).tokens, key)}
          </Text>
        )
      case 'link': {
        const link = token as Tokens.Link
        return (
          <Text key={key} color={theme.secondary} underline>
            {inline(link.tokens, key)} ({link.href})
          </Text>
        )
      }
      case 'image': {
        const image = token as Tokens.Image
        return (
          <Text key={key} color={theme.secondary}>
            🖼 {image.text || 'image'} ({image.href})
          </Text>
        )
      }
      case 'br':
        return '\n'
      case 'escape':
      case 'text': {
        const text = token as Tokens.Text
        return <Text key={key}>{text.tokens ? inline(text.tokens, key) : text.text}</Text>
      }
      default:
        return <Text key={key}>{token.raw}</Text>
    }
  })
}

function plain(tokens: Token[] | undefined): string {
  if (!tokens) return ''
  return tokens
    .map((token) => {
      if ('tokens' in token && Array.isArray(token.tokens)) return plain(token.tokens)
      if ('text' in token && typeof token.text === 'string') return token.text
      return token.raw
    })
    .join('')
}

/** Keep previews parseable by clipping at Markdown block boundaries. */
export function markdownBlockCount(source: string): number {
  return marked.lexer(source, { gfm: true }).filter((token) => token.type !== 'space').length
}

export function markdownPreview(
  source: string,
  width: number,
  rows: number,
  startBlock = 0,
): string {
  const safeWidth = Math.max(12, width)
  let remaining = Math.max(1, rows) - (startBlock > 0 ? 1 : 0)
  let tailClipped = false
  let output = ''
  const allTokens = marked.lexer(source, { gfm: true }).filter((token) => token.type !== 'space')
  const tokens = allTokens.slice(startBlock)

  for (const token of tokens) {
    const needed = wrappedRows(token.raw, safeWidth)
    if (needed <= remaining) {
      output += token.raw
      remaining -= needed
      continue
    }
    tailClipped = true
    if (token.type === 'code' && remaining >= 3) {
      const code = token as Tokens.Code
      const lines = code.text.split('\n').slice(0, Math.max(1, remaining - 2))
      output += `\n\`\`\`${code.lang ?? ''}\n${lines.join('\n')}\n\`\`\`\n`
    } else if (token.type === 'table' && remaining >= 2) {
      const lines = token.raw.trimEnd().split('\n')
      output += `${lines.slice(0, Math.max(2, remaining)).join('\n')}\n`
    } else if (token.type === 'list') {
      const list = token as Tokens.List
      for (const item of list.items) {
        const itemRows = wrappedRows(item.raw, safeWidth)
        if (itemRows > remaining) break
        output += item.raw
        remaining -= itemRows
      }
    } else {
      const nested = 'tokens' in token && Array.isArray(token.tokens) ? token.tokens : undefined
      output += clipPlain(plain(nested) || token.raw.replace(/<[^>]+>/g, ''), safeWidth, remaining)
    }
    remaining = 0
    break
  }
  const prefix = startBlock > 0 ? '↑ 较早内容\n' : ''
  const suffix = tailClipped ? '\n…' : ''
  return `${prefix}${output.trimEnd()}${suffix}`
}

function blocks(tokens: Token[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`
    switch (token.type) {
      case 'heading': {
        const heading = token as Tokens.Heading
        return (
          <Box key={key} marginTop={index ? 1 : 0}>
            <Text bold color={heading.depth <= 2 ? theme.accent : theme.secondary}>
              {inline(heading.tokens, key)}
            </Text>
          </Box>
        )
      }
      case 'paragraph': {
        const paragraph = token as Tokens.Paragraph
        return <Text key={key}>{inline(paragraph.tokens, key)}</Text>
      }
      case 'code': {
        const code = token as Tokens.Code
        return (
          <Box
            key={key}
            flexDirection="column"
            borderStyle="single"
            borderColor={theme.muted}
            paddingX={1}
          >
            {code.lang ? <Text color={theme.muted}>{code.lang}</Text> : null}
            <Text color={theme.secondary}>{code.text}</Text>
          </Box>
        )
      }
      case 'blockquote': {
        const quote = token as Tokens.Blockquote
        return (
          <Box
            key={key}
            borderStyle="single"
            borderLeft
            borderRight={false}
            borderTop={false}
            borderBottom={false}
            paddingLeft={1}
          >
            <Box flexDirection="column">{blocks(quote.tokens, key)}</Box>
          </Box>
        )
      }
      case 'list': {
        const list = token as Tokens.List
        return (
          <Box key={key} flexDirection="column">
            {list.items.map((item, itemIndex) => (
              <Box key={`${key}-${itemIndex}`}>
                <Text
                  color={item.task ? (item.checked ? theme.success : theme.muted) : theme.accent}
                >
                  {item.task
                    ? item.checked
                      ? '☑'
                      : '☐'
                    : list.ordered
                      ? `${itemIndex + 1}.`
                      : '•'}{' '}
                </Text>
                <Box flexDirection="column" flexGrow={1}>
                  {blocks(item.tokens, `${key}-${itemIndex}`)}
                </Box>
              </Box>
            ))}
          </Box>
        )
      }
      case 'table': {
        const table = token as Tokens.Table
        const rows = [table.header, ...table.rows]
        return (
          <Box key={key} flexDirection="column" marginY={1}>
            {rows.map((row, rowIndex) => (
              <Text key={`${key}-${rowIndex}`} bold={rowIndex === 0}>
                <Text color={theme.muted}>│ </Text>
                {row.map((cell, cellIndex) => (
                  <Text key={`${key}-${rowIndex}-${cellIndex}`}>
                    {cellIndex ? <Text color={theme.muted}> │ </Text> : null}
                    {rowIndex === 0 ? (
                      <Text color={theme.secondary}>{plain(cell.tokens)}</Text>
                    ) : (
                      inline(cell.tokens, `${key}-${rowIndex}-${cellIndex}`)
                    )}
                  </Text>
                ))}
                <Text color={theme.muted}> │</Text>
              </Text>
            ))}
          </Box>
        )
      }
      case 'hr':
        return (
          <Text key={key} color={theme.muted}>
            ────────────────────────
          </Text>
        )
      case 'space':
        return null
      case 'html':
        return <Text key={key}>{token.raw.replace(/<[^>]+>/g, '')}</Text>
      default:
        return <Text key={key}>{token.raw.trimEnd()}</Text>
    }
  })
}

export function Markdown({ children }: { children: string }) {
  let tokens: Token[]
  try {
    tokens = marked.lexer(children, { gfm: true })
  } catch {
    return <Text>{children}</Text>
  }
  return <Box flexDirection="column">{blocks(tokens, 'md')}</Box>
}
