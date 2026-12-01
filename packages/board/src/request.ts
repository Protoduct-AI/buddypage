// エージェントの頼み方（意味の単位）を確かめて、決まった形にそろえる。配置の前に、上限を全部ここで掛ける
// （試作C のレビューの中くらい4: 付箋を文字で渡すと長さの検査を通らなかった、合計の上限が無かった）。
// 位置と大きさは受けない（書いても読まない。SPEC v06 2.3）。
import { BOARD_LIMITS, isElementId, isNoteColor, NOTE_COLOR_NAMES } from './rules'
import { charCount } from './measure'
import type { BoardElement, LayoutHint, NoteColor } from './types'

export type BoardRequestErrorCode =
  | 'bad_request'
  | 'bad_id'
  | 'duplicate_id'
  | 'empty_text'
  | 'too_long'
  | 'too_many'
  | 'too_large'
  | 'board_full'
  | 'not_found'
  | 'no_room'

/** 頼み方の誤り。エージェントに返す、直し方つき。 */
export class BoardRequestError extends Error {
  constructor(
    public code: BoardRequestErrorCode,
    message: string,
    public fix: string,
    /** どこか（例: units[2].notes[0].text） */
    public path?: string,
    /** かかわる要素の ID */
    public ids: string[] = [],
  ) {
    super(message)
    this.name = 'BoardRequestError'
  }
}

// ---- そろえた形 ----

export interface NNote {
  id?: string
  text: string
  color?: NoteColor
}
export interface NSection {
  type: 'section'
  id?: string
  title: string
  color: NoteColor
  layout: LayoutHint
  notes: NNote[]
}
export interface NNoteUnit {
  type: 'note'
  id?: string
  text: string
  color: NoteColor
}
export interface NStep {
  id?: string
  text: string
  color?: NoteColor
  label?: string
}
export interface NFlow {
  type: 'flow'
  id?: string
  title?: string
  direction: 'row' | 'column'
  wrap: number
  steps: NStep[]
}
export interface NItem {
  id?: string
  date: string
  title: string
  owner: string
}
export interface NTimeline {
  type: 'timeline'
  id?: string
  title?: string
  direction: 'row' | 'column'
  wrap: number
  items: NItem[]
}
export interface NText {
  type: 'text'
  id?: string
  text: string
  size: 'title' | 'heading' | 'body' | 'small'
  width: number
}
export type NUnit = NSection | NNoteUnit | NFlow | NTimeline | NText

export interface NRequest {
  title?: string
  layout: LayoutHint
  units: NUnit[]
}

export const FLOW_WRAP = 5
export const TIMELINE_WRAP = 4
export const TEXT_WIDTH = { default: 560, min: 80, max: 1600 } as const
const UNIT_TYPES = ['section', 'note', 'flow', 'timeline', 'text'] as const
const TEXT_SIZES = ['title', 'heading', 'body', 'small'] as const

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** 確かめの途中の数え上げ。1つの依頼で1つ作り、字数と中身の数を合わせて数える。 */
export class Tally {
  chars = 0
  items = 0
  ids = new Set<string>()
  constructor(private taken: Set<string>) {}

  str(v: unknown, path: string, o: { required: boolean }): string | undefined {
    if (v === undefined || v === null) {
      if (o.required)
        throw new BoardRequestError('bad_request', `${path} がありません`, `${path} に文を入れてください`, path)
      return undefined
    }
    if (typeof v !== 'string')
      throw new BoardRequestError('bad_request', `${path} は文字で書きます`, `${path} を文字列にしてください`, path)
    const n = charCount(v)
    if (n > BOARD_LIMITS.fieldChars)
      throw new BoardRequestError(
        'too_long',
        `${path} が長すぎます（${BOARD_LIMITS.fieldChars}字まで。${n}字）`,
        '文を短くするか、いくつかの付箋に分けてください',
        path,
      )
    this.chars += n
    if (this.chars > BOARD_LIMITS.charsPerRequest)
      throw new BoardRequestError(
        'too_large',
        `1回で送れる文字は合わせて ${BOARD_LIMITS.charsPerRequest}字までです`,
        '何回かに分けて送ってください',
        path,
      )
    if (o.required && v.trim() === '')
      throw new BoardRequestError('empty_text', `${path} が空です`, `${path} に文を入れてください`, path)
    return v
  }

