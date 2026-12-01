// ブロックごとの「最後に変わった改訂番号」を追う（SPEC v04 6.1「エージェントの書き込みの照合」。T2a-3）。
//
// 人の編集は WebSocket から Yjs の更新として届き、改訂番号を持たない。だから部屋は、文書に更新が当たるたび
// （afterTransaction）に:
//   1. 変わった Yjs の型から親をたどって、いちばん上の階のブロックを見つける
//   2. そのブロックと、その中の「ID で指せる単位」（リストの項目、表のセル）の中身のハッシュを取り直し、前と違えば
//      「変わった」とする
//   3. 本文の根そのものが変わったとき（ブロックが増えた・減った・動いた）は、ID の並びを取り直す
// 変わった ID は「まだ番号の無い変化」として控え、部屋が、更新を保存する取引の中で `stamp(rev)` を呼んで、その
// 取引の改訂番号を書く（room/store.ts の block_ver。追記と同じ取引）。
// ハッシュで比べるので、「Yjs の型は作り直されたが、中身は同じ」（並べ替えなど）は、変わったことにしない。
//
// ID は、全部のタブを通して1つに限る。同じ ID を持つ型が2つ以上あれば duplicates に入れる（先に知っていた方を
// 「元」とし、番号はそちらだけを追う。後から現れた方は、部屋が ID を付け直す）。ID が無いものは missing に数える。
//
// ブロック・単位が「消されて、同じ ID で入れ直された」とき（種類の変更、並べ替え）は、onRecreate で知らせる。
// このとき、古い型の中身は、まだ読める（Yjs が中身を片づけるのは、この後）。文字を救う仕組み（doc/rescue）が使う。
//
// 元にしたもの: 試作B（doc-agent-edit/src/core/tracker.ts）。変えた所: 番号を自分で持たず、部屋の改訂番号を
// 使う（`stamp`）。保存してある番号は block_ver から読み込む（`load`）。
import { BODY_PREFIX, docModel, hash53 } from '@app/editor'
import type * as Y from 'yjs'

export interface BlockState {
  /** 最後に変わった改訂番号。 */
  ver: number
  hash: string
  tab: string
  deleted: boolean
  /** 単位（項目・セル）なら、それが入っているブロックの ID。ブロックなら null。 */
  top: string | null
}

/** block_ver に書く1行。 */
export interface BlockVersionRow {
  id: string
  ver: number
  hash: string
  deleted: boolean
}

// biome-ignore lint/suspicious/noExplicitAny: Yjs の型の親子は、種類を問わずに辿る
type AnyType = Y.AbstractType<any>

export interface Recreated {
  id: string
  tab: string
  /** 消された古い型（中身は、まだ読める）。 */
  old: AnyType
  now: AnyType
  transaction: Y.Transaction
}

interface Info {
  id: string | null
  hash: string
  tab: string
  /** 単位なら、入っているブロックの型。 */
  top: AnyType | null
}

export class BlockTracker {
  readonly blocks = new Map<string, BlockState>()
  /** ブロック・単位が、消されて同じ ID で入れ直されたときに知らせる。 */
  onRecreate: ((r: Recreated) => void) | null = null
  /** この更新は、部屋が作ったもの（エージェントの書き込み、手当て、読み込み）か。人の編集の時刻を数えないため。 */
  isRoomOrigin: (origin: unknown) => boolean = () => false
  /** 同じ ID を持つ型が2つ以上ある ID。指されたら断る。部屋が付け直す。 */
  readonly duplicates = new Set<string>()
  /** 人（部屋の外）の編集で最後に変わった時刻（ミリ秒）。メモリーの中だけ（休眠で消えてよい）。 */
  readonly humanChangedAt = new Map<string, number>()

  #doc: Y.Doc
  #now: () => number
  #info = new Map<AnyType, Info>()
  /** ID → その ID を持つ、生きている型（先頭が「元」）。 */
  #holders = new Map<string, AnyType[]>()
  /** タブ → いちばん上の階のブロックの型。 */
  #tops = new Map<string, Set<AnyType>>()
  /** ブロックの型 → その中の単位の型。 */
  #unitsOf = new Map<AnyType, Set<AnyType>>()
  #missing = new Set<AnyType>()
  #rootNames = new WeakMap<AnyType, string | null>()
  /** 変わったが、まだ番号を書いていない ID（次の `stamp` で、その取引の番号になる）。 */
  #dirty = new Set<string>()
  /** 番号は決まっているが、まだ保存していない行（読み込みの照らし合わせで見つけたもの）。 */
  #unsaved = new Set<string>()
  #handler: (tr: Y.Transaction) => void

