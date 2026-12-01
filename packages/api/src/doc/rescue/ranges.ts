// Yjs の ID（client と clock）の「続いた範囲」に値を持たせる入れ物（T2a-3。SPEC v05 の条件 a）。
//
// 文字を救う対応表は、試作（T2a-0）では「1文字につき1行」だった。続いた番号の文字は、たいてい続いた番号の文字へ
// 対応するので、ここでは**範囲（始まり・長さ・値）にまとめて1つ**で持つ。保存の1行も、この1つ。
//   - 値は「範囲の途中から切り出せる」もの（`slice`）。例: 対応先の番号は、切り出した分だけずらす。
//   - 隣どうしで、つなげられる値なら、つなげる（`join`）。行の数が増えないように。
//   - 変わった範囲の始まりを覚え、`take()` で「書く行」と「消す行」を返す（保存は store.ts）。
// 範囲は client ごとに、clock の順に並べ、重ならない。

export interface RangeCodec<V> {
  /** 値の [off, off+len) の部分。 */
  slice(value: V, off: number, len: number): V
  /** a（長さ aLen）のすぐ後ろに b が続くとき、1つにした値。つなげられなければ null。 */
  join(a: V, aLen: number, b: V): V | null
}

export interface RangeEntry<V> {
  client: number
  clock: number
  len: number
  value: V
  /** 入れた順（古いものから捨てるため）。 */
  seq: number
}

/** 範囲の一部（`overlapping` が返す）。clock と len は、問い合わせと重なった部分。 */
export interface RangePiece<V> {
  client: number
  clock: number
  len: number
  /** 重なった部分だけに切り出した値。 */
  value: V
}

const key = (client: number, clock: number) => `${client}:${clock}`

export class IdRangeMap<V> {
  #byClient = new Map<number, RangeEntry<V>[]>()
  #dirty = new Set<string>()
  #size = 0
  #seq = 0

  constructor(private codec: RangeCodec<V>) {}

  /** 持っている ID の数（範囲の長さの合計）。 */
  get size(): number {
    return this.#size
  }

