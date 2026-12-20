// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'

import type { RunningToolCall, ToolResultNode } from '@xrkseek/client-runtime/client'
import { makeTranslate } from '@xrkseek/client-test-runtime'
import { zh as commonZh } from '@xrkseek/client-locale/src/locales/zh.ts'
import { resolveWorkspacePath } from '@xrkseek/client-runtime/client'
import { classifyTool, resultText, toolRowModel } from '../src/client/tool/models/tool-call-model.ts'
import { ToolRow } from '../src/client/tool/components/ToolRow.tsx'
import type { ToolRowProps } from '../src/client/tool/components/ToolRow.tsx'
import { GenericToolCard, type GenericToolCardProps } from '../src/client/tool/toolviews/GenericToolCard.tsx'
import { PresentRow } from '../src/client/tool/toolviews/present-row.tsx'
import { zh } from '@xrkseek/client-ui-conversation/src/client/locales.ts'

afterEach(() => {
  cleanup()
})

// Mirrors the real lookup chain (conversation namespace, then common).
const t: GenericToolCardProps['t'] = makeTranslate(zh, commonZh)

const running = (over?: Partial<RunningToolCall>): RunningToolCall => ({
  callId: 'c1', name: 'bash', argsRaw: '{"command":"ls -la","description":"List files"}',
  turn: 1, step: 1, time: 1_000, callView: null, subCalls: [], ...over,
})

const result = (over?: Partial<ToolResultNode>): ToolResultNode => ({
  kind: 'tool-result', seq: 10, time: 2_000, callId: 'c1',
  call: { name: 'bash', argsRaw: '{"command":"ls -la","description":"List files"}' },
  callTime: 1_000,
  content: [], isError: false, callView: null, resultView: null, subCalls: [], ...over,
})