  constructor(doc: Y.Doc, now: () => number = () => Date.now()) {
    this.#doc = doc
    this.#now = now
    this.#handler = (tr) => this.#afterTransaction(tr)
    doc.on('afterTransaction', this.#handler)
  }

  destroy(): void {
    this.#doc.off('afterTransaction', this.#handler)
  }

  /**
   * 保存してあった番号を読み、文書の全部を見て合わせる。読み込みの後、最初の書き込みの前に1度だけ呼ぶ。
   * 覚えていたハッシュと違う（または、覚えていない）ブロックは、`rev`（今の改訂番号）で変わったことにする
   * （保存の前の版で追っていなかった変化。照合は安全側＝断る側に倒れる）。
   */
  load(rows: Iterable<BlockVersionRow>, rev: number): void {
    this.blocks.clear()
    for (const r of rows) this.blocks.set(r.id, { ver: r.ver, hash: r.hash, tab: '', deleted: r.deleted, top: null })
    const pass = new Pass(null)
    for (const [name] of this.#doc.share) {
      if (!name.startsWith(BODY_PREFIX)) continue
      this.#scanTab(name.slice(BODY_PREFIX.length), null, pass)
    }
    const changed = this.#settle(pass, true)
    // 文書のどこにも無いのに「生きている」と覚えていた ID は、消えたことにする。
    for (const [id, st] of this.blocks) {
      if (!st.deleted && !this.#holders.has(id)) {
        st.deleted = true
        changed.add(id)
      }
    }
    for (const id of changed) {
      const st = this.blocks.get(id)
      if (!st) continue
      st.ver = rev
      this.#unsaved.add(id)
    }
  }

  /**
   * 今の取引の改訂番号 `rev` を、変わった ID に書く。保存する行を返す（部屋が block_ver に、同じ取引で書く）。
   * 照らし合わせで見つけた、まだ保存していない行も返す（番号は、見つけたときのまま）。
   */
  stamp(rev: number): BlockVersionRow[] {
    const out: BlockVersionRow[] = []
    for (const id of this.#dirty) {
      const st = this.blocks.get(id)
      if (!st) continue
      st.ver = rev
      this.#unsaved.delete(id)
      out.push({ id, ver: rev, hash: st.hash, deleted: st.deleted })
    }
    for (const id of this.#unsaved) {
      const st = this.blocks.get(id)
      if (st) out.push({ id, ver: st.ver, hash: st.hash, deleted: st.deleted })
    }
    this.#dirty.clear()
    this.#unsaved.clear()
    return out
  }

  /** まだ番号の無い変化があるか（文書が変わったのに、番号を書いていない）。 */
  get hasDirty(): boolean {
    return this.#dirty.size > 0
  }

  state(id: string): BlockState | undefined {
    return this.blocks.get(id)
  }

  /** ID が無いブロック・単位の数。 */
  get missingIds(): number {
    return this.#missing.size
  }

  get needsRepair(): boolean {
    return this.duplicates.size > 0 || this.#missing.size > 0
  }

  /** その ID の「元」の型（先に知っていた方）。 */
  original(id: string): AnyType | null {
    return this.#holders.get(id)?.[0] ?? null
  }

  // ---- 中身 ---------------------------------------------------------------

  #fingerprint(type: AnyType): string {
    return hash53(JSON.stringify(docModel.toNode(type as Y.XmlElement)))
  }

