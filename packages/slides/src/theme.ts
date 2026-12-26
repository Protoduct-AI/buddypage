// デッキのテーマ（SPEC_slides_ext_v01 4.4・5.3。TG-1）。道具・画面・部屋の3か所で、同じ `checkTheme` を使う。
//
// 持ち方: 根の配列 `deck`（`@app/ykv` の形）のキー `colors`・`fonts`・`space`・`radius`。キーを分けるのは、2人が同時に色と
// 書体を変えても、両方が残るように（スライドの順と型を分けたのと同じ考え）。どのキーも無くてよい（無ければ既定＝今の見た目）。
//
// 濃さの比は WCAG 2.2 の式（相対輝度。https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio 、
// https://www.w3.org/TR/WCAG22/#dfn-relative-luminance）。文字と地 4.5:1（1.4.3）、強調と地 3:1（1.4.11 の図形と部品の目安）。
// 色は確かめた後の `#rrggbb` だけを使う。データから CSS の文字を作るときは、`themeVars` の値（数と色）だけを使う。

import { YKV } from '@app/ykv'
import type * as Y from 'yjs'

export const DECK_KEY = 'deck'

export const THEME_KEYS = ['colors', 'fonts', 'space', 'radius'] as const
export type ThemeKey = (typeof THEME_KEYS)[number]

export const COLOR_NAMES = ['bg', 'text', 'muted', 'accent', 'onAccent'] as const
export type ColorName = (typeof COLOR_NAMES)[number]
export type ThemeColors = Record<ColorName, string>

export const HEADING_FONTS = ['sans', 'mono'] as const
export const BODY_FONTS = ['sans'] as const
export const HEADING_WEIGHTS = [500, 700, 800] as const
export const FONT_SCALES = ['small', 'normal', 'large'] as const
export const SPACES = ['compact', 'normal', 'roomy'] as const
export const RADII = ['none', 'soft', 'round'] as const

export interface ThemeFonts {
  heading: (typeof HEADING_FONTS)[number]
  body: (typeof BODY_FONTS)[number]
  weight: (typeof HEADING_WEIGHTS)[number]
  scale: (typeof FONT_SCALES)[number]
}
export type ThemeSpace = (typeof SPACES)[number]
export type ThemeRadius = (typeof RADII)[number]

export interface Theme {
  colors: ThemeColors
  fonts: ThemeFonts
  space: ThemeSpace
  radius: ThemeRadius
}

/** 書いた分だけのテーマ（道具の入力・部屋の値）。`null` は既定に戻す（道具の `set_theme`）。 */
export type ThemePatch = { [K in ThemeKey]?: Theme[K] | null }

/**
 * 既定（何も決めていないデッキ）。今の見た目（見た目 C）のまま: 地は白、文字はほぼ黒、薄い文字は灰（見た目 C のトークン `u-c` の紙・墨・鼠の値）。既定のデッキの型のスライドは、今までどおりトークンで描く（暗い画面にも合わせる。TG-7）。
 * 見た目のトークン（packages/web）とずれないことは、画面のテスト（TG-7）で確かめる。
 */
export const DEFAULT_THEME: Theme = {
  colors: { bg: '#ffffff', text: '#0d0d0d', muted: '#666666', accent: '#0d0d0d', onAccent: '#ffffff' },
  fonts: { heading: 'sans', body: 'sans', weight: 700, scale: 'normal' },
  space: 'normal',
  radius: 'round',
}

/** 余白（外の余白 px）と角の丸み（px）。仮の値（5.3）。 */
export const SPACE_PX: Readonly<Record<ThemeSpace, number>> = { compact: 48, normal: 64, roomy: 96 }
export const RADIUS_PX: Readonly<Record<ThemeRadius, number>> = { none: 0, soft: 8, round: 24 }
/** 文字の大きさの倍率（型の表の `fontSizes` に掛け、整数に丸める）。 */
export const SCALE_FACTOR: Readonly<Record<ThemeFonts['scale'], number>> = { small: 0.875, normal: 1, large: 1.125 }

/** 濃さの比の決まり（5.3）。 */
export const CONTRAST_RULES: readonly { fg: ColorName; bg: ColorName; min: number }[] = [
  { fg: 'text', bg: 'bg', min: 4.5 },
  { fg: 'muted', bg: 'bg', min: 4.5 },
  { fg: 'onAccent', bg: 'accent', min: 4.5 },
  { fg: 'accent', bg: 'bg', min: 3 },
]

/** 値は JSON の形だけ（色・数・決まった語）なので、JSON で写す。 */
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

