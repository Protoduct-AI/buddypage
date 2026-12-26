// 文書の図とグラフの絵を作る（T2b-12）。エディターの図の部品（@app/editor の diagram-view）に渡す `render` と、書き出し
// （doc/export）が使う絵の作り方を、ここ1か所に置く。
//
// - グラフ（```chart）: 本体の中で、自前の SVG を文字として作る（@app/editor の chartSvg。文字は全部 XML の逃がしを通す）。
// - 図（```mermaid）: 中身のオリジンの枠の中で描く（frame.ts）。中身のオリジンが設定されていない配置では、描かずに
//   「設定されていない」と出す（文は見える）。
// どちらも、絵は `data:image/svg+xml` の URL にして `<img>` で出す。
import { type ChartWords, chartSvg, parseChart } from '@app/editor'
import type { DiagramOptions, DiagramResult } from '@app/editor/browser'
import { parseContentOrigin } from '@app/shared'
import { t } from '@/i18n'
import { getColorScheme } from '@/tokens/color-scheme'
import { type FrameImage, renderInFrame } from './frame'

export type DiagramTheme = 'light' | 'dark'

/** サーバーの答えの値を確かめる。本体と同じオリジンは使わない（v07 4.2）。 */
function checkedOrigin(raw: unknown): string | null {
  // 本体のオリジンが読めない画面（about:blank など）は、比べずに形だけ見る。
  const here = /^https?:\/\//.test(window.location.origin) ? window.location.origin : undefined
  return parseContentOrigin(raw, here)
}

