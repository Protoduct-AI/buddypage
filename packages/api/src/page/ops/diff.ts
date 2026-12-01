// ページのソースの「違う所だけ」（承認の下見。SPEC v07 3b 章の V7: ソースの全部ではなく、違う所だけを、前後の数行つきで）。
//
// 作り方:
//   1. 行に分け、前と後で同じ行の頭と尻を除く。
//   2. 残りを行の単位で比べる（Myers の差分。違いの数が `MAX_EDIT_LINES` を越えたら、残り全部を1つの違いとする）。
//   3. 違う行のまとまりごとに、前と後の文字の頭と尻の同じ所を除き、変わった文字の範囲だけにする（1行が長い HTML でも、
//      変わった所だけを出す）。
//   4. 前後に、変わっていない行を `CONTEXT_LINES` 行まで（片側 `CONTEXT_CHARS` 字まで。越えたら切って、切った印）。
//      違う所はまとめない（まとまりの中も、字の単位で比べ直して分ける。間が `JOIN_CHARS` 字より短いときだけ1つに）。
//
// 出すのは文字だけ（画面は、文字として出す。HTML にしない）。字数の合計（`chars`）で、承認に出せる大きさかを決める。

export const CONTEXT_LINES = 3
export const CONTEXT_CHARS = 300
/** 字の単位で比べ直す、まとまりの大きさの上限（前と後の合計の字数）と、違いの数の上限。 */
const REFINE_MAX_CHARS = 20_000
const REFINE_MAX_EDITS = 500
/** 字の比べで、これより短い変わらない所をはさむ2つの変化は、1つにする（細切れにしない）。 */
const JOIN_CHARS = 16
/** 行の比べの、違いの数の上限（越えたら、まとめて1つの違い）。 */
export const MAX_EDIT_LINES = 2000
/** 承認の下見の文字の上限（routes/approvals.ts の `APPROVAL_PREVIEW_MAX_CHARS` と同じ。テストで見張る）。 */
export const PAGE_PREVIEW_MAX_CHARS = 100_000

export interface PageHunk {
  /** 前のソースで、変わった所が始まる行（1から）。 */
  line: number
  /** 後のソースで、変わった所が始まる行（1から）。 */
  lineAfter: number
  /** 前に添える、変わっていない文字。 */
  context_before: string
  /** 消える文字（前）。 */
  removed: string
  /** 入る文字（後）。 */
  added: string
  /** 後に添える、変わっていない文字。 */
  context_after: string
  /** 添えた文字を切ったか（前・後）。 */
  clipped_before?: true
  clipped_after?: true
  /** 大きすぎ・違いが多すぎて、字の単位で絞れなかった（消える・入る文字に、変わっていない字が混ざりうる）。 */
  coarse?: true
}

export interface PageDiff {
  hunks: PageHunk[]
  /** 下見に出す文字の数（添えた文字も数える）。 */
  chars: number
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff

/** 文字の頭の同じ長さ（対のサロゲートの途中で切らない）。 */
export function commonPrefix(a: string, b: string, max = Math.min(a.length, b.length)): number {
  let i = 0
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++
  if (i > 0 && i < Math.max(a.length, b.length) && isHigh(a.charCodeAt(i - 1))) i--
  return i
}

/** 文字の尻の同じ長さ（頭の `skip` 字には入り込まない。対のサロゲートの途中で切らない）。 */
export function commonSuffix(a: string, b: string, skip = 0): number {
  const max = Math.min(a.length, b.length) - skip
  let i = 0
  while (i < max && a.charCodeAt(a.length - 1 - i) === b.charCodeAt(b.length - 1 - i)) i++
  if (i > 0 && isLow(a.charCodeAt(a.length - i))) i--
  return i
}

/** 行に分ける（改行を行に残す）。 */
function lines(s: string): string[] {
  if (s === '') return []
  const out: string[] = []
  let from = 0
  for (;;) {
    const at = s.indexOf('\n', from)
    if (at < 0) {
      if (from < s.length) out.push(s.slice(from))
      return out
    }
    out.push(s.slice(from, at + 1))
    from = at + 1
  }
}

/** 行の比べ（Myers）。同じ行の組（前の位置、後の位置）を、前から順に返す。違いが多すぎれば null。 */
function matchLines(a: readonly number[], b: readonly number[], maxD: number): [number, number][] | null {
  const n = a.length
  const m = b.length
  const max = n + m
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= Math.min(max, maxD); d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && (v[offset + k - 1] as number) < (v[offset + k + 1] as number)))
        x = v[offset + k + 1] as number
      else x = (v[offset + k - 1] as number) + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
    if (found >= 0) break
  }
  if (found < 0) return null
  // 道をたどる（trace[d] は、d 回目を始める前の v の、-d-1..d+1 の切り出し）。
  const pairs: [number, number][] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const t = trace[d] as Int32Array
    const at = (k: number) => t[k + d + 1] as number
    const k = x - y
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      x--
      y--
      pairs.push([x, y])
    }
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) {
    x--
    y--
    pairs.push([x, y])
  }
  return pairs.reverse()
}

