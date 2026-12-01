// 「入れ直し」の行き違いから、人の文字を救う（SPEC v04 8.2、v05 の条件 a。T2a-3）。
//
// Yjs では、要素の種類（段落・見出し）は変えられないので、種類を変えるときは、古い要素を消して、新しい要素を同じ ID で
// 入れる。人が、その更新を受け取る前に古い要素の中に打った文字は、消えた要素の中に届くので、消える（人どうしでも同じ）。
//
// 手当て:
//   1. 入れ直しが起きた時（追跡の onRecreate。その取引の中）、古い要素の文字の Yjs の ID と、新しい要素の中の「対応する
//      場所」の対応表を作って、しばらく（既定 60秒）覚える。**表は範囲にまとめて、部屋の SQLite に置く**（立て直しを
//      またいでも救える。T2a-0 の判定 (1)）。
//   2. そのあとに届いた人の更新の中に、「古い文字の隣に入れる」文字があれば、対応する場所に、部屋が同じ文字を入れる。
//      **救うのは、次の3つを全部みたす文字だけ**: (a) 部屋にとって新しい（その更新を当てる前の部屋が持っていなかった ID）、
//      (b) まだ救っていない（救った文字の ID を覚えておき、2度は入れない）、(c) その更新の中で、打った人が自分で消していない。
//   3. 対応表に無く、入った先がもう消えている「新しい」文字は、「消えた文字」（text.lost）として記録する。
// **消すことは、一切しない**（試作B の3回目のレビューで、この形に絞った）。人が行き違いで消した古い文字は、新しい要素に
// 残る（記録だけ: delete_not_moved）。
//
// 限り（変わらない）: 書式の変更と、文字以外（画像など）は移さない。新しい要素に文字の入れ物が無いとき（区切り線に変えた
// など）は、移せない。期限を過ぎた文字は救わない。送った更新が部屋に届く前に入れ直しを受け取ってつなぎ直した場合は、
// 部屋に文字が届かないので救えない。
//
// 元にしたもの: 試作B（doc-agent-edit/src/core/rescue.ts）と T2a-0 の SQLite 版（spike-t2a-0 の
// editor-t2a0/src/core/rescue.ts、rescue-store.ts）。変えた所: 1文字1行 → 範囲。`epoch` は保存せず、読み込みで
// 行の最大から決める（人の更新ごとに行を書かない）。表の書き込みは呼ぶ側の取引の中（`flush`）。
import * as Y from 'yjs'

/** Yjs の delete set の形（型が公開されていないので、使う所だけを写す）。 */
type DsLike = { clients: Map<number, { clock: number; len: number }[]> }
import type { Recreated } from '../ops/tracker'
import { IdRangeMap, type RangeCodec } from './ranges'
import type { RescueStore } from './store'

// biome-ignore lint/suspicious/noExplicitAny: Yjs の型の親子は、種類を問わずに辿る
type AnyType = Y.AbstractType<any>

/** 古い文字の範囲の行き先。 */
interface Forward {
  /** shift: 行き先も続いた番号（範囲の始まりの行き先が tclient・tclock）。fixed: 範囲の全部が pos の場所へ。 */
  mode: 'shift' | 'fixed'
  tclient: number
  tclock: number
  /** fixed の行き先（Yjs の相対位置の JSON の文字）。 */
  pos: string | null
  /** 古い要素（入れ直しで消された入れ物）の ID。届いた更新がこれを消していれば、送り主は入れ直しを知っている。 */
  root: string | null
  /** 古い文字（範囲の分）。人が後から打って救った文字は null。 */
  chars: string | null
  block: string
  expires: number
  /** 覚えた時の「回」。同じ回の更新（入れ直しそのものを運んできた更新）には使わない。 */
  epoch: number
}