  /** 範囲の数（保存の行の数）。 */
  get count(): number {
    let n = 0
    for (const list of this.#byClient.values()) n += list.length
    return n
  }

  /** clock 以下で始まる、いちばん後ろの範囲の位置。無ければ -1。 */
  #floor(list: RangeEntry<V>[], clock: number): number {
    let lo = 0
    let hi = list.length - 1
    let out = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if ((list[mid] as RangeEntry<V>).clock <= clock) {
        out = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    return out
  }

  /** その ID を含む範囲と、範囲の中の位置。 */
  at(client: number, clock: number): { entry: RangeEntry<V>; off: number } | undefined {
    const list = this.#byClient.get(client)
    if (!list) return undefined
    const i = this.#floor(list, clock)
    const e = list[i]
    if (!e || clock >= e.clock + e.len) return undefined
    return { entry: e, off: clock - e.clock }
  }

  /** その ID の値（その1つに切り出したもの）。 */
  get(client: number, clock: number): V | undefined {
    const hit = this.at(client, clock)
    return hit ? this.codec.slice(hit.entry.value, hit.off, 1) : undefined
  }

  has(client: number, clock: number): boolean {
    return this.at(client, clock) !== undefined
  }

  /** [clock, clock+len) と重なる部分を、clock の順に返す（切り出した値つき）。 */
  overlapping(client: number, clock: number, len: number): RangePiece<V>[] {
    const list = this.#byClient.get(client)
    if (!list || len <= 0) return []
    const out: RangePiece<V>[] = []
    let i = Math.max(0, this.#floor(list, clock))
    const end = clock + len
    for (; i < list.length; i++) {
      const e = list[i] as RangeEntry<V>
      if (e.clock >= end) break
      const from = Math.max(clock, e.clock)
      const to = Math.min(end, e.clock + e.len)
      if (to <= from) continue
      out.push({ client, clock: from, len: to - from, value: this.codec.slice(e.value, from - e.clock, to - from) })
    }
    return out
  }

  /** 全部の範囲（写し。回しながら書き換えてよい）。 */
  entries(): RangeEntry<V>[] {
    const out: RangeEntry<V>[] = []
    for (const list of this.#byClient.values()) out.push(...list)
    return out
  }

  /** [clock, clock+len) を value にする（重なっていた分は上書き）。 */
  set(client: number, clock: number, len: number, value: V): void {
    if (len <= 0) return
    this.delete(client, clock, len)
    let list = this.#byClient.get(client)
    if (!list) {
      list = []
      this.#byClient.set(client, list)
    }
    let entry: RangeEntry<V> = { client, clock, len, value, seq: ++this.#seq }
    let i = this.#floor(list, clock) + 1
    // 前とつなげる。
    const prev = list[i - 1]
    if (prev && prev.clock + prev.len === clock) {
      const joined = this.codec.join(prev.value, prev.len, value)
      if (joined !== null) {
        prev.len += len
        prev.value = joined
        entry = prev
        i -= 1
        this.#dirty.add(key(client, prev.clock))
      }
    }
    if (entry !== list[i]) {
      list.splice(i, 0, entry)
      this.#dirty.add(key(client, clock))
    }
    // 後ろとつなげる。
    const next = list[i + 1]
    if (next && entry.clock + entry.len === next.clock) {
      const joined = this.codec.join(entry.value, entry.len, next.value)
      if (joined !== null) {
        entry.len += next.len
        entry.value = joined
        list.splice(i + 1, 1)
        this.#dirty.add(key(client, next.clock))
        this.#dirty.add(key(client, entry.clock))
      }
    }
    this.#size += len
  }

  /** [clock, clock+len) を外す（範囲の途中なら、切り分ける）。 */
  delete(client: number, clock: number, len: number): void {
    const list = this.#byClient.get(client)
    if (!list || len <= 0) return
    const end = clock + len
    let i = Math.max(0, this.#floor(list, clock))
    while (i < list.length) {
      const e = list[i] as RangeEntry<V>
      if (e.clock >= end) break
      const eEnd = e.clock + e.len
      if (eEnd <= clock) {
        i++
        continue
      }
      const from = Math.max(clock, e.clock)
      const to = Math.min(end, eEnd)
      this.#size -= to - from
      const right: RangeEntry<V> | null =
        to < eEnd
          ? { client, clock: to, len: eEnd - to, value: this.codec.slice(e.value, to - e.clock, eEnd - to), seq: e.seq }
          : null
      if (from > e.clock) {
        // 左を残す。
        e.value = this.codec.slice(e.value, 0, from - e.clock)
        e.len = from - e.clock
        this.#dirty.add(key(client, e.clock))
        if (right) {
          list.splice(i + 1, 0, right)
          this.#dirty.add(key(client, right.clock))
          i += 2
        } else i++
      } else {
        list.splice(i, 1)
        this.#dirty.add(key(client, e.clock))
        if (right) {
          list.splice(i, 0, right)
          this.#dirty.add(key(client, right.clock))
          i++
        }
      }
    }
    if (list.length === 0) this.#byClient.delete(client)
  }

  /** 入れた順でいちばん古い範囲を外す。無ければ false。 */
  evictOldest(): boolean {
    let oldest: RangeEntry<V> | null = null
    for (const list of this.#byClient.values()) {
      for (const e of list) if (!oldest || e.seq < oldest.seq) oldest = e
    }
    if (!oldest) return false
    this.delete(oldest.client, oldest.clock, oldest.len)
    return true
  }

  clear(): void {
    for (const e of this.entries()) this.#dirty.add(key(e.client, e.clock))
    this.#byClient.clear()
    this.#size = 0
  }

  /** 保存から読む（書いた扱いにしない）。範囲は重ならないこと。 */
  seed(client: number, clock: number, len: number, value: V, seq: number): void {
    let list = this.#byClient.get(client)
    if (!list) {
      list = []
      this.#byClient.set(client, list)
    }
    list.splice(this.#floor(list, clock) + 1, 0, { client, clock, len, value, seq })
    this.#size += len
    if (seq > this.#seq) this.#seq = seq
  }

  /** 変わった行: 今その始まりに範囲があれば「書く」、無ければ「消す」。覚えた変化は消す。 */
  take(): { set: RangeEntry<V>[]; del: { client: number; clock: number }[] } {
    const set: RangeEntry<V>[] = []
    const del: { client: number; clock: number }[] = []
    for (const k of this.#dirty) {
      const [c, k2] = k.split(':')
      const client = Number(c)
      const clock = Number(k2)
      const hit = this.at(client, clock)
      if (hit && hit.off === 0) set.push(hit.entry)
      else del.push({ client, clock })
    }
    this.#dirty.clear()
    return { set, del }
  }

  get dirty(): boolean {
    return this.#dirty.size > 0
  }
}
