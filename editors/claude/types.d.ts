export type Card = {
  id: string
  tool: string
  site?: string
  step: string
  part: number
  from: number
  started: number
  at: number
  bytes?: number
  done?: number
  total?: number
  chars?: number
  found?: number
  ms?: number
}

declare module 'claude-code' {
  interface PluginState {
    'we-crawl': { cards: Record<string, Card> }
  }
}
