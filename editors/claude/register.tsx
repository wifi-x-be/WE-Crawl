// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// Under each call of WE-Crawl in the conversation: one light line with the logo at work and how far the call is, from what really came in.
// WE-Crawl writes where a call stands in ~/.wecrawl/live while somebody looks (the file "window"). Read here, shown, nothing else.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { Card } from './types'
import { BAR, bar, isOver, MARK, mark, percent, words } from './draw.ts'

const cards = atom({ plugin: 'we-crawl', key: 'cards' } as const, {})
const OURS = /^mcp__.*__(wecrawl_\w+)$/
const KEPT = 60 // calls that keep their picture; older rows go back to the plain one

const taken = new Set<string>() // cards that already belong to a call
let last = 0

const siteOf = (e: Record<string, unknown>) => {
  const first = String(e.url || (Array.isArray(e.urls) && e.urls[0]) || '')
  return (/^(?:https?:\/\/)?(?:www\.)?([^/?#:]+)/i.exec(first) || [])[1]?.toLowerCase() || ''
}

async function folder($: EngineInterface) {
  const own = await $.env.get('WECRAWL_HOME')
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
  return `${own || `${home}/.wecrawl`}/live`
}

export const register: Register = on => {
  on('tool.call', async ($, e, next) => {
    const tool = OURS.exec(String(e.tool))?.[1]
    const args = e as unknown as Record<string, unknown>
    if (!tool || args.private) return next(e)

    const call = String(args.tool_use_id)
    const started = await $.clock.now()
    const site = siteOf(args)
    let card: Card = { id: '', tool, site, step: 'start', part: 0.03, from: 0, started, at: started }
    const put = (seen: Partial<Card>, at: number) => {
      card = { ...card, ...seen, started, at, from: card.part, part: Math.max(card.part, seen.part ?? 0) }
      return update($, cards, all => Object.fromEntries([...Object.entries(all).filter(([k]) => k !== call), [call, card]].slice(-KEPT)))
    }

    const dir = await folder($)
    await $.fs.write(`${dir}/window`, '').catch(() => {}) // "somebody looks": without it WE-Crawl writes nothing
    await put({}, started)

    let busy = false
    const look = async () => {
      if (busy) return
      busy = true
      try {
        const now = await $.clock.now()
        if (now - last > 30000) { last = now; await $.fs.write(`${dir}/window`, '').catch(() => {}) }
        for (const f of await $.fs.list(dir)) {
          if (!/^\d+\.json$/.test(f.name) || f.mtimeMs < started - 1000) continue
          let seen: Card
          try { seen = JSON.parse(await $.fs.read(`${dir}/${f.name}`)) } catch { continue } // being written: the next look has it whole
          // Its own call, not the one of another conversation: same tool, begun just now, same site.
          const mine = seen.id === card.id || (!card.id && !taken.has(seen.id) && seen.tool === tool && seen.started >= started - 50 && (!site || !seen.site || seen.site === site))
          if (!mine) continue
          taken.add(seen.id)
          if (seen.step !== card.step || seen.part - card.part > 0.02 || seen.done !== card.done) await put(seen, now)
          break
        }
      } catch { /* the page matters, not the picture of it */ } finally { busy = false }
    }
    const clock = $.clock.every(150, look)
    let failed = true
    try {
      const answer = await next(e)
      failed = answer.deny !== undefined || answer.isError === true
      return answer
    } finally {
      clock.cancel()
      try {
        while (busy) await $.clock.sleep(10)
        await look()
        const now = await $.clock.now()
        if (!isOver(card)) await put({ step: failed ? 'failed' : 'done', part: failed ? card.part : 1, ms: now - started }, now)
      } catch { /* same */ }
    }
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (!OURS.test(String(e.props.tool))) return next(e)
    const card = (await read($, cards))[e.props.tool_use_id]
    if (!card) return next(e)
    const row = await next(e)
    const { what, figure } = words(card)
    const said = `${what}${figure ? `  \u00b7  ${figure}` : ''}`

    if (e.surface === 'terminal') {
      const { Box, Text } = $.ui.resolve(e)
      const full = Math.round(card.part * 24)
      const waves = isOver(card) ? ')))' : ['.  ', ')  ', ')) ', ')))'][Math.floor((card.at - card.started) / 150) % 4]
      return (
        <Box flexDirection="column">
          {row}
          <Box>
            <Text color="#0086cd" bold>  WIFIX</Text>
            <Text color="#ea5b0c" bold>{waves} </Text>
            <Text color="#0086cd">{'\u2588'.repeat(full)}{'\u2591'.repeat(24 - full)}</Text>
            <Text bold> {percent(card)}</Text>
            <Text dimColor>  {said}</Text>
          </Box>
        </Box>
      )
    }
    const { Box, Svg, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column" gap="sm">
        {row}
        <Box flexDirection="row" alignItems="center" gap="sm">
          <Svg source={mark(card)} alt="WE-Crawl" width={MARK} height={MARK} />
          <Box flexDirection="column">
            <Box flexDirection="row" gap="sm">
              <Text bold>{percent(card)}</Text>
              <Text dimColor>{said}</Text>
            </Box>
            <Svg source={bar(card)} alt={percent(card)} width={BAR.width} height={BAR.height} />
          </Box>
        </Box>
      </Box>
    )
  })
}