  #rootName(root: AnyType): string | null {
    let name = this.#rootNames.get(root)
    if (name) return name
    name = null
    for (const [key, type] of this.#doc.share) {
      if (type === root) {
        name = key
        break
      }
    }
    this.#rootNames.set(root, name)
    return name
  }

  #afterTransaction(tr: Y.Transaction): void {
    if (tr.changed.size === 0) return
    // タブ（本文の根）ごとに、触られたブロックと、根そのものが変わったかを集める。根は名前で覚える（先に届いた根は
    // まだ型が決まっていない仮の物で、あとで本物の型に作り替えられ、物としては同じでなくなるため）。
    const touched = new Map<string, Set<AnyType>>()
    const structural = new Set<string>()
    for (const type of tr.changed.keys()) {
      let top: AnyType | null = null
      let cur: AnyType = type as AnyType
      while (cur._item !== null) {
        top = cur
        cur = cur._item.parent as AnyType
      }
      const name = this.#rootName(cur)
      if (!name?.startsWith(BODY_PREFIX)) continue
      const tab = name.slice(BODY_PREFIX.length)
      if (top === null) structural.add(tab)
      else {
        let set = touched.get(tab)
        if (!set) {
          set = new Set()
          touched.set(tab, set)
        }
        set.add(top)
      }
    }
    if (touched.size === 0 && structural.size === 0) return

    const pass = new Pass(tr)
    for (const tab of new Set([...touched.keys(), ...structural])) {
      const set = touched.get(tab) ?? new Set<AnyType>()
      if (structural.has(tab)) {
        this.#scanTab(tab, set, pass)
        continue
      }
      for (const block of set) {
        if (block._item === null || block._item.deleted) continue
        this.#visitBlock(tab, block, pass)
      }
    }
    const changed = this.#settle(pass, false)
    if (changed.size === 0) return
    const human = !this.isRoomOrigin(tr.origin)
    const now = this.#now()
    for (const id of changed) {
      this.#dirty.add(id)
      if (human) this.humanChangedAt.set(id, now)
    }
  }

  /** タブの下を全部見る。touched が null なら、全部のハッシュを取り直す。 */
  #scanTab(tab: string, touched: Set<AnyType> | null, pass: Pass): void {
    const known = this.#tops.get(tab) ?? new Set<AnyType>()
    const now = new Set<AnyType>()
    // 更新で先に届いた根は、まだ型が決まっていない仮の物なので、本文の形（Y.XmlFragment）として取り直す（名前は
    // もう文書にあるので、新しい根は作らない）。
    const blocks = docModel.blocks(docModel.root(this.#doc, tab))
    for (const block of blocks) {
      now.add(block)
      if (touched === null || !this.#info.has(block) || touched.has(block)) this.#visitBlock(tab, block, pass)
    }
    for (const block of known) if (!now.has(block)) this.#dropBlock(block, pass)
    this.#tops.set(tab, now)
  }

  /** ブロック1つと、その中の単位のハッシュを取り直す。 */
  #visitBlock(tab: string, block: AnyType, pass: Pass): void {
    let tops = this.#tops.get(tab)
    if (!tops) {
      tops = new Set()
      this.#tops.set(tab, tops)
    }
    tops.add(block)
    this.#note(block, docModel.blockId(block as Y.XmlElement), tab, null, pass)
    const before = this.#unitsOf.get(block) ?? new Set<AnyType>()
    const now = new Set<AnyType>()
    for (const u of docModel.units(block as Y.XmlElement)) {
      now.add(u.unit)
      this.#note(u.unit, u.id, tab, block, pass)
    }
    for (const unit of before) if (!now.has(unit)) this.#forget(unit, pass)
    if (now.size) this.#unitsOf.set(block, now)
    else this.#unitsOf.delete(block)
  }

  #dropBlock(block: AnyType, pass: Pass): void {
    for (const unit of this.#unitsOf.get(block) ?? []) this.#forget(unit, pass)
    this.#unitsOf.delete(block)
    this.#forget(block, pass)
  }

  /** 型1つの、今の ID とハッシュを覚える。 */
  #note(type: AnyType, id: string | null, tab: string, top: AnyType | null, pass: Pass): void {
    const before = this.#info.get(type)
    if (before?.id && before.id !== id) this.#release(before.id, type, pass, false)
    this.#info.set(type, { id, hash: this.#fingerprint(type), tab, top })
    if (!id) {
      this.#missing.add(type)
      return
    }
    this.#missing.delete(type)
    let holders = this.#holders.get(id)
    if (!holders) {
      holders = []
      this.#holders.set(id, holders)
    }
    if (!holders.includes(type)) {
      holders.push(type)
      pass.added.set(id, type)
    }
    pass.affected.add(id)
  }

  /** 型が文書から無くなった。 */
  #forget(type: AnyType, pass: Pass): void {
    const info = this.#info.get(type)
    this.#info.delete(type)
    this.#missing.delete(type)
    if (info?.id) this.#release(info.id, type, pass, true)
  }

  #release(id: string, type: AnyType, pass: Pass, gone: boolean): void {
    const holders = this.#holders.get(id)
    if (!holders) return
    const i = holders.indexOf(type)
    if (i < 0) return
    holders.splice(i, 1)
    if (holders.length === 0) this.#holders.delete(id)
    if (gone && i === 0) pass.removed.set(id, type)
    pass.affected.add(id)
  }

  /** 集めた変化から、「変わった ID」を決める。loading なら、場所（タブ・親）を埋めるだけの直しは変化に数えない。 */
  #settle(pass: Pass, loading: boolean): Set<string> {
    const changed = new Set<string>()
    for (const id of pass.affected) {
      const holders = this.#holders.get(id)
      if (!holders || holders.length === 0) {
        this.duplicates.delete(id)
        const st = this.blocks.get(id)
        if (st && !st.deleted) {
          st.deleted = true
          changed.add(id)
        }
        continue
      }
      if (holders.length > 1) this.duplicates.add(id)
      else this.duplicates.delete(id)
      // 番号は「元」（先に知っていた型）だけを追う。
      const first = holders[0] as AnyType
      const info = this.#info.get(first) as Info
      const top = info.top ? (this.#info.get(info.top)?.id ?? null) : null
      const st = this.blocks.get(id)
      const moved = st !== undefined && (st.tab !== info.tab || st.top !== top)
      if (!st || st.deleted || st.hash !== info.hash || (moved && !loading)) {
        this.blocks.set(id, { ver: st?.ver ?? 0, hash: info.hash, tab: info.tab, deleted: false, top })
        changed.add(id)
      } else if (moved) {
        st.tab = info.tab
        st.top = top
      }
      const old = pass.removed.get(id)
      const now = pass.added.get(id)
      if (old && now && now === first && pass.tr) {
        this.onRecreate?.({ id, tab: info.tab, old, now, transaction: pass.tr })
      }
    }
    return changed
  }
}

/** 1回の更新（または照らし合わせ）のあいだに集める変化。 */
class Pass {
  readonly affected = new Set<string>()
  /** この回で、新しくその ID を持った型。 */
  readonly added = new Map<string, AnyType>()
  /** この回で、文書から無くなった「元」の型。 */
  readonly removed = new Map<string, AnyType>()
  constructor(readonly tr: Y.Transaction | null) {}
}