/** 1つの ID の行き先（範囲から切り出したもの）。 */
interface Resolved {
  after: Y.RelativePosition
  before: Y.RelativePosition
  /** 対応する文字そのもの（続けて入れ直されたときの、つなぎ替えに使う）。ぴったりの相手が無ければ null。 */
  twin: Y.ID | null
  root: string | null
  ch: string | null
  block: string
  expires: number
  epoch: number
}

const forwardCodec: RangeCodec<Forward> = {
  slice: (v, off, len) => ({
    ...v,
    tclock: v.mode === 'shift' ? v.tclock + off : v.tclock,
    chars: v.chars === null ? null : v.chars.slice(off, off + len),
  }),
  join: (a, aLen, b) => {
    if (a.mode !== b.mode || a.root !== b.root || a.block !== b.block) return null
    if (a.expires !== b.expires || a.epoch !== b.epoch || (a.chars === null) !== (b.chars === null)) return null
    if (a.mode === 'shift' && (a.tclient !== b.tclient || a.tclock + aLen !== b.tclock)) return null
    if (a.mode === 'fixed' && a.pos !== b.pos) return null
    return { ...a, chars: a.chars === null ? null : a.chars + (b.chars as string) }
  },
}

const expiresCodec: RangeCodec<number> = {
  slice: (v) => v,
  join: (a, _aLen, b) => (a === b ? a : null),
}

const flagCodec: RangeCodec<true> = { slice: () => true, join: () => true }

export interface RescueEvent {
  /** text.rescued: 新しいブロックへ移した。text.lost: 救えずに消えた。delete_not_moved: 人が行き違いで消した文字（残した）。 */
  type: 'text.rescued' | 'text.lost' | 'delete_not_moved'
  /** 入れ直されたブロック・単位の ID（分かるとき）。 */
  block: string | null
  text: string
}

interface Char {
  id: Y.ID
  ch: string
  text: Y.XmlText
  /** その Y.XmlText の中での位置（生きている物だけを数えた番号）。 */
  index: number
}

const key = (id: Y.ID) => `${id.client}:${id.clock}`
const idFromKey = (k: string | null): Y.ID | null => {
  if (!k) return null
  const [c, k2] = k.split(':')
  return Y.createID(Number(c), Number(k2))
}
const posJson = (p: Y.RelativePosition) => JSON.stringify(Y.relativePositionToJSON(p))
const posOf = (json: string) => Y.createRelativePositionFromJSON(JSON.parse(json))
const itemPos = (client: number, clock: number, assoc: number) =>
  Y.createRelativePositionFromJSON({ item: { client, clock }, assoc })

function commonEnds(a: string, b: string): { prefix: number; suffix: number } {
  const max = Math.min(a.length, b.length)
  let prefix = 0
  while (prefix < max && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++
  let suffix = 0
  while (suffix < max - prefix && a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)) suffix++
  return { prefix, suffix }
}

/**
 * 型の下の文字を、文書の順に集める。alive は「その物を数に入れるか」。古い要素では「この取引で消された物」（＝直前まで
 * 生きていた物）を、新しい要素では「生きている物」を集める。
 */
function collect(type: AnyType, alive: (item: Y.Item) => boolean, chars: Char[], texts: Y.XmlText[]): void {
  const isText = type instanceof Y.XmlText
  if (isText) texts.push(type)
  let index = 0
  for (let item = type._start as Y.Item | null; item !== null; item = item.right as Y.Item | null) {
    if (!item.countable || !alive(item)) continue
    const content = item.content
    if (content instanceof Y.ContentString && isText) {
      for (let k = 0; k < content.str.length; k++) {
        chars.push({
          id: Y.createID(item.id.client, item.id.clock + k),
          ch: content.str[k] as string,
          text: type as Y.XmlText,
          index: index + k,
        })
      }
    } else if (content instanceof Y.ContentType) {
      collect(content.type as AnyType, alive, chars, texts)
    }
    index += item.length
  }
}

function inDeleted(type: AnyType): boolean {
  let cur: AnyType | null = type
  while (cur?._item) {
    if (cur._item.deleted) return true
    cur = cur._item.parent as AnyType
  }
  return false
}