const HEX = /^#[0-9a-f]{6}$/

export const isHexColor = (v: unknown): v is string => typeof v === 'string' && HEX.test(v)

function channel(c: number): number {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

/** 相対輝度（WCAG 2.2）。`#rrggbb` だけ。 */
export function relativeLuminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}

/** 濃さの比（1〜21）。 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

/** 比を画面・答えに出す形（小数1桁で切り捨て。4.49 を 4.5 と出して「足りる」と見せないため）。 */
export const formatRatio = (r: number) => (Math.floor(r * 10) / 10).toFixed(1)

export type ThemeProblem =
  | { reason: 'unknown_key'; key: string }
  | { reason: 'bad_value'; key: ThemeKey; detail: string }
  | { reason: 'contrast'; fg: ColorName; bg: ColorName; ratio: number; min: number }

const plainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function exactKeys(v: Record<string, unknown>, keys: readonly string[]): string | null {
  const ks = Object.keys(v)
  for (const k of ks) if (!keys.includes(k)) return `unknown field ${k.slice(0, 40)}`
  for (const k of keys) if (!Object.hasOwn(v, k)) return `missing field ${k}`
  return null
}

/** キー1つの値の形（部屋の項目ごとの検査も使う）。問題が無ければ null。 */
export function checkThemeValue(key: string, val: unknown): string | null {
  switch (key) {
    case 'colors': {
      if (!plainObject(val)) return 'colors must be an object'
      const k = exactKeys(val, COLOR_NAMES)
      if (k) return k
      for (const c of COLOR_NAMES) if (!isHexColor(val[c])) return `${c} must be a lowercase #rrggbb color`
      return null
    }
    case 'fonts': {
      if (!plainObject(val)) return 'fonts must be an object'
      const k = exactKeys(val, ['heading', 'body', 'weight', 'scale'])
      if (k) return k
      if (!(HEADING_FONTS as readonly unknown[]).includes(val.heading)) return 'heading must be sans or mono'
      if (!(BODY_FONTS as readonly unknown[]).includes(val.body)) return 'body must be sans'
      if (!(HEADING_WEIGHTS as readonly unknown[]).includes(val.weight)) return 'weight must be 500, 700 or 800'
      if (!(FONT_SCALES as readonly unknown[]).includes(val.scale)) return 'scale must be small, normal or large'
      return null
    }
    case 'space':
      return (SPACES as readonly unknown[]).includes(val) ? null : 'space must be compact, normal or roomy'
    case 'radius':
      return (RADII as readonly unknown[]).includes(val) ? null : 'radius must be none, soft or round'
    default:
      return 'unknown theme key'
  }
}

/**
 * テーマの検査（道具・画面・部屋）。`patch` を `base`（今のテーマ）に重ねた結果で、形と濃さの比を見る。`null` のキーは
 * 既定に戻す。答えの `theme` は、問題が無いときだけ（重ねた後の全部の値）。
 */
export function checkTheme(
  patch: unknown,
  base: Theme = DEFAULT_THEME,
): { ok: true; theme: Theme } | { ok: false; problems: ThemeProblem[] } {
  const problems: ThemeProblem[] = []
  if (!plainObject(patch))
    return { ok: false, problems: [{ reason: 'bad_value', key: 'colors', detail: 'theme must be an object' }] }
  const out: Theme = clone(base)
  for (const [key, val] of Object.entries(patch)) {
    if (!(THEME_KEYS as readonly string[]).includes(key)) {
      problems.push({ reason: 'unknown_key', key: key.slice(0, 40) })
      continue
    }
    const k = key as ThemeKey
    if (val === null) {
      ;(out as unknown as Record<string, unknown>)[k] = clone(DEFAULT_THEME[k])
      continue
    }
    const normalized = k === 'colors' && plainObject(val) ? lowerColors(val) : val
    const bad = checkThemeValue(k, normalized)
    if (bad) {
      problems.push({ reason: 'bad_value', key: k, detail: bad })
      continue
    }
    ;(out as unknown as Record<string, unknown>)[k] = clone(normalized)
  }
  if (problems.length === 0) problems.push(...contrastProblems(out.colors))
  return problems.length ? { ok: false, problems } : { ok: true, theme: out }
}

/** 色の大文字を小文字に（`#FFFFFF` も受ける。持つのは小文字）。色でない値はそのまま（検査が断る）。 */
function lowerColors(v: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {}
  for (const [k, c] of Object.entries(v))
    o[k] = typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : c
  return o
}