describe('tool-call-model', () => {
  it('classifies known tools and falls back to others', () => {
    expect(classifyTool('bash')).toBe('bash')
    expect(classifyTool('pwsh')).toBe('bash')
    expect(classifyTool('read')).toBe('read')
    expect(classifyTool('read_file')).toBe('read')
    expect(classifyTool('read_image')).toBe('read')
    expect(classifyTool('web_fetch')).toBe('read')
    expect(classifyTool('web_search')).toBe('search')
    expect(classifyTool('grep')).toBe('search')
    expect(classifyTool('write')).toBe('write')
    expect(classifyTool('write_file')).toBe('write')
    expect(classifyTool('edit')).toBe('edit')
    expect(classifyTool('apply_edit')).toBe('edit')
    expect(classifyTool('apply_patch')).toBe('edit')
    expect(classifyTool('present')).toBe('write')
    expect(classifyTool('cordis_runtime_inspect')).toBe('read')
    // The v3 run-control verbs: `others` is the decided intent, not an
    // unclassified default (there is no program to show and no file to open).
    expect(classifyTool('cordis_run')).toBe('others')
    expect(classifyTool('cordis_stop')).toBe('others')
    expect(classifyTool('cordis_undefine')).toBe('others')
    expect(classifyTool('todo_write')).toBe('others')
    expect(classifyTool('cronjob')).toBe('others')
    expect(classifyTool('memory')).toBe('others')
    expect(classifyTool('canvas_upsert')).toBe('others')
  })

  it('names Face product tools instead of dumping wire names', () => {
    const titleOf = (name: string, args: string) =>
      toolRowModel(name, running({ name, argsRaw: args }))
    expect(titleOf('cronjob', '{"action":"list"}').title).toBe('Schedule')
    expect(titleOf('cronjob', '{"action":"list"}').summary).toBe('list')
    expect(titleOf('memory', '{"action":"add","content":"x"}').title).toBe('Memory')
    expect(titleOf('canvas_upsert', '{"title":"Board"}').title).toBe('Write canvas')
    expect(titleOf('subagent', '{"member_id":"mem_1"}').title).toBe('Subagent')
  })

  it('names each cordis verb instead of leaving it a bare tool call', () => {
    // Every define/run pair the model makes puts a row in the flow, so the
    // generic "Tool call · cordis_run · dyn-1" fallback is user-visible slop.
    const titleOf = (name: string) => toolRowModel(name, running({ name, argsRaw: '{"id":"dyn-1"}' }))
    expect(titleOf('cordis_run').title).toBe('Run Cordis Plugin')
    expect(titleOf('cordis_stop').title).toBe('Stop Cordis Plugin')
    expect(titleOf('cordis_undefine').title).toBe('Remove Cordis Plugin')
    // An owned title takes the tool name out of the summary slot, leaving the
    // package id as the only mutable text.
    expect(titleOf('cordis_run').summary).toBe('dyn-1')
  })

  it('leaves cordis_define to its own keyed toolview', () => {
    // ui-cordis registers a keyed `tool.call.toolview` entry for cordis_define,
    // and a keyed hit replaces the generic row (this model is only reached
    // through the dispatch fallback). A mapping here would be unreachable, and a
    // title here would be a second answer to what the card already renders.
    const model = toolRowModel('cordis_define', running({ name: 'cordis_define', argsRaw: '{"name":"clock"}' }))
    expect(model.variant).toBe('others')
    expect(model.title).toBe('Tool call')
  })

  it('has dropped the v2 mount verbs that no longer exist', () => {
    // Keeping them would be a mapping for a tool nothing can call.
    expect(classifyTool('cordis_mount')).toBe('others')
    expect(toolRowModel('cordis_mount', running({ name: 'cordis_mount', argsRaw: '{}' })).title).toBe('Tool call')
    expect(toolRowModel('cordis_unmount', running({ name: 'cordis_unmount', argsRaw: '{}' })).title).toBe('Tool call')
  })

  it('gives the pwsh shell row the bash family treatment with its own title', () => {
    const m = toolRowModel('pwsh', running())
    expect(m.variant).toBe('bash')
    expect(m.title).toBe('Pwsh')
  })

  it('surfaces apply_patch paths from the patch text, ignoring junk path args', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: hwgen/students/卢杰_rec.py',
      '@@',
      '-a',
      '+b',
      '*** End Patch',
    ].join('\n')
    const junkPath = toolRowModel('apply_patch', running({
      name: 'apply_patch',
      argsRaw: JSON.stringify({ path: 'x', patch }),
    }))
    expect(junkPath.title).toBe('Edit')
    expect(junkPath.summary).toBe('hwgen/students/卢杰_rec.py')
    expect(junkPath.filePath).toBe('hwgen/students/卢杰_rec.py')
    expect(junkPath.fileLinks).toEqual([
      { path: 'hwgen/students/卢杰_rec.py', label: 'hwgen/students/卢杰_rec.py' },
    ])

    const many = toolRowModel('apply_patch', running({
      name: 'apply_patch',
      argsRaw: JSON.stringify({
        patch: [
          '*** Begin Patch',
          '*** Add File: a.ts',
          '+1',
          '*** Update File: b.ts',
          '@@',
          '-x',
          '+y',
          '*** End Patch',
        ].join('\n'),
      }),
    }))
    expect(many.summary).toBe('a.ts · b.ts')
    expect(many.fileLinks).toEqual([
      { path: 'a.ts', label: 'a.ts' },
      { path: 'b.ts', label: 'b.ts' },
    ])

    // Settled: fall back to result lines when args omit markers (truncated).
    const fromResult = toolRowModel('apply_patch', result({
      call: {
        name: 'apply_patch',
        argsRaw: JSON.stringify({ path: 'x', patch: '*** Begin Patch\n' }),
      },
      content: [{ type: 'text', text: 'applied 1 hunk(s)\nupdate hwgen/students/卢杰_rec.py' }],
    }))
    expect(fromResult.summary).toBe('hwgen/students/卢杰_rec.py')
    expect(fromResult.filePath).toBe('hwgen/students/卢杰_rec.py')
  })

  it('names present and surfaces deliverable paths while running', () => {
    expect(classifyTool('present')).toBe('write')
    const one = toolRowModel('present', running({
      name: 'present',
      argsRaw: '{"files":[{"path":"out/report.md","description":"summary"}]}',
    }))
    expect(one.title).toBe('Show')
    expect(one.state).toBe('running')
    expect(one.summary).toBe('out/report.md')
    expect(one.filePath).toBe('out/report.md')
    expect(one.fileLinks).toEqual([{ path: 'out/report.md', label: 'out/report.md' }])
    expect(one.body).toBeNull()

    const many = toolRowModel('present', running({
      name: 'present',
      argsRaw: '{"files":[{"path":"a.ts"},{"path":"b.ts"},{"path":"c.ts"}]}',
    }))
    expect(many.summary).toBe('a.ts · b.ts · c.ts')
    expect(many.filePath).toBe('a.ts')
    expect(many.fileLinks).toEqual([
      { path: 'a.ts', label: 'a.ts' },
      { path: 'b.ts', label: 'b.ts' },
      { path: 'c.ts', label: 'c.ts' },
    ])
    expect(many.body).toBe('a.ts\nb.ts\nc.ts')

    // Truncated args: fall back to Host presentCall locations on callView.
    const fromView = toolRowModel('present', running({
      name: 'present',
      argsRaw: '{"files":[',
      callView: {
        card: 'generic',
        title: 'Present delivered files',
        kind: 'edit',
        locations: [{ path: 'via-view.md' }],
      },
    }))
    expect(fromView.summary).toBe('via-view.md')
    expect(fromView.filePath).toBe('via-view.md')
  })

  it('derives state across running/ok/error/interrupted', () => {
    expect(toolRowModel('bash', running()).state).toBe('running')
    expect(toolRowModel('bash', result()).state).toBe('ok')
    expect(toolRowModel('bash', result({ isError: true })).state).toBe('error')
    expect(toolRowModel('bash', result({ isError: true, error: { name: 'E', code: 'interrupted' } })).state).toBe('stopped')
  })

  it('derives the bash summary from description over command', () => {
    const m = toolRowModel('bash', running())
    expect(m.title).toBe('Bash')
    expect(m.summary).toBe('List files')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' })).summary).toBe('pwd')
  })

  it('keeps summaries single-line and falls back for opaque args', () => {
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"a\\nb"}' })).summary).toBe('a')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/tmp/x.ts"}' })).summary).toBe('/tmp/x.ts')
    expect(toolRowModel('write', running({ name: 'write', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    // Other rows prefix the real tool name into the summary slot (figma
    // flows: static "Tool call" title, the name rides the mutable summary).
    expect(toolRowModel('x', running({ argsRaw: '{"n":1}' })).summary).toBe('x · {"n":1}')
    expect(toolRowModel('x', running({ argsRaw: 'not json' })).summary).toBe('x · not json')
    expect(toolRowModel('x', running({ argsRaw: '' })).summary).toBe('x')
    expect(toolRowModel('', running({ argsRaw: '' })).summary).toBe('')
  })

  it('exposes filePath for path/file_path args and skips URL-only reads', () => {
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"src/a.ts"}' })).filePath).toBe('src/a.ts')
    expect(toolRowModel('write', running({ name: 'write', argsRaw: '{"file_path":"src/a.ts"}' })).filePath).toBe('src/a.ts')
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"src/a.ts"}' })).filePath).toBe('src/a.ts')
    expect(toolRowModel('web_fetch', running({ name: 'web_fetch', argsRaw: '{"url":"https://example.com"}' })).filePath)
      .toBeUndefined()
    expect(toolRowModel('bash', running()).filePath).toBeUndefined()
  })

  it('keeps attachment ids as open targets and abbreviates the summary', () => {
    const id = 'sha256:614b7f3194c587139769f70801d2cb8578192c1a3dc704c244f82013c379ac16'
    const byId = toolRowModel('read_image', running({
      name: 'read_image',
      argsRaw: JSON.stringify({ file_path: id }),
    }))
    expect(byId.filePath).toBe(id)
    expect(byId.summary).toBe('sha256:614b7f…ac16')
    const prefixed = toolRowModel('read_image', running({
      name: 'read_image',
      argsRaw: JSON.stringify({ file_path: `attachment:${id}` }),
    }))
    expect(prefixed.filePath).toBe(`attachment:${id}`)
    expect(prefixed.summary).toBe('sha256:614b7f…ac16')
    expect(toolRowModel('read_image', running({
      name: 'read_image',
      argsRaw: JSON.stringify({ file_path: 'shots/ui.png' }),
    })).filePath).toBe('shots/ui.png')
  })

  it('resolveWorkspacePath joins relative paths under cwd and passes absolute through', () => {
    expect(resolveWorkspacePath('/w', 'src/a.ts')).toBe('/w/src/a.ts')
    expect(resolveWorkspacePath('/w/', '/abs/a.ts')).toBe('/abs/a.ts')
    expect(resolveWorkspacePath(undefined, 'src/a.ts')).toBe('src/a.ts')
    expect(resolveWorkspacePath('/w', 'C:\\x\\a.ts')).toBe('C:\\x\\a.ts')
  })

  it('displays workspace-rooted paths relative to the session cwd', () => {
    const cwd = '/Users/u/ws/'
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"/Users/u/ws/src/x.ts"}' }), cwd).summary).toBe('src/x.ts')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), cwd).summary).toBe('a.md')
    // Paths outside the workspace (and non-path summaries) stay verbatim.
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/etc/hosts"}' }), cwd).summary).toBe('/etc/hosts')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' }), cwd).summary).toBe('pwd')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), '').summary).toBe('/Users/u/ws/a.md')
  })

  it('body pretty-prints JSON args, keeps raw non-JSON, null when empty', () => {
    expect(toolRowModel('bash', running({ argsRaw: '{"a":1}' })).body).toBe('{\n  "a": 1\n}')
    expect(toolRowModel('bash', running({ argsRaw: 'raw' })).body).toBe('raw')
    expect(toolRowModel('bash', running({ argsRaw: '' })).body).toBeNull()
    expect(toolRowModel('bash', result({ call: null })).body).toBeNull()
  })

  it('a code row with an empty program falls back to the args JSON envelope', () => {
    expect(toolRowModel('run_code', running({ name: 'run_code', argsRaw: '{"code":""}' })).body)
      .toBe('{\n  "code": ""\n}')
  })

  it('resultText flattens text blocks verbatim, other shapes as JSON, empty error content to name: code', () => {
    expect(resultText(result({ content: [{ type: 'text', text: 'a\nb' }] }))).toBe('a\nb')
    expect(resultText(result({ content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x' } as never] })))
      .toBe(`a\n${JSON.stringify({ type: 'image', data: 'x' }, null, 2)}`)
    expect(resultText(result({ content: [], isError: true, error: { name: 'ToolError', code: 'denied' } })))
      .toBe('ToolError: denied')
    expect(resultText(result({ content: [] }))).toBe('')
  })

  it('derives output from the settled result and null while running or blank', () => {
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'out' }] })).output).toBe('out')
    expect(toolRowModel('bash', running()).output).toBeNull()
    expect(toolRowModel('bash', result({ content: [] })).output).toBeNull()
  })

  it('derives errorSummary as the first output line on error rows only', () => {
    const failed = result({ content: [{ type: 'text', text: 'boom\ndetail' }], isError: true })
    expect(toolRowModel('bash', failed).errorSummary).toBe('boom')
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'boom' }] })).errorSummary).toBeNull()
    expect(toolRowModel('bash', result({ content: [], isError: true })).errorSummary).toBeNull()
    expect(toolRowModel('bash', running()).errorSummary).toBeNull()
  })

  it('surfaces structured Auto-review denials for the tool row', () => {
    const denied = result({
      content: [],
      isError: true,
      error: {
        name: 'AutoReviewDeniedError',
        code: 'AUTO_REVIEW_DENIED',
        reason: 'destructive-pattern',
      },
    })
    expect(toolRowModel('bash', denied).autoReviewDenial).toEqual({ reason: 'destructive-pattern' })
    expect(toolRowModel('bash', result({ content: [], isError: true, error: { name: 'ToolError', code: 'denied' } }))
      .autoReviewDenial).toBeNull()
  })

  it('GenericToolCard renders AUTO_REVIEW_DENIED identity (forced denial card)', () => {
    const denied = result({
      content: [],
      isError: true,
      error: {
        name: 'AutoReviewDeniedError',
        code: 'AUTO_REVIEW_DENIED',
        reason: 'destructive-pattern',
      },
      call: { name: 'bash', argsRaw: '{"command":"rm -rf /"}' },
    })
    const view = render(<GenericToolCard {...{
      callId: denied.callId,
      toolName: 'bash',
      block: denied,
      openFile: vi.fn(),
      t,
    }} />)
    // Collapsed: denial replaces the ordinary error summary.
    expect(view.getByText('自动审查已拒绝')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="bash"]')).not.toBeNull()
    expect(view.container.querySelector('[data-state="error"]')).not.toBeNull()
    // Expanded OUT line is the localized "not executed" reason.
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText(/工具未执行。原因：destructive-pattern/)).toBeTruthy()
  })

  it('gives Cordis lifecycle tools action titles over their generic variants', () => {
    expect(toolRowModel('cordis_runtime_inspect', running({
      name: 'cordis_runtime_inspect',
      argsRaw: '{"what":"api","name":"tools"}',
    }))).toMatchObject({
      variant: 'read',
      title: 'Inspect',
      summary: 'api',
    })
    expect(toolRowModel('cordis_run', running({
      name: 'cordis_run',
      argsRaw: '{"id":"dyn-2"}',
    }))).toMatchObject({
      variant: 'others',
      title: 'Run Cordis Plugin',
      summary: 'dyn-2',
    })
    expect(toolRowModel('cordis_undefine', result({
      call: { name: 'cordis_undefine', argsRaw: '{"id":"dyn-2"}' },
    }))).toMatchObject({
      variant: 'others',
      title: 'Remove Cordis Plugin',
      summary: 'dyn-2',
    })
  })
})

