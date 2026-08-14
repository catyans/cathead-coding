import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { Markdown, markdownPreview } from '../src/ui/markdown.js'

describe('Markdown', () => {
  it('renders common coding-answer Markdown as readable terminal UI', () => {
    const view = render(
      <Markdown>{`# Result

Use **TypeScript** and \`pnpm test\`.

- [x] Build
- [ ] Publish

| File | State |
| --- | --- |
| src/app.ts | ready |

> Keep the session alive.

\`\`\`ts
const cat = true
\`\`\`
`}</Markdown>,
    )

    const frame = view.lastFrame()
    expect(frame).toContain('Result')
    expect(frame).toContain('TypeScript')
    expect(frame).toContain('☑ Build')
    expect(frame).toContain('☐ Publish')
    expect(frame).toContain('│ File │ State │')
    expect(frame).toContain('Keep the session alive.')
    expect(frame).toContain('const cat = true')
    view.unmount()
  })

  it('degrades images and links into useful terminal text', () => {
    const view = render(<Markdown>{`[docs](https://example.com) ![cat](cat.png)`}</Markdown>)
    expect(view.lastFrame()).toContain('docs (https://example.com)')
    expect(view.lastFrame()).toContain('🖼 cat (cat.png)')
    view.unmount()
  })

  it('clips fenced code at a valid block boundary', () => {
    const preview = markdownPreview(
      `## Code\n\n\`\`\`ts\nconst one = 1\nconst two = 2\nconst three = 3\n\`\`\`\n\nafter`,
      40,
      5,
    )
    expect(preview).toContain('```ts')
    expect(preview).toMatch(/```\n…$/)
    const view = render(<Markdown>{preview}</Markdown>)
    expect(view.lastFrame()).toContain('const one = 1')
    expect(view.lastFrame()).not.toContain('after')
    view.unmount()
  })

  it('pages between Markdown blocks so later tables remain reachable', () => {
    const source = `# First\n\n\`\`\`ts\nconst cat = true\n\`\`\`\n\n| Name | Value |\n| --- | --- |\n| cat | true |`
    expect(markdownPreview(source, 60, 8, 2)).toContain('↑ 较早内容')
    expect(markdownPreview(source, 60, 8, 2)).toContain('| Name | Value |')
    expect(markdownPreview(source, 60, 8, 2)).not.toContain('# First')
  })
})