interface Block {
  /** 字の単位で絞れなかった。 */
  coarse?: boolean
  /** 前と後の、文字の範囲。 */
  aFrom: number
  aTo: number
  bFrom: number
  bTo: number
}

/** 前の位置の、行の番号（1から）。 */
function lineAt(pos: number, starts: number[]): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if ((starts[mid] as number) <= pos) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

function lineStarts(s: string): number[] {
  const out = [0]
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) out.push(i + 1)
  return out
}

/** 添える文字（前）: 位置の行の頭から、さらに前の `CONTEXT_LINES` 行まで、`CONTEXT_CHARS` 字まで。 */
function contextBefore(s: string, pos: number): { text: string; clipped: boolean } {
  let from = s.lastIndexOf('\n', pos - 1) + 1
  for (let i = 0; i < CONTEXT_LINES && from > 0; i++) from = s.lastIndexOf('\n', from - 2) + 1
  let text = s.slice(from, pos)
  let clipped = false
  if (text.length > CONTEXT_CHARS) {
    let cut = text.length - CONTEXT_CHARS
    if (isLow(text.charCodeAt(cut))) cut++
    text = text.slice(cut)
    clipped = true
  }
  return { text, clipped }
}

/** 添える文字（後）: 位置の後の、`CONTEXT_LINES` 行まで（位置が行の途中なら、その行の終わりまでは数えない）。 */
function contextAfter(s: string, pos: number): { text: string; clipped: boolean } {
  let to = pos
  let seen = 0
  if (pos > 0 && s[pos - 1] !== '\n') {
    const end = s.indexOf('\n', pos)
    to = end < 0 ? s.length : end + 1
  }
  while (to < s.length && seen < CONTEXT_LINES) {
    const end = s.indexOf('\n', to)
    to = end < 0 ? s.length : end + 1
    seen++
  }
  let text = s.slice(pos, to)
  let clipped = false
  if (text.length > CONTEXT_CHARS) {
    let cut = CONTEXT_CHARS
    if (isLow(text.charCodeAt(cut))) cut--
    text = text.slice(0, cut)
    clipped = true
  }
  return { text, clipped }
}

/** まとまりを、字（コードポイント）の単位で比べ直して、離れた変化に分ける。大きすぎ・違いが多すぎなら、そのまま。 */
function refine(before: string, after: string, bl: Block): Block[] {
  const sa = before.slice(bl.aFrom, bl.aTo)
  const sb = after.slice(bl.bFrom, bl.bTo)
  if (sa === '' || sb === '') return [bl]
  // 大きすぎるまとまりは分けない。そう印を付け、画面が「絞れていない」と出す（TP-3 のレビュー2往復めの2）。
  const coarse = { ...bl, coarse: Math.min(sa.length, sb.length) > JOIN_CHARS * 4 }
  if (sa.length + sb.length > REFINE_MAX_CHARS) return [coarse]
  const ca = Array.from(sa)
  const cb = Array.from(sb)
  const ids = new Map<string, number>()
  const idOf = (c: string) => {
    let id = ids.get(c)
    if (id === undefined) {
      id = ids.size
      ids.set(c, id)
    }
    return id
  }
  const pairs = matchLines(ca.map(idOf), cb.map(idOf), REFINE_MAX_EDITS)
  if (!pairs) return [coarse]
  // コードポイントの位置 → UTF-16 の位置。
  const offA = [0]
  for (const c of ca) offA.push((offA.at(-1) as number) + c.length)
  const offB = [0]
  for (const c of cb) offB.push((offB.at(-1) as number) + c.length)
  const out: { a0: number; a1: number; b0: number; b1: number }[] = []
  let pa = 0
  let pb = 0
  const push = (toA: number, toB: number) => {
    if (toA === pa && toB === pb) return
    const last = out.at(-1)
    if (last && pa - last.a1 < JOIN_CHARS) {
      last.a1 = toA
      last.b1 = toB
    } else out.push({ a0: pa, a1: toA, b0: pb, b1: toB })
  }
  for (const [x, y] of pairs) {
    push(x, y)
    pa = x + 1
    pb = y + 1
  }
  push(ca.length, cb.length)
  return out.map((r) => ({
    aFrom: bl.aFrom + (offA[r.a0] as number),
    aTo: bl.aFrom + (offA[r.a1] as number),
    bFrom: bl.bFrom + (offB[r.b0] as number),
    bTo: bl.bFrom + (offB[r.b1] as number),
  }))
}