/** 覚えておく文字の数の上限（対応表）。超えたら、古い物から捨てる。 */
export const MAX_RESCUE_ENTRIES = 50_000
/** 順番が入れ替わって先に届いた文字を、待たせておく数の上限。 */
const MAX_WAITING = 500

/** 文書が今持っている、クライアントごとの「次の番号」（状態ベクトル）の写し。 */
export function snapshotState(doc: Y.Doc): Map<number, number> {
  const out = new Map<number, number>()
  for (const [client, structs] of doc.store.clients as Map<number, { id: Y.ID; length: number }[]>) {
    const last = structs[structs.length - 1]
    if (last) out.set(client, last.id.clock + last.length)
  }
  return out
}

interface Waiting {
  id: Y.ID
  str: string
  origin: Y.ID | null
  rightOrigin: Y.ID | null
  parent: Y.ID | null
  /** 文字ごとに、打った人が自分で消したか。 */
  dropped: boolean[]
  expires: number
}

interface TextForward {
  start: string
  block: string
  expires: number
  epoch: number
}

export interface PlanResult {
  /** 部屋が入れる更新（救う文字）。無ければ null。 */
  update: Uint8Array | null
  events: RescueEvent[]
}

export class Rescuer {
  #chars = new IdRangeMap<Forward>(forwardCodec)
  #texts = new Map<string, TextForward>()
  #textsDirty = new Set<string>()
  /** もう救った文字の ID（2度は入れない）。値は、忘れてよい時刻。 */
  #done = new IdRangeMap<number>(expiresCodec)
  /** 「消されなかった」と1度記録した文字（何度も記録しない）。 */
  #noted = new IdRangeMap<true>(flagCodec)
  #waitingList: Waiting[] = []
  #waitingDirty = false
  #epoch = 0
  #pendingForward: {
    idKey: Y.ID
    pos: number
    live: boolean
    block: string | null
    type: Y.XmlText
    expires: number
    epoch: number
  }[] = []

  constructor(
    /** 救う時間（ミリ秒）。0 で切る（消えた文字を見つけて記録する所は動く）。 */
    readonly ttlMs = 60_000,
    private now: () => number = () => Date.now(),
    /** 対応表を置く部屋の SQLite。無ければメモリーの中だけ。 */
    private store: RescueStore | null = null,
  ) {
    if (store) this.#load(store)
  }

  get #waiting(): Waiting[] {
    return this.#waitingList
  }
  set #waiting(v: Waiting[]) {
    this.#waitingList = v
    this.#waitingDirty = true
  }

  /** 覚えている文字の数（対応表と入れ物）。 */
  get size(): number {
    return this.#chars.size + this.#texts.size
  }

  /** 対応表の範囲の数（保存の行）。 */
  get ranges(): number {
    return this.#chars.count
  }

  #load(store: RescueStore): void {
    const rows = store.load()
    let epoch = 0
    for (const r of rows.chars) {
      this.#chars.seed(
        r.client,
        r.clock,
        r.len,
        {
          mode: r.mode === 1 ? 'fixed' : 'shift',
          tclient: r.tclient ?? 0,
          tclock: r.tclock ?? 0,
          pos: r.pos,
          root: r.root,
          chars: r.chars,
          block: r.block,
          expires: r.expires,
          epoch: r.epoch,
        },
        r.seq,
      )
      if (r.epoch > epoch) epoch = r.epoch
    }
    for (const r of rows.texts) {
      this.#texts.set(`${r.client}:${r.clock}`, { start: r.start, block: r.block, expires: r.expires, epoch: r.epoch })
      if (r.epoch > epoch) epoch = r.epoch
    }
    for (const r of rows.done) this.#done.seed(r.client, r.clock, r.len, r.expires, r.seq)
    for (const r of rows.noted) this.#noted.seed(r.client, r.clock, r.len, true, r.seq)
    if (rows.waiting) {
      try {
        const id = (a: unknown) => (Array.isArray(a) ? Y.createID(Number(a[0]), Number(a[1])) : null)
        this.#waitingList = (JSON.parse(rows.waiting) as Record<string, unknown>[]).map((w) => ({
          id: id(w.id) as Y.ID,
          str: String(w.str),
          origin: id(w.origin),
          rightOrigin: id(w.rightOrigin),
          parent: id(w.parent),
          dropped: (w.dropped as boolean[]) ?? [],
          expires: Number(w.expires),
        }))
      } catch {
        this.#waitingList = []
      }
    }
    // 読み込んだ対応は、どれも「前の回」のもの。回の数は、保存した行の最大より先へ進める。
    this.#epoch = epoch + 1
  }

  /**
   * 変わった所だけを、部屋の SQLite に書く。**呼ぶ側が、部屋の取引の中で呼ぶ**（`register` は入れ直しの取引の中から
   * 自分で呼ぶ。`plan` の分は、救う更新を保存する取引の中で、部屋が呼ぶ）。何も変わっていなければ、何も書かない。
   */
  flush(): void {
    const store = this.store
    if (!store) return
    const c = this.#chars.take()
    const d = this.#done.take()
    const n = this.#noted.take()
    const textsSet: { client: number; clock: number; start: string; block: string; expires: number; epoch: number }[] =
      []
    const textsDel: { client: number; clock: number }[] = []
    for (const k of this.#textsDirty) {
      const id = idFromKey(k) as Y.ID
      const t = this.#texts.get(k)
      if (t) textsSet.push({ client: id.client, clock: id.clock, ...t })
      else textsDel.push({ client: id.client, clock: id.clock })
    }
    this.#textsDirty.clear()
    let waiting: string | undefined
    if (this.#waitingDirty) {
      this.#waitingDirty = false
      const arr = (id: Y.ID | null) => (id ? [id.client, id.clock] : null)
      waiting = JSON.stringify(
        this.#waitingList.map((w) => ({
          id: arr(w.id),
          str: w.str,
          origin: arr(w.origin),
          rightOrigin: arr(w.rightOrigin),
          parent: arr(w.parent),
          dropped: w.dropped,
          expires: w.expires,
        })),
      )
    }
    const nothing =
      !c.set.length &&
      !c.del.length &&
      !d.set.length &&
      !d.del.length &&
      !n.set.length &&
      !n.del.length &&
      !textsSet.length &&
      !textsDel.length &&
      waiting === undefined
    if (nothing) return
    store.write({
      charsSet: c.set.map((e) => ({
        client: e.client,
        clock: e.clock,
        len: e.len,
        mode: e.value.mode === 'fixed' ? 1 : 0,
        tclient: e.value.mode === 'shift' ? e.value.tclient : null,
        tclock: e.value.mode === 'shift' ? e.value.tclock : null,
        pos: e.value.pos,
        root: e.value.root,
        chars: e.value.chars,
        block: e.value.block,
        expires: e.value.expires,
        epoch: e.value.epoch,
        seq: e.seq,
      })),
      charsDel: c.del,
      textsSet,
      textsDel,
      doneSet: d.set.map((e) => ({ client: e.client, clock: e.clock, len: e.len, expires: e.value, seq: e.seq })),
      doneDel: d.del,
      notedSet: n.set.map((e) => ({ client: e.client, clock: e.clock, len: e.len, seq: e.seq })),
      notedDel: n.del,
      waiting,
    })
  }

  /** 書いていない変化があるか。 */
  get dirty(): boolean {
    return this.#chars.dirty || this.#done.dirty || this.#noted.dirty || this.#textsDirty.size > 0 || this.#waitingDirty
  }

  /**
   * 人の更新を文書に当てる前に呼ぶ。この後に覚える対応は、この更新そのものには使わない（入れ直しを運んできた更新の中の
   * 文字を、自分自身の対応で動かさないように）。保存しない（読み込みで、行の最大から決め直す）。
   */
  begin(): void {
    this.#epoch++
  }

  /** 1つの ID の行き先。 */
  #resolve(client: number, clock: number, minEpoch: number | null): Resolved | undefined {
    const hit = this.#chars.at(client, clock)
    if (!hit) return undefined
    const v = hit.entry.value
    if (minEpoch !== null && v.epoch >= minEpoch) return undefined
    const off = hit.off
    const ch = v.chars === null ? null : (v.chars[off] ?? null)
    if (v.mode === 'shift') {
      const tclock = v.tclock + off
      return {
        after: itemPos(v.tclient, tclock, -1),
        before: itemPos(v.tclient, tclock, 0),
        twin: Y.createID(v.tclient, tclock),
        root: v.root,
        ch,
        block: v.block,
        expires: v.expires,
        epoch: v.epoch,
      }
    }
    const p = posOf(v.pos as string)
    return { after: p, before: p, twin: null, root: v.root, ch, block: v.block, expires: v.expires, epoch: v.epoch }
  }

  /** 入れ直しを覚える。追跡の onRecreate から、その取引の中で呼ぶ（古い要素の中身が、まだ読めるうちに）。 */
  register(r: Recreated): void {
    if (this.ttlMs <= 0) return // 救う仕組みを切ってある。
    try {
      this.#register(r)
    } finally {
      this.flush()
    }
  }

  #register(r: Recreated): void {
    this.#prune()
    const tr = r.transaction
    const oldChars: Char[] = []
    const oldTexts: Y.XmlText[] = []
    collect(r.old, (item) => !item.deleted || Y.isDeleted(tr.deleteSet, item.id), oldChars, oldTexts)
    const newChars: Char[] = []
    const newTexts: Y.XmlText[] = []
    collect(r.now, (item) => !item.deleted, newChars, newTexts)
    const firstNew = newTexts[0]
    if (!firstNew) return // 文字の入れ物が無い（区切り線など）。移す先が無い。
    const expires = this.now() + this.ttlMs
    const root = r.old._item ? key(r.old._item.id) : null
    const oldStr = oldChars.map((c) => c.ch).join('')
    const newStr = newChars.map((c) => c.ch).join('')
    const { prefix, suffix } = commonEnds(oldStr, newStr)
    const start = posJson(Y.createRelativePositionFromTypeIndex(firstNew, 0, -1))

    // 対応を、続いた範囲にまとめて作る（古い ID も行き先も続いていれば1つ）。
    const made = new IdRangeMap<Forward>(forwardCodec)
    oldChars.forEach((c, i) => {
      let j: number
      let exact = true
      if (i < prefix) j = i
      else if (i >= oldStr.length - suffix) j = i - oldStr.length + newStr.length
      else {
        // 書き換えられた部分の中の文字: 新しい方の、書き換えた部分の終わりに寄せる。
        j = newStr.length - suffix - 1
        exact = false
      }
      const twin = j >= 0 ? newChars[j] : undefined
      const base = { root, chars: c.ch, block: r.id, expires, epoch: this.#epoch }
      const value: Forward =
        twin && exact
          ? { mode: 'shift', tclient: twin.id.client, tclock: twin.id.clock, pos: null, ...base }
          : {
              mode: 'fixed',
              tclient: 0,
              tclock: 0,
              pos: twin ? posJson(itemPos(twin.id.client, twin.id.clock, -1)) : start,
              ...base,
            }
      made.set(c.id.client, c.id.clock, 1, value)
    })
    // 前に覚えた対応の行き先が、今回消された文字なら、今回の行き先につなぎ替える（続けて2回入れ直されたとき）。
    for (const e of this.#chars.entries()) {
      // 下の set が範囲を切り分けても、ここで読んだ値で計算する。
      const { client, clock, len, value } = e
      if (value.mode !== 'shift') continue
      for (const piece of made.overlapping(value.tclient, value.tclock, len)) {
        const off = piece.clock - value.tclock
        const f = forwardCodec.slice(value, off, piece.len)
        this.#chars.set(client, clock + off, piece.len, {
          ...piece.value,
          chars: f.chars,
          root: f.root,
          expires: Math.max(f.expires, piece.value.expires),
          epoch: f.epoch,
        })
      }
    }
    for (const e of made.entries()) this.#chars.set(e.client, e.clock, e.len, e.value)
    oldTexts.forEach((t, n) => {
      if (!t._item) return
      const target = newTexts[Math.min(n, newTexts.length - 1)] as Y.XmlText
      const k = key(t._item.id)
      this.#texts.set(k, {
        start: posJson(Y.createRelativePositionFromTypeIndex(target, 0, -1)),
        block: r.id,
        expires,
        epoch: this.#epoch,
      })
      this.#textsDirty.add(k)
    })
    // 上限を超えたら、古い物から捨てる。
    while (this.#chars.size > MAX_RESCUE_ENTRIES && this.#chars.evictOldest()) {}
  }

  #prune(): void {
    const now = this.now()
    for (const e of this.#chars.entries()) if (e.value.expires <= now) this.#chars.delete(e.client, e.clock, e.len)
    for (const [k, f] of this.#texts) {
      if (f.expires <= now) {
        this.#texts.delete(k)
        this.#textsDirty.add(k)
      }
    }
    for (const e of this.#done.entries()) if (e.value <= now) this.#done.delete(e.client, e.clock, e.len)
    if (this.#waitingList.some((w) => w.expires <= now))
      this.#waiting = this.#waitingList.filter((w) => w.expires > now)
    if (this.#chars.size === 0 && this.#noted.size) this.#noted.clear()
  }

  /**
   * 届いた人の更新（もう文書に当ててある）を見て、救う文字があれば、その分の更新を作る。before は、その更新を当てる前に
   * 部屋が持っていた分（`snapshotState`）。これより前の番号の文字は、新しくない。文書の写しの上で作るので、返した
   * 更新を当てるのは、呼んだ側（部屋）。**表の変化は書かない**（部屋が、救う更新を保存する取引の中で `flush` を呼ぶ）。
   */
  plan(doc: Y.Doc, update: Uint8Array, before: Map<number, number>): PlanResult {
    const events: RescueEvent[] = []
    this.#prune()
    let decoded: { structs: unknown[]; ds: DsLike }
    try {
      decoded = Y.decodeUpdate(update) as unknown as { structs: unknown[]; ds: DsLike }
    } catch {
      return { update: null, events }
    }
    const inDs = (id: Y.ID) => Y.isDeleted(decoded.ds, id)
    // この更新より前に覚えた対応だけを使う。
    const epoch = this.#epoch
    const charOf = (id: Y.ID) => this.#resolve(id.client, id.clock, epoch)
    const textOf = (id: Y.ID) => {
      const f = this.#texts.get(key(id))
      return f && f.epoch < epoch ? f : undefined
    }
    const done = (client: number, clock: number) => this.#done.has(client, clock)
    const expires = this.now() + Math.max(this.ttlMs, 1)
    // 順番が入れ替わって先に届いた文字を待たせておく時間（救う仕組みを切ってあっても、待つ）。
    const waitUntil = this.now() + Math.max(this.ttlMs, 60_000)

    // この更新の中の文字のうち、「部屋にとって新しい」物だけを取り出す。つなぎ直しの同期や、同じ更新の送り直しで
    // 届いた「もう持っている文字」は、ここで落ちる。
    const fresh: Waiting[] = []
    for (const s of decoded.structs) {
      if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentString)) continue
      const str = s.content.str
      const known = before.get(s.id.client) ?? 0
      const skip = Math.max(0, known - s.id.clock) // 先頭の何文字かは、もう持っている。
      if (skip >= str.length) continue
      const dropped: boolean[] = []
      for (let k = skip; k < str.length; k++) dropped.push(inDs(Y.createID(s.id.client, s.id.clock + k)))
      fresh.push({
        id: Y.createID(s.id.client, s.id.clock + skip),
        str: str.slice(skip),
        // 途中から始まるときは、「1つ前の文字」が左の隣。
        origin: skip > 0 ? Y.createID(s.id.client, s.id.clock + skip - 1) : s.origin,
        rightOrigin: s.rightOrigin,
        parent: s.parent instanceof Y.ID ? s.parent : null,
        dropped,
        expires: waitUntil,
      })
    }
    if (fresh.length === 0 && this.#waitingList.length === 0 && this.#chars.size === 0) return { update: null, events }

    // 1. 救う文字を決める。相手（左の隣）がこの回のうちに決まる物は、続けて決める。
    type Hit = { w: Waiting; at: Y.RelativePosition | null; block: string | null }
    const hits: Hit[] = []
    const chained = new IdRangeMap<true>(flagCodec) // この回で救うことにした文字（続きの文字が、これを頼りにする）。
    const lostNow: Waiting[] = []
    let queue = [...this.#waitingList, ...fresh]
    if (this.#waitingList.length) this.#waiting = []
    for (let progress = true; progress; ) {
      progress = false
      const rest: Waiting[] = []
      for (const w of queue) {
        // 全部の文字が、もう救ってある（か、この回で救うことにしてある）→ 何もしない（同じ更新が、待たせてある分と
        // 重なって届いたときに、2度数えないため）。
        let allDone = true
        for (let k = 0; k < w.str.length; k++) {
          const c = w.id.clock + k
          if (!done(w.id.client, c) && !chained.has(w.id.client, c)) {
            allDone = false
            break
          }
        }
        if (allDone) {
          progress = true
          continue
        }
        const o = w.origin ? charOf(w.origin) : undefined
        const r = w.rightOrigin ? charOf(w.rightOrigin) : undefined
        const p = w.parent ? textOf(w.parent) : undefined
        let hit: Hit | null = null
        if (o) hit = { w, at: o.after, block: o.block }
        else if (w.origin && chained.has(w.origin.client, w.origin.clock)) hit = { w, at: null, block: null }
        else if (r) hit = { w, at: r.before, block: r.block }
        else if (p) hit = { w, at: posOf(p.start), block: p.block }
        if (hit) {
          hits.push(hit)
          chained.set(w.id.client, w.id.clock, w.str.length, true)
          progress = true
        } else rest.push(w)
      }
      queue = rest
    }
    // 残り: まだ部屋の文書に入っていない物（先に届くはずの更新を待っている物）は、待たせて、次の回にもう1度見る。
    // 入っているのに対応が無い物は、ふつうの文字（下で、消えていないかだけを見る）。
    for (const w of queue) {
      let integrated = true
      try {
        Y.getItem(doc.store, Y.createID(w.id.client, w.id.clock + w.str.length - 1))
      } catch {
        integrated = false
      }
      if (!integrated && this.#waitingList.length < MAX_WAITING) this.#waiting = [...this.#waitingList, w]
      else lostNow.push(w)
    }

    // 救えない新しい文字のうち、入った先がもう消えているものを記録する。
    for (const w of lostNow) {
      let lost = ''
      for (let k = 0; k < w.str.length; k++) {
        if (w.dropped[k]) continue // 打った人が、自分で消した文字。
        let struct: unknown
        try {
          struct = Y.getItem(doc.store, Y.createID(w.id.client, w.id.clock + k))
        } catch {
          continue // まだ当てられていない（先の編集を待っている）。
        }
        if (struct instanceof Y.GC || (struct as Y.Item).deleted) lost += w.str[k]
      }
      if (lost) events.push({ type: 'text.lost', block: null, text: lost })
    }

    // 人が行き違いで消した「古い文字」: 新しいブロックの文字は消さない。消さなかったことだけを記録する。送り主が入れ直し
    // そのものを知っている（古い入れ物も消してある）ときは、ただの「知っている」印なので、記録もしない。
    if (this.#chars.size) {
      const kept = new Map<string, string>()
      for (const [client, ranges] of decoded.ds.clients) {
        for (const range of ranges) {
          for (const piece of this.#chars.overlapping(client, range.clock, range.len)) {
            const v = piece.value
            if (v.chars === null || v.epoch >= epoch) continue
            const rootId = idFromKey(v.root)
            if (rootId && inDs(rootId)) continue
            for (let k = 0; k < piece.len; k++) {
              const c = piece.clock + k
              if (this.#noted.has(client, c)) continue
              this.#noted.set(client, c, 1, true)
              kept.set(v.block, (kept.get(v.block) ?? '') + (v.chars[k] ?? ''))
            }
          }
        }
      }
      for (const [block, text] of kept) events.push({ type: 'delete_not_moved', block, text })
    }

    if (hits.length === 0) return { update: null, events }

    // 2. 写しの上で、対応する場所に入れる（入れるだけ。何も消さない）。
    const scratch = new Y.Doc({ gc: false })
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc))
    const updates: Uint8Array[] = []
    scratch.on('update', (u: Uint8Array) => updates.push(u))
    scratch.transact(() => {
      for (const hit of hits) {
        const w = hit.w
        const left = w.origin ? this.#resolve(w.origin.client, w.origin.clock, null) : undefined
        const at = hit.at ?? left?.after ?? null
        const block = hit.block ?? left?.block ?? null
        const abs = at ? Y.createAbsolutePositionFromRelativePosition(at, scratch) : null
        const usable = !!abs && abs.type instanceof Y.XmlText && !inDeleted(abs.type)
        let kept = ''
        let n = 0
        for (let k = 0; k < w.str.length; k++) {
          const id = Y.createID(w.id.client, w.id.clock + k)
          const live = !w.dropped[k] && !done(id.client, id.clock)
          if (live) kept += w.str[k]
          if (!usable) continue
          // 入れた文字を対応表に足す（続けて打った文字が、つながるように）。打った人が自分で消した文字は、場所だけを
          // 覚える。もう救ってある文字の対応は、書き換えない。
          if (done(id.client, id.clock)) continue
          const pos = (abs as Y.AbsolutePosition).index + n + (live ? 1 : 0)
          this.#pendingForward.push({
            idKey: id,
            pos,
            live,
            block,
            type: (abs as Y.AbsolutePosition).type as Y.XmlText,
            expires,
            epoch,
          })
          if (live) n++
        }
        if (!usable) {
          if (kept) events.push({ type: 'text.lost', block, text: kept })
          continue
        }
        const target = (abs as Y.AbsolutePosition).type as Y.XmlText
        if (kept) {
          target.insert((abs as Y.AbsolutePosition).index, kept)
          events.push({ type: 'text.rescued', block, text: kept })
        }
        // 文字を入れた後で、行き先を作る（入れた文字そのものを指すように）。
        for (const f of this.#pendingForward.splice(0)) {
          const after = Y.createRelativePositionFromTypeIndex(f.type, f.pos, -1)
          const base = {
            root: null,
            chars: null,
            block: f.block ?? '',
            expires: f.expires,
            // 続きの文字（この回の後ろの物、次の回の物）が頼れるように、1つ前の回として覚える。
            epoch: f.epoch - 1,
          }
          const value: Forward =
            f.live && after.item
              ? { mode: 'shift', tclient: after.item.client, tclock: after.item.clock, pos: null, ...base }
              : { mode: 'fixed', tclient: 0, tclock: 0, pos: posJson(after), ...base }
          this.#chars.set(f.idKey.client, f.idKey.clock, 1, value)
          this.#done.set(f.idKey.client, f.idKey.clock, 1, f.expires)
        }
      }
    })
    scratch.destroy()
    return { update: updates.length ? Y.mergeUpdates(updates) : null, events }
  }
}
