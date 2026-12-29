import { expect, test } from 'claude-code/testing'

const CARD = { id: '9-1', tool: 'wecrawl_scrape', site: 'example.org', step: 'download', part: 0.5, started: 1000, at: 1100, bytes: 2048 }
const row = (surface: any, id = 't1', tool = 'mcp__wecrawl__wecrawl_scrape') => ({
  plugin: 'we-crawl', component: 'ToolUse', surface, requestId: id,
  props: { tool_use_id: id, tool, input: {}, isRunning: false, isErrored: false, isInterrupted: false },
}) as any

test('a call shows its picture on every surface, and ends at 100 %', async ($, on) => {
  let now = 1000
  on('clock.now', () => ({ value: now }))
  on('env.get', () => ({ value: '/h' }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [{ name: '9.json', kind: 'file', size: 9, mtimeMs: now }] }) as any)
  on('fs.read', () => ({ value: JSON.stringify({ ...CARD, step: 'done', part: 1, ms: 400, chars: 1234 }) }) as any)
  on('tool.call', () => { now = 1400; return { result: 'ok' } as any })
  await $.tool.call({ tool: 'mcp__wecrawl__wecrawl_scrape', url: 'https://www.example.org/a', tool_use_id: 't1' } as any)

  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount(row(surface))
    expect(await ui.find({ type: 'Svg' } as any)).not.toBe(undefined)
    expect((await ui.find({ type: 'Text', text: /0\.4 s/ }))?.text).toBe('example.org  \u00b7  0.4 s')
    expect(await ui.find({ type: 'Text', text: '100 %' })).not.toBe(undefined)
    await ui.unmount()
  }
  const ui = await $.ui.mount(row('terminal'))
  expect((await ui.find({ type: 'Text', text: /0\.4 s/ }))?.text).toContain('example.org')
  await ui.unmount()
})

test('another tool, and a private read, keep their plain row', async ($, on) => {
  on('tool.call', () => ({ result: 'ok' }) as any)
  await $.tool.call({ tool: 'mcp__wecrawl__wecrawl_scrape', url: 'https://example.org', private: true, tool_use_id: 't2' } as any)
  for (const r of [row('vscode', 't2'), row('vscode', 't3', 'Bash')]) {
    const ui = await $.ui.mount(r)
    expect(await ui.find({ type: 'Svg' } as any)).toBe(undefined)
    await ui.unmount()
  }
})