  id(v: unknown, path: string): string | undefined {
    if (v === undefined || v === null) return undefined
    if (!isElementId(v))
      throw new BoardRequestError(
        'bad_id',
        `${path} の形が違います`,
        'ID は英数字と _ - の1〜64字です。付けなければ、サーバーが振ります',
        path,
      )
    if (this.ids.has(v) || this.taken.has(v))
      throw new BoardRequestError(
        'duplicate_id',
        `ID ${v} は、もう使われています`,
        '別の ID にするか、id を書かずに送ってください（サーバーが振ります）',
        path,
      )
    this.ids.add(v)
    return v
  }

  color(v: unknown, path: string): NoteColor | undefined {
    if (v === undefined || v === null) return undefined
    if (!isNoteColor(v))
      throw new BoardRequestError(
        'bad_request',
        `${path} の色が違います`,
        `色は ${NOTE_COLOR_NAMES.join('、')} のどれかです`,
        path,
      )
    return v
  }

  count(n: number, path: string): void {
    if (n > BOARD_LIMITS.itemsPerUnit)
      throw new BoardRequestError(
        'too_many',
        `${path} が多すぎます（1つの単位に ${BOARD_LIMITS.itemsPerUnit} 個まで）`,
        '単位を分けてください',
        path,
      )
    this.items += n
    if (this.items > BOARD_LIMITS.itemsPerRequest)
      throw new BoardRequestError(
        'too_many',
        `1回で足せる付箋・箱・項目は、合わせて ${BOARD_LIMITS.itemsPerRequest} 個までです`,
        '何回かに分けて送ってください',
        path,
      )
  }

  list(v: unknown, path: string, o: { min: number }): unknown[] {
    if (v === undefined && o.min === 0) return []
    if (!Array.isArray(v))
      throw new BoardRequestError(
        'bad_request',
        `${path} は並び（配列）で書きます`,
        `${path} を [ ... ] にしてください`,
        path,
      )
    if (v.length < o.min)
      throw new BoardRequestError('bad_request', `${path} が空です`, `${path} に1つ以上入れてください`, path)
    // 数える前に長さで断る（でたらめに長い並びを、1つずつ確かめない）
    this.count(v.length, path)
    return v
  }
}

/** 空白だけの文は、無いものとして扱う（空の文字の要素を作らない。画面のつなぎも空の文字は送らない） */
function blankToEmpty(s: string | undefined): string {
  return s === undefined || s.trim() === '' ? '' : s
}

function layoutHint(v: unknown, path: string): LayoutHint {
  if (v === undefined || v === null) return { type: 'auto' }
  if (!isObj(v))
    throw new BoardRequestError(
      'bad_request',
      `${path} の形が違います`,
      '{ "type": "grid", "columns": 3 } の形です',
      path,
    )
  const type = v.type ?? 'auto'
  if (type !== 'auto' && type !== 'grid' && type !== 'row' && type !== 'column')
    throw new BoardRequestError(
      'bad_request',
      `${path}.type が違います`,
      'type は auto、grid、row、column のどれかです',
      path,
    )
  if (type === 'grid') {
    const c = v.columns
    if (!Number.isInteger(c) || (c as number) < 1 || (c as number) > 12)
      throw new BoardRequestError('bad_request', `${path}.columns が違います`, 'columns は 1〜12 の整数です', path)
    return { type, columns: c as number }
  }
  return { type }
}

function direction(v: unknown, path: string): 'row' | 'column' {
  if (v === undefined || v === null || v === 'row') return 'row'
  if (v === 'column') return 'column'
  throw new BoardRequestError('bad_request', `${path} が違います`, 'direction は row か column です', path)
}

function wrapCount(v: unknown, path: string, fallback: number): number {
  if (v === undefined || v === null) return fallback
  if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 50)
    throw new BoardRequestError('bad_request', `${path} が違います`, 'wrap は 1〜50 の整数です', path)
  return v as number
}

