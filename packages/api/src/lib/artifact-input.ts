// 一覧の API（T1-5a）の、入力の検めと、断るときの答え。routes/artifacts.ts と routes/folders.ts が使う。
//
// 決まり（SPEC 6.1）:
// - 断る本文は `{ error, message, fix }`。形の合わない入力は 422（当てはまらない）。
// - 「無い」の答えは、どの理由でも同じ本文（src/app.ts と authz の `denyResponse` と同じ文）。
// - 知らない項目は、通さずに断る（`visibility` のような、無い項目の書き違いに気づけるように）。
// - 題・フォルダの名前は、前後の空白を取り、NFC にそろえる。制御文字と、文字の向きを変える印は断る
//   （一覧で、別の題に見せかけられないように）。

import {
  API_STATUS,
  ARTIFACT_KINDS,
  type ApiErrorBody,
  type ArtifactKind,
  type CreatableKind,
  apiError,
  isArtifactKind,
  isCreatableKind,
} from '@app/shared'
import type { Context } from 'hono'
import type { AppEnv } from '../types'

/** 題の長さの上限（文字の数。案）。 */
export const TITLE_MAX_CHARS = 200
/** フォルダの名前の長さの上限（案）。 */
export const FOLDER_NAME_MAX_CHARS = 100
/** 検索の言葉の長さの上限（案）。 */
export const SEARCH_MAX_CHARS = 100
/** 要求の本文の大きさの上限（題とフォルダだけなので、小さくてよい。案）。 */
export const BODY_MAX_BYTES = 16 * 1024
/** 一覧の1ページの件数（既定と上限。案）。 */
export const PAGE_DEFAULT = 50
export const PAGE_MAX = 100

/** ID の形（アプリが作る UUID と、テストの短い ID）。合わないものは「無い」と同じ。 */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const isId = (value: unknown): value is string => typeof value === 'string' && ID_PATTERN.test(value)

/** 入力が合わない（422）。経路の外側（`guarded`）が、答えに直す。 */
export class InputError extends Error {
  readonly body: ApiErrorBody
  constructor(
    code: string,
    message: string,
    fix: string,
    readonly status: 403 | 413 | 422 = 422,
  ) {
    super(code)
    this.name = 'InputError'
    this.body = apiError(code, message, fix)
  }
}

/** 「無い、または見せられない」（404）。本文は、src/app.ts・authz と同じ。 */
export const NOT_FOUND_BODY: ApiErrorBody = apiError('not_found', 'There is nothing at this address.')
export const notFound = (c: Context<AppEnv>) => c.json(NOT_FOUND_BODY, API_STATUS.notFound)

export const invalid = (c: Context<AppEnv>, error: InputError) => c.json(error.body, error.status)

/** 本文を JSON のオブジェクトとして読む。空・JSON でない・オブジェクトでない・大きすぎる、は断る。 */
export async function readJsonObject(
  c: Context<AppEnv>,
  options: { optional?: boolean } = {},
): Promise<Record<string, unknown>> {
  let text = ''
  const reader = c.req.raw.body?.getReader()
  if (reader) {
    let size = 0
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > BODY_MAX_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new InputError(
            'body_too_large',
            'The request body is too large.',
            'Send only the fields this route takes.',
            413,
          )
        }
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    } finally {
      reader.releaseLock()
    }
  }
  if (text.trim() === '') {
    if (options.optional) return {}
    throw new InputError('invalid_json', 'The request body is empty.', 'Send a JSON object.')
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new InputError('invalid_json', 'The request body is not valid JSON.', 'Send a JSON object.')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InputError('invalid_json', 'The request body must be a JSON object.', 'Send a JSON object.')
  }
  return value as Record<string, unknown>
}

/** 知らない項目があれば断る。 */
export function onlyFields(body: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) {
    // 項目の名前は、長さを切って、英数字と `_` だけを返す（送られた文字を、そのまま本文に写さない）。
    const names = unknown.map((key) => key.replace(/[^A-Za-z0-9_]/g, '?').slice(0, 40)).slice(0, 5)
    throw new InputError(
      'unknown_field',
      `This route does not take: ${names.join(', ')}.`,
      `Send only: ${allowed.join(', ')}.`,
    )
  }
}

// 制御文字（C0・DEL・C1）と、文字の向きを変える印（U+202A〜202E、U+2066〜2069）、行と段の区切り。
// biome-ignore lint/suspicious/noControlCharactersInRegex: Rejecting these exact control characters is intentional.
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

function cleanText(value: unknown, field: string, maxChars: number, allowEmpty: boolean): string {
  const code = `invalid_${field}`
  if (typeof value !== 'string') {
    throw new InputError(code, `"${field}" must be text.`, `Send "${field}" as a string.`)
  }
  const text = value.normalize('NFC').trim()
  if (FORBIDDEN_CHARS.test(text)) {
    throw new InputError(
      code,
      `"${field}" contains characters that are not allowed.`,
      'Remove line breaks and control characters.',
    )
  }
  const length = [...text].length
  if (length > maxChars) {
    throw new InputError(code, `"${field}" is too long.`, `Use at most ${maxChars} characters.`)
  }
  if (!allowEmpty && length === 0) {
    throw new InputError(code, `"${field}" is empty.`, `Send at least one character.`)
  }
  return text
}

/** 題。空でもよい（画面が「無題」と出す）。 */
export const parseTitle = (value: unknown): string => cleanText(value, 'title', TITLE_MAX_CHARS, true)
/** フォルダの名前。空は断る。 */
export const parseFolderName = (value: unknown): string => cleanText(value, 'name', FOLDER_NAME_MAX_CHARS, false)

