// エージェントの頼み方（意味の単位）を確かめて、決まった形にそろえる。配置の前に、上限を全部ここで掛ける
// （試作C のレビューの中くらい4: 付箋を文字で渡すと長さの検査を通らなかった、合計の上限が無かった）。
// 位置と大きさは受けない（書いても読まない。SPEC v06 2.3）。
import { BOARD_ICON_NAMES, type IconName, isIconName } from './icon-names'
import { ICON_STROKES } from './icons.generated'
import { charCount } from './measure'
import { BOARD_LIMITS, isElementId, isNoteColor, NOTE_COLOR_NAMES } from './rules'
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
  icon?: IconName
}
export interface NSection {
  type: 'section'
  id?: string
  title: string
  color: NoteColor
  icon?: IconName
  layout: LayoutHint
  notes: NNote[]
}
export interface NNoteUnit {
  type: 'note'
  id?: string
  text: string
  color: NoteColor
  icon?: IconName
}
export interface NStep {
  id?: string
  text: string
  color?: NoteColor
  label?: string
  icon?: IconName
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
  icon?: IconName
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
  titleIcon?: IconName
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
      if (o.required) throw new BoardRequestError('bad_request', `${path} is missing`, `Put text in ${path}.`, path)
      return undefined
    }
    if (typeof v !== 'string')
      throw new BoardRequestError('bad_request', `${path} must be text`, `Make ${path} a string.`, path)
    const n = charCount(v)
    if (n > BOARD_LIMITS.fieldChars)
      throw new BoardRequestError(
        'too_long',
        `${path} is too long (${n} characters; up to ${BOARD_LIMITS.fieldChars})`,
        'Shorten the text, or split it into several notes.',
        path,
      )
    this.chars += n
    if (this.chars > BOARD_LIMITS.charsPerRequest)
      throw new BoardRequestError(
        'too_large',
        `One request can send up to ${BOARD_LIMITS.charsPerRequest} characters in total`,
        'Split it into several requests.',
        path,
      )
    if (o.required && v.trim() === '')
      throw new BoardRequestError('empty_text', `${path} is empty`, `Put text in ${path}.`, path)
    return v
  }

  id(v: unknown, path: string): string | undefined {
    if (v === undefined || v === null) return undefined
    if (!isElementId(v))
      throw new BoardRequestError(
        'bad_id',
        `${path} is not a valid ID`,
        'An ID is 1 to 64 letters, digits, "_" or "-". Leave it out and the server assigns one.',
        path,
      )
    if (this.ids.has(v) || this.taken.has(v))
      throw new BoardRequestError(
        'duplicate_id',
        `ID ${v} is already used`,
        'Use another ID, or send it without "id" (the server assigns one).',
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
        `${path} is not a valid colour`,
        `The colour is one of ${NOTE_COLOR_NAMES.join(', ')}.`,
        path,
      )
    return v
  }

  /** アイコンの名前（無ければ undefined）。知らない名前は、使える名前を全部並べて断る。 */
  icon(v: unknown, path: string): IconName | undefined {
    if (v === undefined || v === null) return undefined
    if (!isIconName(v))
      throw new BoardRequestError(
        'bad_request',
        `${path} is not a known icon: ${typeof v === 'string' ? v.slice(0, 40) : String(v)}`,
        `icon is one of: ${BOARD_ICON_NAMES.join(', ')}. Leave it out for no icon.`,
        path,
      )
    return v
  }

  count(n: number, path: string): void {
    if (n > BOARD_LIMITS.itemsPerUnit)
      throw new BoardRequestError(
        'too_many',
        `${path} has too many items (up to ${BOARD_LIMITS.itemsPerUnit} in one unit)`,
        'Split it into several units.',
        path,
      )
    this.items += n
    if (this.items > BOARD_LIMITS.itemsPerRequest)
      throw new BoardRequestError(
        'too_many',
        `One request can add up to ${BOARD_LIMITS.itemsPerRequest} notes, boxes and items in total`,
        'Split it into several requests.',
        path,
      )
  }

  list(v: unknown, path: string, o: { min: number }): unknown[] {
    if (v === undefined && o.min === 0) return []
    if (!Array.isArray(v))
      throw new BoardRequestError(
        'bad_request',
        `${path} must be a list (array)`,
        `Make ${path} a list: [ ... ].`,
        path,
      )
    if (v.length < o.min)
      throw new BoardRequestError('bad_request', `${path} is empty`, `Put at least one item in ${path}.`, path)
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
      `${path} has the wrong shape`,
      'The shape is { "type": "grid", "columns": 3 }.',
      path,
    )
  const type = v.type ?? 'auto'
  if (type !== 'auto' && type !== 'grid' && type !== 'row' && type !== 'column')
    throw new BoardRequestError(
      'bad_request',
      `${path}.type is not valid`,
      'type is one of auto, grid, row, column.',
      path,
    )
  if (type === 'grid') {
    const c = v.columns
    if (!Number.isInteger(c) || (c as number) < 1 || (c as number) > 12)
      throw new BoardRequestError(
        'bad_request',
        `${path}.columns is not valid`,
        'columns is an integer from 1 to 12.',
        path,
      )
    return { type, columns: c as number }
  }
  return { type }
}