/** 単位を1つ確かめて、そろえる。 */
function unit(t: Tally, u: unknown, path: string): NUnit {
  if (!isObj(u))
    throw new BoardRequestError('bad_request', `${path} の形が違います`, '単位は { "type": ... } の形です', path)
  switch (u.type) {
    case 'section': {
      const id = t.id(u.id, `${path}.id`)
      const title = t.str(u.title, `${path}.title`, { required: true })!
      // セクションの題はフレームの名前になる。名前の上限（BOARD_LIMITS.nameChars）に合わせる
      if (charCount(title) > BOARD_LIMITS.nameChars)
        throw new BoardRequestError(
          'too_long',
          `${path}.title が長すぎます（${BOARD_LIMITS.nameChars}字まで）`,
          'セクションの題を短くしてください',
          `${path}.title`,
        )
      const color = t.color(u.color, `${path}.color`) ?? 'yellow'
      const raw = t.list(u.notes, `${path}.notes`, { min: 0 })
      const notes = raw.map((n, i): NNote => {
        const p = `${path}.notes[${i}]`
        if (typeof n === 'string') return { text: t.str(n, p, { required: true })! }
        if (!isObj(n))
          throw new BoardRequestError(
            'bad_request',
            `${p} の形が違います`,
            '付箋は、文字か { "text": ..., "color": ... } です',
            p,
          )
        const nid = t.id(n.id, `${p}.id`)
        const ncolor = t.color(n.color, `${p}.color`)
        return {
          ...(nid ? { id: nid } : {}),
          text: t.str(n.text, `${p}.text`, { required: true })!,
          ...(ncolor ? { color: ncolor } : {}),
        }
      })
      return {
        type: 'section',
        ...(id ? { id } : {}),
        title,
        color,
        layout: layoutHint(u.layout, `${path}.layout`),
        notes,
      }
    }
    case 'note': {
      t.count(1, path)
      const id = t.id(u.id, `${path}.id`)
      return {
        type: 'note',
        ...(id ? { id } : {}),
        text: t.str(u.text, `${path}.text`, { required: true })!,
        color: t.color(u.color, `${path}.color`) ?? 'yellow',
      }
    }
    case 'flow': {
      const id = t.id(u.id, `${path}.id`)
      const title = t.str(u.title, `${path}.title`, { required: false })
      const raw = t.list(u.steps, `${path}.steps`, { min: 1 })
      const steps = raw.map((s, i): NStep => {
        const p = `${path}.steps[${i}]`
        if (typeof s === 'string') return { text: t.str(s, p, { required: true })! }
        if (!isObj(s))
          throw new BoardRequestError(
            'bad_request',
            `${p} の形が違います`,
            '箱は、文字か { "text": ..., "label": ... } です',
            p,
          )
        const sid = t.id(s.id, `${p}.id`)
        const color = t.color(s.color, `${p}.color`)
        const label = t.str(s.label, `${p}.label`, { required: false })
        return {
          ...(sid ? { id: sid } : {}),
          text: t.str(s.text, `${p}.text`, { required: true })!,
          ...(color ? { color } : {}),
          ...(label !== undefined && label.trim() !== '' ? { label } : {}),
        }
      })
      return {
        type: 'flow',
        ...(id ? { id } : {}),
        ...(title !== undefined && title.trim() !== '' ? { title } : {}),
        direction: direction(u.direction, `${path}.direction`),
        wrap: wrapCount(u.wrap, `${path}.wrap`, FLOW_WRAP),
        steps,
      }
    }
    case 'timeline': {
      const id = t.id(u.id, `${path}.id`)
      const title = t.str(u.title, `${path}.title`, { required: false })
      const raw = t.list(u.items, `${path}.items`, { min: 1 })
      const items = raw.map((it, i): NItem => {
        const p = `${path}.items[${i}]`
        if (!isObj(it))
          throw new BoardRequestError(
            'bad_request',
            `${p} の形が違います`,
            '項目は { "date": ..., "title": ..., "owner": ... } です',
            p,
          )
        const iid = t.id(it.id, `${p}.id`)
        return {
          ...(iid ? { id: iid } : {}),
          date: blankToEmpty(t.str(it.date, `${p}.date`, { required: false })),
          title: t.str(it.title, `${p}.title`, { required: true })!,
          owner: blankToEmpty(t.str(it.owner, `${p}.owner`, { required: false })),
        }
      })
      return {
        type: 'timeline',
        ...(id ? { id } : {}),
        ...(title !== undefined && title.trim() !== '' ? { title } : {}),
        direction: direction(u.direction, `${path}.direction`),
        wrap: wrapCount(u.wrap, `${path}.wrap`, TIMELINE_WRAP),
        items,
      }
    }
    case 'text': {
      t.count(1, path)
      const id = t.id(u.id, `${path}.id`)
      const size = u.size ?? 'body'
      if (typeof size !== 'string' || !(TEXT_SIZES as readonly string[]).includes(size))
        throw new BoardRequestError(
          'bad_request',
          `${path}.size が違います`,
          'size は title、heading、body、small のどれかです',
          path,
        )
      const width = u.width ?? TEXT_WIDTH.default
      if (typeof width !== 'number' || !Number.isFinite(width) || width < TEXT_WIDTH.min || width > TEXT_WIDTH.max)
        throw new BoardRequestError(
          'bad_request',
          `${path}.width が違います`,
          `width（折り返す幅）は ${TEXT_WIDTH.min}〜${TEXT_WIDTH.max} の数です`,
          path,
        )
      return {
        type: 'text',
        ...(id ? { id } : {}),
        text: t.str(u.text, `${path}.text`, { required: true })!,
        size: size as NText['size'],
        width,
      }
    }
    default:
      throw new BoardRequestError(
        'bad_request',
        `${path}.type が違います: ${typeof u.type === 'string' ? u.type.slice(0, 40) : String(u.type)}`,
        `type は ${UNIT_TYPES.join('、')} のどれかです`,
        path,
      )
  }
}