/** 一覧の絞り込みの種類（保存できる種類の全部。TC-1 で sheet・slides を足した）。 */
export function parseKind(value: unknown): ArtifactKind {
  if (!isArtifactKind(value)) {
    throw new InputError(
      'invalid_kind',
      `"kind" must be one of: ${ARTIFACT_KINDS.map((k) => `"${k}"`).join(', ')}.`,
      'Send "kind": "doc" or "kind": "board".',
    )
  }
  return value
}

/** 作る種類。作れるのは `CREATABLE_KINDS` だけ（sheet・slides は、部屋の検査と画面ができるまで作らせない。TC-1）。 */
export function parseCreatableKind(value: unknown): CreatableKind {
  if (!isCreatableKind(value)) {
    throw new InputError('invalid_kind', '"kind" must be "doc" or "board".', 'Send "kind": "doc" or "kind": "board".')
  }
  return value
}

/** ID の項目（`orgId`、`folderId`、`parentId`）。形が合わなければ断る。 */
export function parseIdField(value: unknown, field: string): string {
  if (!isId(value)) {
    throw new InputError(
      `invalid_${field}`,
      `"${field}" is not a valid id.`,
      `Send the id as it was returned by the API.`,
    )
  }
  return value
}

/** 空（null）でもよい ID の項目。`undefined` は「変えない」。 */
export function parseNullableIdField(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  return parseIdField(value, field)
}

/** `meta_rev`（照合の番号）。0 以上の整数。 */
export function parseMetaRev(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new InputError(
      'invalid_meta_rev',
      '"metaRev" must be the number you last read for this item.',
      'Read the item, then send its "metaRev" with the change.',
    )
  }
  return value
}

/** 検索の言葉。空なら null（絞らない）。 */
export function parseSearch(value: string | undefined): string | null {
  if (value === undefined) return null
  const text = value.normalize('NFC').trim()
  if (text === '') return null
  if (FORBIDDEN_CHARS.test(text) || [...text].length > SEARCH_MAX_CHARS) {
    throw new InputError(
      'invalid_q',
      'The search text is not valid.',
      `Use at most ${SEARCH_MAX_CHARS} characters, without line breaks.`,
    )
  }
  return text
}

/** 1ページの件数。 */
/** Use an unambiguous UTC date or timestamp. Date.parse alone accepts normalized invalid dates. */
export function parseUpdatedAfter(value: string | undefined): number | null {
  if (value === undefined) return null
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(?:\.(\d{3}))?Z)?$/.exec(value)
  if (match) {
    const normalized = `${match[1]}T${match[2] ?? '00:00:00'}.${match[3] ?? '000'}Z`
    const timestamp = Date.parse(normalized)
    if (Number.isFinite(timestamp) && new Date(timestamp).toISOString() === normalized) return timestamp
  }
  throw new InputError(
    'invalid_updatedAfter',
    '"updatedAfter" must be a valid UTC date or timestamp.',
    'Use YYYY-MM-DD or a UTC timestamp ending in Z.',
  )
}

export function parseLimit(value: string | undefined): number {
  if (value === undefined) return PAGE_DEFAULT
  if (!/^[0-9]{1,4}$/.test(value) || Number(value) < 1 || Number(value) > PAGE_MAX) {
    throw new InputError('invalid_limit', '"limit" is out of range.', `Use a number from 1 to ${PAGE_MAX}.`)
  }
  return Number(value)
}

/** 決まった言葉のどれか（`filter`、`sort`、`kind`）。 */
export function parseChoice<T extends string>(
  value: string | undefined,
  field: string,
  choices: readonly T[],
  fallback: T,
): T {
  if (value === undefined) return fallback
  if (!(choices as readonly string[]).includes(value)) {
    throw new InputError(
      `invalid_${field}`,
      `"${field}" is not one of the allowed values.`,
      `Use one of: ${choices.join(', ')}.`,
    )
  }
  return value as T
}

// ---------------------------------------------------------------------------------------------
// ページ送りの印（次のページの始まり）。中身は「並べ替えの値と ID」。呼ぶ側には、中身の分からない文字として渡す。
// ---------------------------------------------------------------------------------------------

export interface Cursor {
  /** 並べ替えの種類（違う並べ替えの印を、使い回せないようにする）。 */
  readonly s: string
  /** 並べ替えの値（時刻か、題）。 */
  readonly v: number | string
  readonly id: string
}

const toBase64Url = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

export const encodeCursor = (cursor: Cursor): string => toBase64Url(JSON.stringify([cursor.s, cursor.v, cursor.id]))

export function decodeCursor(value: string | undefined, sort: string): Cursor | null {
  if (value === undefined || value === '') return null
  const bad = () =>
    new InputError(
      'invalid_cursor',
      'The paging cursor is not valid.',
      'Use the "nextCursor" of the previous page, with the same filters.',
    )
  if (value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value)) throw bad()
  let parsed: unknown
  try {
    const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
        Uint8Array.from(binary, (ch) => ch.charCodeAt(0)),
      ),
    )
  } catch {
    throw bad()
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) throw bad()
  const [s, v, id] = parsed as unknown[]
  if (s !== sort || !isId(id)) throw bad()
  const numeric = sort !== 'title'
  if (numeric ? typeof v !== 'number' || !Number.isFinite(v) : typeof v !== 'string') throw bad()
  return { s, v: v as number | string, id }
}