/** 中身のオリジン（`/api/config` の contentOrigin）。読めない・無い・形が違えば null。1回だけ読む。 */
let originPromise: Promise<string | null> | null = null
export function contentOrigin(fetcher: typeof fetch = fetch): Promise<string | null> {
  originPromise ??= fetcher('/api/config', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((body: unknown) => checkedOrigin((body as { contentOrigin?: unknown } | null)?.contentOrigin))
    .catch(() => null)
  return originPromise
}

/** 公開リンクの答えに入っている値を使う（`/api/config` は読まない）。確かめ方は同じ。 */
export function seedContentOrigin(raw: unknown): void {
  originPromise = Promise.resolve(checkedOrigin(raw))
}

/** テスト用: 読んだ値を忘れる・決めた値にする。 */
export function setContentOriginForTest(value: string | null | undefined): void {
  originPromise = value === undefined ? null : Promise.resolve(value)
}

export const svgDataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

const chartWords = (): ChartWords => ({
  typeName: (type) => t(`diagram.chart.${type}`),
  noValue: t('diagram.chart.noValue'),
})

/** グラフの絵（本体の中で作る。通信しない）。 */
export function chartResult(source: string, theme: DiagramTheme): DiagramResult {
  const parsed = parseChart(source)
  if (!parsed.ok) return { ok: false, message: t(`diagram.chart.${parsed.reason}`) }
  const pic = chartSvg(parsed.chart, theme, chartWords())
  const notes: string[] = []
  if (parsed.chart.skipped > 0) notes.push(t('diagram.chart.skipped', { count: parsed.chart.skipped }))
  if (parsed.chart.dropped > 0) notes.push(t('diagram.chart.dropped', { count: parsed.chart.dropped }))
  return {
    ok: true,
    src: svgDataUrl(pic.svg),
    width: pic.width,
    height: pic.height,
    alt: pic.alt,
    table: pic.table,
    ...(notes.length ? { note: notes.join(' ') } : {}),
  }
}

/**
 * 図の代わりの文字。文の `accTitle:`・`accDescr:`（Mermaid の読み上げの書き方）を使う。無ければ「図（種類）」。
 * 枠から返った絵（信用しない）からは読まない。
 */
export function mermaidAlt(source: string): string {
  const lines = source.split(/\r?\n/).map((l) => l.trim())
  const pick = (key: string) => {
    const line = lines.find((l) => l.startsWith(`${key}:`) || l.startsWith(`${key} :`))
    return line ? line.slice(line.indexOf(':') + 1).trim() : ''
  }
  const title = pick('accTitle')
  const descr = pick('accDescr')
  const type =
    lines.find((l) => l !== '' && !l.startsWith('%%') && !l.startsWith('---') && !/^[a-zA-Z]+\s*:/.test(l))?.split(
      /[\s;]/,
    )[0] ?? ''
  const base = t('diagram.alt.mermaid', { type: type.slice(0, 40) || '?' })
  return [base, title, descr].filter(Boolean).join(': ').slice(0, 500)
}

/** 枠の答えを、エディターに渡す形に。 */
function frameResult(img: FrameImage, source: string): DiagramResult {
  if (img.ok) return { ok: true, src: svgDataUrl(img.svg), width: img.width, height: img.height, alt: mermaidAlt(source) }
  const reason =
    img.reason === 'timeout'
      ? t('diagram.timeout')
      : img.reason === 'moved'
        ? t('diagram.moved')
        : img.reason === 'no_picture'
          ? t('diagram.noPicture')
          : t('diagram.failed', { reason: img.message?.trim() || t('diagram.unknown') })
  return { ok: false, message: reason }
}

/** 描いた図の覚え（同じ文・同じ色の組は、描き直さない）。 */
const CACHE_MAX = 64
/** 覚えの合計の字数（文と絵の URL。UTF-16 の単位）。越えたら古いものから忘れる（レビュー1回目の5）。 */
export const CACHE_MAX_CHARS = 20_000_000
const cache = new Map<string, DiagramResult>()
let cacheChars = 0
const sizeOf = (key: string, value: DiagramResult) => key.length + (value.ok ? value.src.length : 0)
const forget = (key: string) => {
  const old = cache.get(key)
  if (old === undefined) return
  cacheChars -= sizeOf(key, old)
  cache.delete(key)
}
const remember = (key: string, value: DiagramResult) => {
  if (!value.ok) return
  forget(key)
  const size = sizeOf(key, value)
  if (size > CACHE_MAX_CHARS) return
  cache.set(key, value)
  cacheChars += size
  while (cache.size > CACHE_MAX || cacheChars > CACHE_MAX_CHARS) forget(cache.keys().next().value as string)
}
/** テスト用: 覚えの数と合計の字数。 */
export const cacheStats = () => ({ entries: cache.size, chars: cacheChars })

export interface MermaidDeps {
  origin?: () => Promise<string | null>
  frame?: typeof renderInFrame
}

/** 図の絵（中身のオリジンの枠で）。 */
export async function mermaidResult(
  source: string,
  theme: DiagramTheme,
  signal: AbortSignal,
  deps: MermaidDeps = {},
): Promise<DiagramResult> {
  const key = `${theme}\n${source}`
  const hit = cache.get(key)
  if (hit) return hit
  const origin = await (deps.origin ?? contentOrigin)()
  if (origin === null) return { ok: false, message: t('diagram.off') }
  const img = await (deps.frame ?? renderInFrame)({ contentOrigin: origin, source, theme, signal })
  const out = frameResult(img, source)
  remember(key, out)
  return out
}

/** 今の色の組。 */
export const currentTheme = (): DiagramTheme => (getColorScheme() === 'dark' ? 'dark' : 'light')

/** エディターに渡す図の設定。 */
export function diagramOptions(deps: MermaidDeps & { theme?: () => DiagramTheme } = {}): DiagramOptions {
  const theme = deps.theme ?? currentTheme
  return {
    render: async (kind, source, signal) =>
      kind === 'chart' ? chartResult(source, theme()) : mermaidResult(source, theme(), signal, deps),
    labels: {
      kind: (kind) => t(`diagram.kind.${kind}`),
      loading: t('diagram.loading'),
      showSource: t('diagram.showSource'),
      hideSource: t('diagram.hideSource'),
      retry: t('diagram.retry'),
      empty: t('diagram.empty'),
    },
  }
}