/** そろえた単位が作る要素の数（配置の結果と同じ。test/request.test.ts が確かめる）。 */
export function elementCountOf(u: NUnit): number {
  switch (u.type) {
    case 'section':
      return 1 + 2 * u.notes.length
    case 'note':
      return 2
    case 'flow': {
      const labels = u.steps.filter((s, i) => s.label !== undefined && i < u.steps.length - 1).length
      return (u.title ? 1 : 0) + 2 * u.steps.length + (u.steps.length - 1) + labels
    }
    case 'timeline': {
      let n = u.title ? 1 : 0
      for (const it of u.items) n += 2 + (it.date !== '' ? 1 : 0) + (it.owner !== '' ? 1 : 0)
      return n + u.items.length - 1
    }
    case 'text':
      return 1
  }
}

const utf8 = new TextEncoder()

function requestBytes(v: unknown): number {
  try {
    return utf8.encode(JSON.stringify(v) ?? '').length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export interface CheckOptions {
  /** すでにボードにある要素（ID の重なりと、要素の数の上限を見る。消した要素の ID も使えない） */
  existing?: readonly BoardElement[]
}

function existingState(existing: readonly BoardElement[] | undefined): { taken: Set<string>; live: number } {
  const taken = new Set<string>()
  let live = 0
  for (const e of existing ?? []) {
    if (!isObj(e)) continue
    if (typeof e.id === 'string') taken.add(e.id)
    if (e.isDeleted !== true) live++
  }
  return { taken, live }
}

function checkRoom(live: number, adding: number): void {
  if (live + adding > BOARD_LIMITS.elements)
    throw new BoardRequestError(
      'board_full',
      `ボードの要素が多くなりすぎます（今 ${live}、足すと ${live + adding}。${BOARD_LIMITS.elements} まで）`,
      '足す量を減らすか、新しいボードに分けてください',
    )
}

/**
 * board_create の頼み方を確かめて、そろえる。配置の前に呼ぶ（`layoutBoard` も中で呼ぶ）。
 * だめなら BoardRequestError（直し方つき）。返す elements は、配置で増える要素の数。
 */
export function checkBoardRequest(req: unknown, opts: CheckOptions = {}): { request: NRequest; elements: number } {
  if (requestBytes(req) > BOARD_LIMITS.requestBytes)
    throw new BoardRequestError(
      'too_large',
      `頼み方が大きすぎます（${BOARD_LIMITS.requestBytes / 1024} KiB まで）`,
      '何回かに分けて送ってください',
    )
  if (!isObj(req))
    throw new BoardRequestError(
      'bad_request',
      '頼み方の形が違います',
      '{ "title": ..., "units": [ ... ] } の形で送ってください',
    )
  const { taken, live } = existingState(opts.existing)
  const t = new Tally(taken)
  const title = t.str(req.title, 'title', { required: false })
  if (!Array.isArray(req.units))
    throw new BoardRequestError(
      'bad_request',
      'units がありません',
      '{ "title": ..., "units": [ ... ] } の形で送ってください',
      'units',
    )
  if (req.units.length > BOARD_LIMITS.unitsPerRequest)
    throw new BoardRequestError(
      'too_many',
      `単位が多すぎます（${BOARD_LIMITS.unitsPerRequest} 個まで）`,
      '何回かに分けて送ってください',
      'units',
    )
  const units = req.units.map((u, i) => unit(t, u, `units[${i}]`))
  const hasTitle = title !== undefined && title.trim() !== ''
  const elements = (hasTitle ? 1 : 0) + units.reduce((n, u) => n + elementCountOf(u), 0)
  checkRoom(live, elements)
  return {
    request: { ...(hasTitle ? { title } : {}), layout: layoutHint(req.layout, 'layout'), units },
    elements,
  }
}

/** board_edit の add_unit・add_note の単位を1つ確かめる。taken は、すでに使われている ID（この依頼で足した分も）。 */
export function checkUnit(u: unknown, path: string, t: Tally): { unit: NUnit; elements: number } {
  const n = unit(t, u, path)
  return { unit: n, elements: elementCountOf(n) }
}

export { checkRoom as checkBoardRoom, existingState }
