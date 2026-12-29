// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// One call of WE-Crawl in one light line: the X of the logo with its waves, how far it is, and a bar. The pictures move by themselves.
import type { Card } from './types'
import { PIECES } from './art.ts'

export const MARK = 34
export const BAR = { width: 420, height: 10 }
const ENDED = ['done', 'empty', 'failed']
export const isOver = (c: Card) => ENDED.includes(c.step)

/** What is said beside the figure: no sentence, so nothing to translate. The site, and only figures that were measured. */
export function words(c: Card): { what: string; figure: string } {
  const time = c.step === 'done' && c.ms !== undefined ? `${Math.max(0.1, Math.round(c.ms / 100) / 10)} s` : ''
  const got = c.total ? `${c.done} / ${c.total}` : c.bytes && !isOver(c) ? `${Math.max(1, Math.round(c.bytes / 1024))} KB` : ''
  return { what: c.site || 'web', figure: [got, time].filter(Boolean).join('  \u00b7  ') }
}

/** How far it is. A call that failed has no figure to give. */
export const percent = (c: Card) => (c.step === 'failed' ? '\u2715' : `${Math.round(c.part * 100)} %`)

/** The X and its waves on a small blue tile. The same picture during the whole call: the waves are never cut short. */
export function mark(c: Card): string {
  const L = { x: -44.2, y: 6.2, w: 76, h: 28.8 } // the box of the whole logo; only its right end is on the tile
  const image = (k: keyof typeof PIECES) => {
    const p = PIECES[k]
    return `<image class="${k}" href="${p.src}" x="${(L.x + (p.x * L.w) / 100).toFixed(2)}" y="${(L.y + (p.y * L.h) / 100).toFixed(2)}" width="${((p.w * L.w) / 100).toFixed(2)}" height="${((p.h * L.h) / 100).toFixed(2)}" preserveAspectRatio="none"/>`
  }
  const moves = !isOver(c)
    ? `${[1, 2, 3].map(i => `.w${i}{animation:lit 1.2s ${((i - 1) * 0.16).toFixed(2)}s infinite}`).join('')}@keyframes lit{0%,12%{opacity:.15}28%,62%{opacity:1}100%{opacity:.15}}`
    : c.step === 'done' ? '' : '.w2,.w3{opacity:.2}'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${MARK}" height="${MARK}" viewBox="0 0 ${MARK} ${MARK}"><style>${moves}</style><rect width="${MARK}" height="${MARK}" rx="8" fill="#0086cd"/>${(['x', 'dot', 'w1', 'w2', 'w3'] as const).map(image).join('')}</svg>`
}

/** The bar: from where it stood to where it stands. A page read in an instant still runs its whole length, once. */
export function bar(c: Card): string {
  const { width: w, height: h } = BAR
  const over = isOver(c)
  const quick = c.step === 'done' && (c.ms ?? 0) < 1500
  const from = Math.max(0.01, quick ? 0 : c.from)
  const to = Math.max(0.01, c.part)
  const time = quick ? '1100ms cubic-bezier(.4,0,.2,1)' : '420ms cubic-bezier(.23,1,.32,1)'
  const color = c.step === 'failed' || c.step === 'empty' ? '#8a8a8a' : '#0086cd'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><style>
.full{transform:translateX(${((to - 1) * w).toFixed(1)}px);animation:fill ${time}}
.head{transform:translateX(${(to * w).toFixed(1)}px);opacity:${over ? 0 : 1};animation:head ${time}}
@keyframes fill{from{transform:translateX(${((from - 1) * w).toFixed(1)}px)}}
@keyframes head{from{transform:translateX(${(from * w).toFixed(1)}px);opacity:1}90%{opacity:1}}
</style><clipPath id="c"><rect y="2" width="${w}" height="6" rx="3"/></clipPath>
<g clip-path="url(#c)"><rect width="${w}" height="${h}" fill="#808080" opacity=".28"/><rect class="full" width="${w}" height="${h}" fill="${color}"/></g>
<circle class="head" cx="-5" cy="5" r="5" fill="#ea5b0c"/></svg>`
}