/** 前と後のソースの「違う所だけ」。同じなら、違いは無し。 */
export function pageDiff(before: string, after: string): PageDiff {
  if (before === after) return { hunks: [], chars: 0 }
  const la = lines(before)
  const lb = lines(after)
  // 行を番号に置き換える（同じ行は同じ番号）。
  const ids = new Map<string, number>()
  const idOf = (line: string) => {
    let id = ids.get(line)
    if (id === undefined) {
      id = ids.size
      ids.set(line, id)
    }
    return id
  }
  const a = la.map(idOf)
  const b = lb.map(idOf)
  // 頭と尻の同じ行を除く。
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const midA = a.slice(head, a.length - tail)
  const midB = b.slice(head, b.length - tail)
  const pairs = matchLines(midA, midB, MAX_EDIT_LINES) ?? []
  // 行の文字の位置。
  const offA = [0]
  for (const l of la) offA.push((offA.at(-1) as number) + l.length)
  const offB = [0]
  for (const l of lb) offB.push((offB.at(-1) as number) + l.length)
  // 違う行のまとまり → 文字の範囲。
  const blocks: Block[] = []
  let pa = 0
  let pb = 0
  const flush = (toA: number, toB: number) => {
    if (toA > pa || toB > pb) {
      blocks.push({
        aFrom: offA[head + pa] as number,
        aTo: offA[head + toA] as number,
        bFrom: offB[head + pb] as number,
        bTo: offB[head + toB] as number,
      })
    }
  }
  for (const [x, y] of pairs) {
    flush(x, y)
    pa = x + 1
    pb = y + 1
  }
  flush(midA.length, midB.length)
  // まとまりごとに、文字の頭と尻の同じ所を除く。
  for (const bl of blocks) {
    const sa = before.slice(bl.aFrom, bl.aTo)
    const sb = after.slice(bl.bFrom, bl.bTo)
    const p = commonPrefix(sa, sb)
    const q = commonSuffix(sa.slice(p), sb.slice(p))
    bl.aFrom += p
    bl.bFrom += p
    bl.aTo -= q
    bl.bTo -= q
  }
  // まとまりの中を、字の単位で比べ直し、離れた変化を別の所に分ける（TP-3 のレビュー1往復めの2: 近い2か所を1つにまとめると、
  // 間の変わっていない字が「消える」と「入る」の両方に丸ごと出て、中の1字の違いが見つけにくい）。まとまりどうしもまとめない。
  const merged: Block[] = blocks.flatMap((bl) => refine(before, after, bl))
  const startsA = lineStarts(before)
  const startsB = lineStarts(after)
  const hunks: PageHunk[] = []
  let chars = 0
  for (const bl of merged) {
    const cb = contextBefore(before, bl.aFrom)
    const ca = contextAfter(before, bl.aTo)
    const hunk: PageHunk = {
      line: lineAt(bl.aFrom, startsA),
      lineAfter: lineAt(bl.bFrom, startsB),
      context_before: cb.text,
      removed: before.slice(bl.aFrom, bl.aTo),
      added: after.slice(bl.bFrom, bl.bTo),
      context_after: ca.text,
      ...(cb.clipped ? { clipped_before: true as const } : {}),
      ...(ca.clipped ? { clipped_after: true as const } : {}),
      ...(bl.coarse ? { coarse: true as const } : {}),
    }
    chars += hunk.context_before.length + hunk.removed.length + hunk.added.length + hunk.context_after.length
    hunks.push(hunk)
  }
  return { hunks, chars }
}