function direction(v: unknown, path: string): 'row' | 'column' {
  if (v === undefined || v === null || v === 'row') return 'row'
  if (v === 'column') return 'column'
  throw new BoardRequestError('bad_request', `${path} is not valid`, 'direction is row or column.', path)
}

function wrapCount(v: unknown, path: string, fallback: number): number {
  if (v === undefined || v === null) return fallback
  if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 50)
    throw new BoardRequestError('bad_request', `${path} is not valid`, 'wrap is an integer from 1 to 50.', path)
  return v as number
}

/** 単位を1つ確かめて、そろえる。 */
function unit(t: Tally, u: unknown, path: string): NUnit {
  if (!isObj(u))
    throw new BoardRequestError('bad_request', `${path} has the wrong shape`, 'A unit is { "type": ... }.', path)
  switch (u.type) {
    case 'section': {
      const id = t.id(u.id, `${path}.id`)
      const title = t.str(u.title, `${path}.title`, { required: true })!
      // セクションの題はフレームの名前になる。名前の上限（BOARD_LIMITS.nameChars）に合わせる
      if (charCount(title) > BOARD_LIMITS.nameChars)
        throw new BoardRequestError(
          'too_long',
          `${path}.title is too long (up to ${BOARD_LIMITS.nameChars} characters)`,
          'Shorten the section title.',
          `${path}.title`,
        )
      const color = t.color(u.color, `${path}.color`) ?? 'yellow'
      const icon = t.icon(u.icon, `${path}.icon`)
      const raw = t.list(u.notes, `${path}.notes`, { min: 0 })
      const notes = raw.map((n, i): NNote => {
        const p = `${path}.notes[${i}]`
        if (typeof n === 'string') return { text: t.str(n, p, { required: true })! }
        if (!isObj(n))
          throw new BoardRequestError(
            'bad_request',
            `${p} has the wrong shape`,
            'A note is text or { "text": ..., "color": ..., "icon": ... }.',
            p,
          )
        const nid = t.id(n.id, `${p}.id`)
        const ncolor = t.color(n.color, `${p}.color`)
        const nicon = t.icon(n.icon, `${p}.icon`)
        return {
          ...(nid ? { id: nid } : {}),
          text: t.str(n.text, `${p}.text`, { required: true })!,
          ...(ncolor ? { color: ncolor } : {}),
          ...(nicon ? { icon: nicon } : {}),
        }
      })
      return {
        type: 'section',
        ...(id ? { id } : {}),
        title,
        color,
        ...(icon ? { icon } : {}),
        layout: layoutHint(u.layout, `${path}.layout`),
        notes,
      }
    }
    case 'note': {
      t.count(1, path)
      const id = t.id(u.id, `${path}.id`)
      const icon = t.icon(u.icon, `${path}.icon`)
      return {
        type: 'note',
        ...(id ? { id } : {}),
        text: t.str(u.text, `${path}.text`, { required: true })!,
        color: t.color(u.color, `${path}.color`) ?? 'yellow',
        ...(icon ? { icon } : {}),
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
            `${p} has the wrong shape`,
            'A box is text or { "text": ..., "label": ..., "icon": ... }.',
            p,
          )
        const sid = t.id(s.id, `${p}.id`)
        const color = t.color(s.color, `${p}.color`)
        const label = t.str(s.label, `${p}.label`, { required: false })
        const icon = t.icon(s.icon, `${p}.icon`)
        return {
          ...(sid ? { id: sid } : {}),
          text: t.str(s.text, `${p}.text`, { required: true })!,
          ...(color ? { color } : {}),
          ...(label !== undefined && label.trim() !== '' ? { label } : {}),
          ...(icon ? { icon } : {}),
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
            `${p} has the wrong shape`,
            'An item is { "date": ..., "title": ..., "owner": ..., "icon": ... }.',
            p,
          )
        const iid = t.id(it.id, `${p}.id`)
        const icon = t.icon(it.icon, `${p}.icon`)
        return {
          ...(iid ? { id: iid } : {}),
          date: blankToEmpty(t.str(it.date, `${p}.date`, { required: false })),
          title: t.str(it.title, `${p}.title`, { required: true })!,
          owner: blankToEmpty(t.str(it.owner, `${p}.owner`, { required: false })),
          ...(icon ? { icon } : {}),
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
          `${path}.size is not valid`,
          'size is one of title, heading, body, small.',
          path,
        )
      const width = u.width ?? TEXT_WIDTH.default
      if (typeof width !== 'number' || !Number.isFinite(width) || width < TEXT_WIDTH.min || width > TEXT_WIDTH.max)
        throw new BoardRequestError(
          'bad_request',
          `${path}.width is not valid`,
          `width (where the text wraps) is a number from ${TEXT_WIDTH.min} to ${TEXT_WIDTH.max}.`,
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
        `${path}.type is not valid: ${typeof u.type === 'string' ? u.type.slice(0, 40) : String(u.type)}`,
        `type is one of ${UNIT_TYPES.join(', ')}.`,
        path,
      )
  }
}

/** アイコンが作る要素（線）の数。無ければ 0。 */
export function iconCount(icon: IconName | undefined): number {
  return icon ? ICON_STROKES[icon].length : 0
}

/** そろえた単位が作る要素の数（配置の結果と同じ。test/request.test.ts が確かめる）。アイコンの線も数える。 */
export function elementCountOf(u: NUnit): number {
  switch (u.type) {
    case 'section':
      return 1 + iconCount(u.icon) + u.notes.reduce((n, note) => n + 2 + iconCount(note.icon), 0)
    case 'note':
      return 2 + iconCount(u.icon)
    case 'flow': {
      const labels = u.steps.filter((s, i) => s.label !== undefined && i < u.steps.length - 1).length
      const icons = u.steps.reduce((n, s) => n + iconCount(s.icon), 0)
      return (u.title ? 1 : 0) + 2 * u.steps.length + (u.steps.length - 1) + labels + icons
    }
    case 'timeline': {
      let n = u.title ? 1 : 0
      for (const it of u.items) n += 2 + (it.date !== '' ? 1 : 0) + (it.owner !== '' ? 1 : 0) + iconCount(it.icon)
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
      `The board would have too many elements (now ${live}, ${live + adding} after adding; up to ${BOARD_LIMITS.elements})`,
      'Add less, or put the rest on a new board.',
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
      `The request is too large (up to ${BOARD_LIMITS.requestBytes / 1024} KiB)`,
      'Split it into several requests.',
    )
  if (!isObj(req))
    throw new BoardRequestError(
      'bad_request',
      'The request has the wrong shape',
      'Send it as { "title": ..., "units": [ ... ] }.',
    )
  const { taken, live } = existingState(opts.existing)
  const t = new Tally(taken)
  const title = t.str(req.title, 'title', { required: false })
  const titleIcon = t.icon(req.titleIcon, 'titleIcon')
  if (!Array.isArray(req.units))
    throw new BoardRequestError(
      'bad_request',
      'units is missing',
      'Send it as { "title": ..., "units": [ ... ] }.',
      'units',
    )
  if (req.units.length > BOARD_LIMITS.unitsPerRequest)
    throw new BoardRequestError(
      'too_many',
      `Too many units (up to ${BOARD_LIMITS.unitsPerRequest})`,
      'Split it into several requests.',
      'units',
    )
  const units = req.units.map((u, i) => unit(t, u, `units[${i}]`))
  const hasTitle = title !== undefined && title.trim() !== ''
  if (titleIcon && !hasTitle)
    throw new BoardRequestError(
      'bad_request',
      'titleIcon needs a title',
      'Give the board a "title", or leave "titleIcon" out.',
      'titleIcon',
    )
  const elements = (hasTitle ? 1 + iconCount(titleIcon) : 0) + units.reduce((n, u) => n + elementCountOf(u), 0)
  checkRoom(live, elements)
  return {
    request: {
      ...(hasTitle ? { title } : {}),
      ...(hasTitle && titleIcon ? { titleIcon } : {}),
      layout: layoutHint(req.layout, 'layout'),
      units,
    },
    elements,
  }
}

/** board_edit の add_unit・add_note の単位を1つ確かめる。taken は、すでに使われている ID（この依頼で足した分も）。 */
export function checkUnit(u: unknown, path: string, t: Tally): { unit: NUnit; elements: number } {
  const n = unit(t, u, path)
  return { unit: n, elements: elementCountOf(n) }
}

export { checkRoom as checkBoardRoom, existingState }