describe('ToolRow', () => {
  const rowProps = {
    t,
    variant: 'bash' as const, icon: <i data-testid="tool-icon" />, title: 'Bash',
    summary: 'List files', body: '{\n  "a": 1\n}', state: 'ok' as const,
  }

  it('renders leading icon, title and summary while collapsed', () => {
    const view = render(<ToolRow {...rowProps} />)
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    // ToolRow paints the title prop as-is; localization is the card/row call site.
    expect(view.getByText('Bash')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('stamps Voice×Lane chrome on settled and running tool rows', () => {
    const settled = render(<ToolRow {...rowProps} toolName="bash" />)
    const settledRoot = settled.container.querySelector('[data-voice="seat"][data-lane="act"]')
    expect(settledRoot).not.toBeNull()
    expect(settledRoot?.getAttribute('data-tool')).toBe('bash')
    cleanup()
    const running = render(<ToolRow {...rowProps} toolName="bash" state="running" />)
    expect(running.container.querySelector('[data-voice="seat"][data-lane="act"][data-state="running"]')).not.toBeNull()
  })

  it('row click expands: type icon stays leading, trail chevron, summary inline, body in card', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.container.querySelector('[class*="trailChevron"]')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.getByText(/"a": 1/)).toBeTruthy()
    expect(view.container.querySelector('[class*="ioCard"]')).not.toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
  })

  it('running keeps the icon (row sweep carries the signal); error swaps in a StateDot', () => {
    const runningView = render(<ToolRow {...rowProps} state="running" />)
    expect(runningView.queryByTestId('tool-icon')).not.toBeNull()
    expect(runningView.container.querySelector('[data-state="running"]')).not.toBeNull()
    const errorView = render(<ToolRow {...rowProps} state="error" />)
    expect(errorView.container.querySelector('[data-testid="tool-icon"]')).toBeNull()
    // Leading is the StateDot; expand cue is the trailing chevron (no hover swap).
    expect(errorView.container.querySelector('[class*="trailChevron"]')).not.toBeNull()
    expect(errorView.container.querySelector('[class*="chevronHover"]')).toBeNull()
  })

  it('non-expandable rows render a passive leading slot and no row button', () => {
    const view = render(<ToolRow {...rowProps} body={null} />)
    expect(view.queryByRole('button')).toBeNull()
    expect(view.container.querySelector('[aria-expanded]')).toBeNull()
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
  })

  it('the row toggles from Enter and Space, ignoring other keys', () => {
    const view = render(<ToolRow {...rowProps} />)
    const row = view.getByRole('button')
    fireEvent.keyDown(row, { key: 'Tab' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(row.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(row, { key: ' ' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
  })

  it('file rows expand from the row while the path link opens without toggling', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow {...rowProps} variant="read" title="Read" summary="src/a.ts" filePath="src/a.ts" onOpenFile={open} />,
    )
    const row = view.getByRole('button', { name: /Read/ })
    // Path click opens the file and leaves the row collapsed.
    fireEvent.click(view.getByText('src/a.ts'))
    expect(open).toHaveBeenCalledWith('src/a.ts')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    // Row click (outside the link) expands the args body.
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('renders every present deliverable as its own openable header link', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow
        {...rowProps}
        variant="write"
        title="Present"
        summary="a.ts · b.ts"
        body={'a.ts\nb.ts'}
        filePath="a.ts"
        fileLinks={[
          { path: 'a.ts', label: 'a.ts' },
          { path: 'b.ts', label: 'b.ts' },
        ]}
        onOpenFile={open}
        forceExpanded
      />,
    )
    fireEvent.click(view.getByText('a.ts'))
    expect(open).toHaveBeenCalledWith('a.ts')
    fireEvent.click(view.getByText('b.ts'))
    expect(open).toHaveBeenCalledWith('b.ts')
    expect(open).toHaveBeenCalledTimes(2)
    // Both links stay underlined controls — no collapsed "+1" remainder.
    expect(view.container.querySelectorAll('[class*="fileLinkItem"]')).toHaveLength(2)
  })

  it('a file path without onOpenFile renders a plain summary on an expandable row', () => {
    const view = render(
      <ToolRow {...rowProps} variant="write" title="Write" summary="作文.md" filePath="作文.md" />,
    )
    expect(view.container.querySelector('button')).toBeNull()
    const row = view.getByRole('button')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('non-file rows do not open anything when the summary is clicked', () => {
    const open = vi.fn()
    const view = render(<ToolRow {...rowProps} onOpenFile={open} />)
    fireEvent.click(view.getByText('List files'))
    expect(open).not.toHaveBeenCalled()
  })

  it('an error row shows the failure first line in the collapsed summary and the full text expanded', () => {
    const view = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" output={'boom\ndetail'} />,
    )
    expect(view.getByText('boom')).toBeTruthy()
    expect(view.queryByText('List files')).toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText(/detail/)).toBeTruthy()
    expect(view.container.querySelector('[data-error]')).not.toBeNull()
  })

  it('an error row without an error summary keeps the args summary', () => {
    const view = render(<ToolRow {...rowProps} state="error" errorSummary={null} />)
    expect(view.getByText('List files')).toBeTruthy()
  })

  it('renders summarySuffix outside the ellipsized summary span, and drops it on a failure line', () => {
    const view = render(<ToolRow {...rowProps} summarySuffix="+2" />)
    const summary = view.getByText('List files')
    const suffix = view.getByText('+2')
    // Separate spans: .summary truncates, the suffix must not travel inside it.
    expect(summary.contains(suffix)).toBe(false)
    view.unmount()
    // The failure line replaces the summary wholesale, so the suffix goes with it.
    const failed = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" summarySuffix="+2" />,
    )
    expect(failed.queryByText('+2')).toBeNull()
  })

  it('an error file row drops the open-file link (the summary is failure prose, not the path)', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow
        {...rowProps}
        variant="write" title="Write" state="error" errorSummary="cannot overwrite"
        filePath="src/a.ts" onOpenFile={open}
      />,
    )
    fireEvent.click(view.getByText('cannot overwrite'))
    expect(open).not.toHaveBeenCalled()
    // The failure line renders as plain text, not the underlined link button.
    expect(view.container.querySelector('[class*="fileLink"]')).toBeNull()
  })

  it('the expanded body carries an Inspect pill that fires the callback', () => {
    const inspect = vi.fn()
    const view = render(<ToolRow {...rowProps} inspect={inspect} />)
    // Collapsed: no pill.
    expect(view.queryByText('Inspect')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: /Bash/ }))
    const pill = view.getByText('Inspect')
    fireEvent.click(pill)
    expect(inspect).toHaveBeenCalledTimes(1)
    // The pill click must not collapse the row (body is a .row sibling).
    expect(view.getByRole('button', { name: /Bash/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('no inspect callback, no pill', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByText('Inspect')).toBeNull()
  })

  it('the expanded card gutter-labels each section it carries (IN / OUT)', () => {
    const both = render(<ToolRow {...rowProps} output="result text" />)
    fireEvent.click(both.getByRole('button'))
    expect(both.getByText('IN')).toBeTruthy()
    expect(both.getByText('OUT')).toBeTruthy()
    expect(both.getByText('result text')).toBeTruthy()
    // ConversationRoot only opts text islands back into selection — payloads
    // must carry data-selectable-text or phone long-press copy is dead.
    expect(both.container.querySelectorAll('[data-selectable-text]').length).toBeGreaterThanOrEqual(2)
    cleanup()
    const inputOnly = render(<ToolRow {...rowProps} />)
    fireEvent.click(inputOnly.getByRole('button'))
    expect(inputOnly.getByText('IN')).toBeTruthy()
    expect(inputOnly.queryByText('OUT')).toBeNull()
    cleanup()
    const outputOnly = render(<ToolRow {...rowProps} body={null} output="only out" />)
    fireEvent.click(outputOnly.getByRole('button'))
    expect(outputOnly.queryByText('IN')).toBeNull()
    expect(outputOnly.getByText('OUT')).toBeTruthy()
    expect(outputOnly.getByText('only out')).toBeTruthy()
  })
})

describe('ToolRow media cards', () => {
  const imageAttachment = {
    attachmentId: 'sha256:abc' as const,
    mediaType: 'image/png' as const,
    bytes: 42,
    width: 64,
    height: 32,
    name: 'gen.png',
  }

  it('shows image card chrome without loadImage (no IN/OUT fallback)', () => {
    const view = render(
      <ToolRow
        t={t}
        variant="others"
        toolName="image_generate"
        icon={<span />}
        title="Image generation"
        summary="a prompt"
        body={null}
        output={null}
        image={{
          label: '1 image',
          images: [{ attachment: imageAttachment }],
          text: 'provider=memory images=1',
        }}
        state="ok"
      />,
    )
    fireEvent.click(view.getByRole('button'))
    expect(view.container.querySelector('[data-tool-media="image"]')).not.toBeNull()
    expect(view.getByText('1 image')).toBeTruthy()
    expect(view.getByText('provider=memory images=1')).toBeTruthy()
    expect(view.getByRole('status').textContent).toContain('gen.png')
    expect(view.queryByText('OUT')).toBeNull()
    expect(view.queryByText('IN')).toBeNull()
  })

  it('asks the image gallery for the expanded card size', () => {
    const loadImage = vi.fn(async () => 'blob:expanded')
    const renderSlot = vi.fn(() => <span data-testid="gallery" />)
    const view = render(
      <ToolRow
        t={t}
        variant="others"
        toolName="image_generate"
        icon={<span />}
        title="Image generation"
        summary="a prompt"
        body={null}
        image={{
          label: '1 image',
          images: [{ attachment: imageAttachment }],
          text: '',
        }}
        loadImage={loadImage}
        renderSlot={renderSlot as unknown as ToolRowProps['renderSlot']}
        state="ok"
      />,
    )
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('gallery')).not.toBeNull()
    // The card asks for a real picture, not the message bubble's 240px preview.
    expect(renderSlot).toHaveBeenCalledWith(
      'tool.call.images',
      expect.objectContaining({ maxEdge: 280, align: 'start' }),
    )
  })

  it('renders collapsed thumb when loadImage resolves', async () => {
    const loadImage = vi.fn(async () => 'blob:thumb')
    const view = render(
      <ToolRow
        t={t}
        variant="others"
        toolName="image_generate"
        icon={<span />}
        title="Image generation"
        summary="a prompt"
        body={null}
        image={{
          label: '1 image',
          images: [{ attachment: imageAttachment }],
          text: '',
        }}
        loadImage={loadImage}
        state="ok"
      />,
    )
    expect(view.container.querySelector('[data-tool-thumb]')).not.toBeNull()
    await waitFor(() => {
      expect(view.container.querySelector('img[data-tool-thumb]')?.getAttribute('src')).toBe('blob:thumb')
    })
  })

  it('shows file card chrome for settled file material', () => {
    const view = render(
      <ToolRow
        t={t}
        variant="others"
        toolName="some_tool"
        icon={<span />}
        title="Tool call"
        summary="report"
        body={null}
        output={null}
        files={{
          label: '1 file',
          files: [{
            attachment: {
              attachmentId: 'sha256:doc' as never,
              name: 'report.md',
              bytes: 120,
              mediaType: 'text/markdown',
            },
          }],
          text: 'wrote report',
        }}
        state="ok"
      />,
    )
    fireEvent.click(view.getByRole('button'))
    expect(view.container.querySelector('[data-tool-media="file"]')).not.toBeNull()
    expect(view.getByText('1 file')).toBeTruthy()
    expect(view.getByText('report.md')).toBeTruthy()
    expect(view.queryByText('OUT')).toBeNull()
  })
})

describe('GenericToolCard', () => {
  const props = (toolName: string, block: RunningToolCall | ToolResultNode): GenericToolCardProps => ({
    callId: 'c1', toolName, block, openFile: vi.fn(), t,
  })

  it('renders the classified variant row from the frozen slice', () => {
    const view = render(<GenericToolCard {...props('bash', result())} />)
    expect(view.getByText('终端')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="bash"]')).not.toBeNull()
  })

  it('unknown tools land on the others variant titled Tool call', () => {
    const view = render(
      <GenericToolCard {...props('todo_write', running({ name: 'todo_write', argsRaw: '{"note":"x"}' }))} />,
    )
    expect(view.getByText('工具调用')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="others"]')).not.toBeNull()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
  })

  it('job_output uses an owned title and keeps job id in the summary only', () => {
    expect(classifyTool('job_output')).toBe('others')
    const view = render(
      <GenericToolCard {...props('job_output', running({
        name: 'job_output',
        argsRaw: '{"job_id":"bash-1"}',
      }))} />,
    )
    expect(view.getByText('任务输出')).toBeTruthy()
    expect(view.getByText('bash-1')).toBeTruthy()
    expect(view.queryByText(/job_output/)).toBeNull()
    expect(view.container.querySelector('[data-tool="job_output"]')).not.toBeNull()
  })

  it('browser_open uses an owned title and keeps the url as summary', () => {
    const view = render(
      <GenericToolCard {...props('browser_open', running({
        name: 'browser_open',
        argsRaw: '{"url":"https://example.com"}',
      }))} />,
    )
    expect(view.getByText('打开浏览器')).toBeTruthy()
    expect(view.getByText('https://example.com')).toBeTruthy()
    expect(view.queryByText(/browser_open/)).toBeNull()
  })

  it('renders edit with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('edit', running({
        name: 'edit',
        argsRaw: '{"file_path":"src/x.ts","old_string":"before","new_string":"after"}',
      }))} />,
    )
    expect(view.getByText('编辑')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="edit"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('renders write with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('write', running({
        name: 'write',
        argsRaw: '{"file_path":"src/x.ts","content":"hello"}',
      }))} />,
    )
    expect(view.getByText('写入')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="write"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('passes the owner inspect callback through to the expanded row pill', () => {
    const inspect = vi.fn()
    const view = render(<GenericToolCard {...props('bash', result())} inspect={inspect} />)
    fireEvent.click(view.getByRole('button', { name: /终端/ }))
    fireEvent.click(view.getByText('Inspect'))
    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it('file-path summary click reaches openFile; bash summary does not', () => {
    const file = props('read', running({ name: 'read', argsRaw: '{"path":"src/x.ts"}' }))
    const fileView = render(<GenericToolCard {...file} />)
    fireEvent.click(fileView.getByText('src/x.ts'))
    expect(file.openFile).toHaveBeenCalledWith('src/x.ts')

    const bash = props('bash', result())
    const bashView = render(<GenericToolCard {...bash} />)
    fireEvent.click(bashView.getByText('List files'))
    expect(bash.openFile).not.toHaveBeenCalled()
  })
})

describe('PresentRow', () => {
  const presentProps = (block: RunningToolCall | ToolResultNode, inspect?: () => void) => ({
    callId: 'p',
    toolName: 'present',
    block,
    openFile: vi.fn(),
    inspect,
    t,
  })

  it('shows Showing while running and Shown when settled', () => {
    const view = render(<PresentRow {...presentProps(running({
      name: 'present',
      argsRaw: '{"files":[{"path":"report.txt"}]}',
    }))} />)
    expect(view.getByText('展示')).toBeTruthy()
    expect(view.getByText('report.txt')).toBeTruthy()
    expect(view.getByText(zh['present.delivering'])).toBeTruthy()

    view.rerender(<PresentRow {...presentProps(result({
      call: { name: 'present', argsRaw: '{"files":[{"path":"report.txt"}]}' },
      content: [{ type: 'text', text: 'presented report.txt' }],
    }))} />)
    expect(view.getByText(zh['present.delivered'])).toBeTruthy()
    expect(view.queryByText(zh['present.delivering'])).toBeNull()
  })

  it('renders an inline image gallery for present image deliverables', () => {
    const loadImage = vi.fn(async () => 'blob:test')
    const renderSlot = vi.fn((_name: string, props: { images: unknown[] }) => (
      <div data-testid="present-gallery">{props.images.length}</div>
    ))
    const view = render(
      <PresentRow
        {...presentProps(result({
          call: {
            name: 'present',
            argsRaw: JSON.stringify({ files: [{ path: 'out/deck.png' }] }),
          },
          content: [
            { type: 'text', text: 'presented out/deck.png' },
            {
              type: 'image',
              attachment: {
                attachmentId: 'sha256:deck' as never,
                mediaType: 'image/png',
                bytes: 120,
                width: 80,
                height: 45,
                name: 'deck.png',
              },
            },
          ],
          meta: { path: 'out/deck.png' },
        }))}
        loadImage={loadImage}
        renderSlot={renderSlot as never}
      />,
    )
    expect(view.getByTestId('present-gallery').textContent).toBe('1')
    expect(view.getByText('out/deck.png')).toBeTruthy()
    expect(view.queryByText(/presented out\/deck\.png/)).toBeNull()
    const body = view.container.querySelector('[data-present-deliverable]')
    expect(body).toBeTruthy()
    expect(body!.querySelector('[data-tool-media="image"]')).toBeTruthy()
  })

  it('lists every multi-file path without collapsing to a single truncated line', () => {
    const paths = [
      '.tmp/multi-delivery/01-README.md',
      '.tmp/multi-delivery/05-chart.svg',
      '.tmp/multi-delivery/07-script.py',
    ]
    const view = render(<PresentRow {...presentProps(running({
      name: 'present',
      argsRaw: JSON.stringify({ files: paths.map((path) => ({ path })) }),
    }))} />)
    for (const path of paths) {
      expect(view.getByText(path)).toBeTruthy()
    }
    expect(view.container.querySelector('[data-force-expanded]')).toBeTruthy()
  })

  it('keeps every path above the gallery when multi-file includes an image', () => {
    const loadImage = vi.fn(async () => 'blob:test')
    const renderSlot = vi.fn((_name: string, props: { images: unknown[] }) => (
      <div data-testid="present-gallery">{props.images.length}</div>
    ))
    const paths = [
      '.tmp/multi/01-README.md',
      '.tmp/multi/05-chart.png',
      '.tmp/multi/07-script.py',
    ]
    const view = render(
      <PresentRow
        {...presentProps(result({
          call: {
            name: 'present',
            argsRaw: JSON.stringify({ files: paths.map((path) => ({ path })) }),
          },
          content: [
            { type: 'text', text: paths.map((p) => `presented ${p}`).join('\n') },
            {
              type: 'image',
              attachment: {
                attachmentId: 'sha256:chart' as never,
                mediaType: 'image/png',
                bytes: 80,
                width: 40,
                height: 30,
                name: '05-chart.png',
              },
            },
          ],
          meta: { path: paths[0], paths },
        }))}
        loadImage={loadImage}
        renderSlot={renderSlot as never}
      />,
    )
    const root = view.container.querySelector('[data-present-deliverable]')!
    expect(root).toBeTruthy()
    for (const path of paths) {
      expect(view.getByText(path)).toBeTruthy()
    }
    const pathButtons = root.querySelectorAll('button')
    expect(pathButtons.length).toBe(paths.length)
    const gallery = root.querySelector('[data-testid="present-gallery"]')
      ?? view.getByTestId('present-gallery')
    expect(gallery.textContent).toBe('1')
    // Paths precede the gallery in DOM order (not covered / folded away).
    const pathNode = view.getByText(paths[0]!)
    expect(
      Boolean(pathNode.compareDocumentPosition(gallery) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)
  })

  it('keeps shared failure/stopped labels instead of claiming delivery', () => {
    const failed = render(<PresentRow {...presentProps(result({
      call: { name: 'present', argsRaw: '{"files":[{"path":"a.txt"}]}' },
      content: [{ type: 'text', text: 'boom' }],
      isError: true,
    }))} />)
    expect(failed.getByText(zh['row.failed'])).toBeTruthy()
    expect(failed.queryByText(zh['present.delivered'])).toBeNull()

    const stopped = render(<PresentRow {...presentProps(result({
      call: { name: 'present', argsRaw: '{"files":[{"path":"a.txt"}]}' },
      isError: true,
      error: { name: 'Interrupted', code: 'interrupted' },
    }))} />)
    expect(stopped.getByText(zh['row.stopped'])).toBeTruthy()
  })
})
