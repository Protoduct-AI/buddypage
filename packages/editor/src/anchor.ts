// コメントの位置（T2a-8。SPEC v05 の T2a-8 の行「位置は、本文の外に、Yjs の相対の位置で持つ」）。DOM を使わない。
//
// 形: `{ v: 1, start, end }`。start と end は Yjs の相対の位置（`Y.relativePositionToJSON` の JSON）。
// - start は「範囲の最初の字」に付く（assoc 0）。end は「範囲の最後の字」に付く（assoc -1）。だから、範囲の前や後ろに
//   打っても、範囲は広がらず、同じ字に付いたまま。範囲の字が全部消えると、start と end が同じ所になる（＝消えた）。
// - サーバーは中身を見ない（大きさだけを限る。routes/comments.ts）。ほかの人が送った値なので、画面は読む前に
//   `isCommentAnchor` で形を確かめる（確かめずに Yjs に渡すと、例外や、別の型を指す位置になりうる）。

export const COMMENT_ANCHOR_VERSION = 1

/** Yjs の ID（`{ client, clock }`）。 */
interface IdJson {
  client: number
  clock: number
}

/** Yjs の相対の位置の JSON（`Y.relativePositionToJSON` の形）。 */
export interface RelativePositionJson {
  type?: IdJson
  tname?: string
  item?: IdJson
  assoc?: number
}

export interface CommentAnchor {
  v: typeof COMMENT_ANCHOR_VERSION
  start: RelativePositionJson
  end: RelativePositionJson
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
// Yjs の client は 32 ビットの正の数（y-protocols の決まり）。
const isId = (v: unknown) =>
  isRecord(v) &&
  Object.keys(v).every((k) => k === 'client' || k === 'clock') &&
  isCount(v.client) &&
  (v.client as number) <= 0xffffffff &&
  isCount(v.clock)

function isRelative(v: unknown): v is RelativePositionJson {
  if (!isRecord(v)) return false
  for (const key of Object.keys(v)) if (!['type', 'tname', 'item', 'assoc'].includes(key)) return false
  if (v.type !== undefined && v.type !== null && !isId(v.type)) return false
  if (v.item !== undefined && v.item !== null && !isId(v.item)) return false
  if (v.tname !== undefined && v.tname !== null && (typeof v.tname !== 'string' || v.tname.length > 64)) return false
  if (v.assoc !== undefined && v.assoc !== null && v.assoc !== 0 && v.assoc !== -1) return false
  // どこかを指していること（型か、名前か、字）。
  return (v.type ?? null) !== null || (v.tname ?? null) !== null || (v.item ?? null) !== null
}

/** 受け取った値が、コメントの位置の形か（知らない版・余計な項目・形の違うものは false）。 */
export function isCommentAnchor(value: unknown): value is CommentAnchor {
  if (!isRecord(value)) return false
  for (const key of Object.keys(value)) if (!['v', 'start', 'end'].includes(key)) return false
  return value.v === COMMENT_ANCHOR_VERSION && isRelative(value.start) && isRelative(value.end)
}