export function contrastProblems(colors: ThemeColors): ThemeProblem[] {
  const out: ThemeProblem[] = []
  for (const r of CONTRAST_RULES) {
    const ratio = contrastRatio(colors[r.fg], colors[r.bg])
    if (ratio < r.min) out.push({ reason: 'contrast', fg: r.fg, bg: r.bg, ratio, min: r.min })
  }
  return out
}

/** 問題を、道具の答え・画面の知らせの英語の1文に（エージェントに見せる文は英語だけ。v08 2i 章）。 */
export function describeThemeProblem(p: ThemeProblem): string {
  if (p.reason === 'unknown_key') return `unknown theme key "${p.key}" (use colors, fonts, space, radius)`
  if (p.reason === 'bad_value') return `${p.key}: ${p.detail}`
  return `${p.fg} on ${p.bg} has a contrast ratio of ${formatRatio(p.ratio)}:1; it needs at least ${p.min}:1`
}

export function deckKv(doc: Y.Doc): YKV<unknown> {
  return YKV.root<unknown>(doc, DECK_KEY)
}

/** 部屋の項目ごとの検査: `deck` の配列の項目1つ。問題が無ければ null。 */
export function checkDeckEntry(key: unknown, val: unknown): string | null {
  if (typeof key !== 'string' || !(THEME_KEYS as readonly string[]).includes(key)) return 'unknown deck key'
  return checkThemeValue(key, val)
}

/**
 * 今のテーマ。読めない値（古い・壊れた・比の足りない色の組）は既定で描く（落ちない。9.4）。色の組が比を満たさないとき
 * （部屋の検査をすり抜けた古い値など）は、色だけ既定に戻す。
 */
export function readTheme(doc: Y.Doc): Theme {
  const out: Theme = clone(DEFAULT_THEME)
  if (!doc.share.has(DECK_KEY)) return out
  const kv = deckKv(doc)
  for (const key of THEME_KEYS) {
    const val = kv.get(key)
    if (val === undefined || checkThemeValue(key, val) !== null) continue
    ;(out as unknown as Record<string, unknown>)[key] = clone(val)
  }
  if (contrastProblems(out.colors).length) out.colors = clone(DEFAULT_THEME.colors)
  return out
}

/** テーマで、既定と違うキーだけ（読む口・公開リンク・下見に出す形）。 */
export function themePatchOf(doc: Y.Doc): Partial<Theme> {
  const t = readTheme(doc)
  const out: Partial<Theme> = {}
  for (const k of THEME_KEYS)
    if (JSON.stringify(t[k]) !== JSON.stringify(DEFAULT_THEME[k])) (out as Record<string, unknown>)[k] = t[k]
  return out
}

/**
 * テーマを書く（確かめた後の値だけ。`checkTheme` を通すこと）。`patch` に書いたキーだけ替える。既定と同じ値・`null` は、
 * そのキーを消す（既定に戻す）。
 */
export function writeTheme(doc: Y.Doc, theme: Theme, keys: readonly ThemeKey[], origin?: unknown): void {
  const kv = deckKv(doc)
  const sets: [string, unknown][] = []
  const dels: string[] = []
  for (const k of keys) {
    if (JSON.stringify(theme[k]) === JSON.stringify(DEFAULT_THEME[k])) {
      if (kv.has(k)) dels.push(k)
    } else sets.push([k, clone(theme[k])])
  }
  if (!sets.length && !dels.length) return
  doc.transact(() => {
    if (dels.length) kv.deleteMany(dels)
    if (sets.length) kv.setMany(sets)
  }, origin)
}

/** HTML のスライドへ渡す CSS の変数（5.3）。値は確かめた後の色と数だけから作る。 */
export function themeVars(theme: Theme): Record<string, string> {
  const c = theme.colors
  const safe = (v: string) => (isHexColor(v) ? v : '#000000')
  return {
    '--bp-bg': safe(c.bg),
    '--bp-text': safe(c.text),
    '--bp-muted': safe(c.muted),
    '--bp-accent': safe(c.accent),
    '--bp-on-accent': safe(c.onAccent),
    '--bp-heading-font': theme.fonts.heading === 'mono' ? 'var(--bp-font-mono)' : 'var(--bp-font-sans)',
    '--bp-heading-weight': String(HEADING_WEIGHTS.includes(theme.fonts.weight) ? theme.fonts.weight : 700),
    '--bp-space': `${SPACE_PX[theme.space] ?? 64}px`,
    '--bp-radius': `${RADIUS_PX[theme.radius] ?? 24}px`,
  }
}
