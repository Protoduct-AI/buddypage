// 「軽くする」（世代替え。TC-2。SPEC v07 6.5）の、画面の当て直しの共通の所。
//
// 部屋が文書を入れ替えると、つながっていた画面は 4409 で閉じられる。画面は手元の文書を新しい世代の文書に取り替え、
// **部屋がまだ受け取っていない自分の変更**を、種類ごとの単位（シートはセル、ボードは要素）で、新しい文書に書き直す。
//
// どれが「まだ受け取っていない」かの決め方:
//   - 自分の取引ごとに、触った単位のキーと、取引の後の自分の時刻（クライアント番号の clock）を覚える（`RebaseJournal`）。
//     消すだけの取引（項目を足さない）は、時刻が進まないので、その時の時刻を覚えて「消すだけ」と印を付ける。
//   - 部屋が「ここまで受け取った」と分かったら（つないだ時の状態ベクトル、配り返された自分の更新）、その分を忘れる。
//   - 入れ替えの時、部屋は前の世代の状態ベクトルから、自分の番号の時刻 R を答える。R より後の分が未送信:
//     項目を足した取引は「取引の後の時刻 > R」、消すだけの取引は「その時の時刻 ≥ R」（後の項目が届いていれば、同じ接続で
//     先に送った消すだけの取引も届いている）。R が分からなければ、覚えている分の全部（部屋が受け取ったと分かっていない分）。
//   - 当て直すのは、そのキーの**手元の今の値**。新しい文書の値と同じなら書かない。同じキーへの、ほかの人の同時の書き込みとは、
//     ふつうの同時の書き込みと同じく、片方が勝つ（後に書いた手元が勝つ）。
// キーの意味と、書き方は、種類ごとの所（board/rebase.ts、sheet/rebase.ts、slides/rebase.ts）。
import * as Y from 'yjs'

/** Yjs の型（親子をたどるだけなので、中身の型は問わない）。 */
// biome-ignore lint/suspicious/noExplicitAny: Yjs の型の親子をたどるだけ（Y.Map・Y.Array・Y.XmlFragment のどれも入る）
export type YType = Y.AbstractType<any>

/** 当て直しの結果（画面の知らせに使う）。 */
export interface RebaseResult {
  /** 新しい世代に書き直した単位の数。 */
  reapplied: number
  /** 当て直せずに捨てた変更の数（行・列の出し入れ、もう無い行のセル、など）。 */
  dropped: number
  /** 捨てた変更のうち、見せられる文字（スライドの欄の文など）。 */
  droppedText?: string
}

/** 種類ごとの所。 */
export interface RebaseAdapter {
  /** この取引で、自分が触った単位のキー（足した項目と、消した項目の両方から）。 */
  touched(tr: Y.Transaction): Iterable<string>
  /** 古い世代の手元 `from` の、キー `keys` の今の値を、新しい世代の `to` に書く（1つの取引で、`origin` を付けて）。 */
  apply(from: Y.Doc, to: Y.Doc, keys: readonly string[], origin: unknown): RebaseResult
}

/** 当て直しの書き込みの印（Yjs の origin）。 */
export const REBASE_ORIGIN = Symbol('rebase')

interface Entry {
  /** 取引の後の、自分の時刻。 */
  clock: number
  /** 項目を足した取引か（false は消すだけ）。 */
  structs: boolean
}

/** 覚えるキーの数の上限（越えたら、新しい分を覚え続け、古い分から忘れる。忘れた分は当て直さない）。 */
export const JOURNAL_MAX_KEYS = 100_000

/**
 * 自分の取引で触った単位を覚える。`isRemote` は、部屋から届いた更新の取引か（当てただけの取引は覚えない）。
 */
export class RebaseJournal {
  readonly #doc: Y.Doc
  readonly #adapter: RebaseAdapter
  readonly #isRemote: (origin: unknown) => boolean
  readonly #entries = new Map<string, Entry>()
  readonly #listener: (tr: Y.Transaction) => void

  constructor(doc: Y.Doc, adapter: RebaseAdapter, isRemote: (origin: unknown) => boolean) {
    this.#doc = doc
    this.#adapter = adapter
    this.#isRemote = isRemote
    this.#listener = (tr) => this.#note(tr)
    doc.on('afterTransaction', this.#listener)
  }

  #note(tr: Y.Transaction): void {
    if (!tr.local || this.#isRemote(tr.origin)) return
    const me = this.#doc.clientID
    const before = tr.beforeState.get(me) ?? 0
    const after = tr.afterState.get(me) ?? 0
    let keys: Iterable<string>
    try {
      keys = this.#adapter.touched(tr)
    } catch {
      return
    }
    for (const key of keys) {
      this.#entries.delete(key) // 新しい分を後ろへ（古い順に忘れるため）
      this.#entries.set(key, { clock: after, structs: after > before })
    }
    if (this.#entries.size > JOURNAL_MAX_KEYS) {
      for (const key of this.#entries.keys()) {
        this.#entries.delete(key)
        if (this.#entries.size <= JOURNAL_MAX_KEYS) break
      }
    }
  }

  /** 部屋が、自分の項目を `clock` より前まで持っている（その分を忘れる）。 */
  acknowledge(clock: number): void {
    for (const [key, e] of this.#entries) {
      if (e.structs ? e.clock <= clock : e.clock < clock) this.#entries.delete(key)
    }
  }

  /** 未送信のキー（覚えた順）。`received` は、前の世代の部屋が持っていた自分の時刻（分からなければ undefined）。 */
  unsent(received?: number): string[] {
    const out: string[] = []
    for (const [key, e] of this.#entries) {
      if (received === undefined || (e.structs ? e.clock > received : e.clock >= received)) out.push(key)
    }
    return out
  }

  get size(): number {
    return this.#entries.size
  }

  stop(): void {
    this.#doc.off('afterTransaction', this.#listener)
  }
}

/**
 * この取引で足された項目と、消された項目（どちらも Yjs の `Item`）。足された項目は、取引の前後の状態の差から、消された
 * 項目は取引の消す印から拾う（`afterTransaction` は、Yjs が片づけ（GC）をする前に呼ばれるので、消された項目の中身も読める）。
 */
export function changedItems(tr: Y.Transaction): { added: Y.Item[]; deleted: Y.Item[] } {
  const added: Y.Item[] = []
  const deleted: Y.Item[] = []
  const store = tr.doc.store
  for (const [client, after] of tr.afterState) {
    const before = tr.beforeState.get(client) ?? 0
    if (after <= before) continue
    const structs = store.clients.get(client) ?? []
    for (let i = structs.length - 1; i >= 0; i--) {
      const s = structs[i]!
      if (s.id.clock + s.length <= before) break
      if (s instanceof Y.Item) added.push(s)
    }
  }
  Y.iterateDeletedStructs(tr, tr.deleteSet, (s) => {
    if (s instanceof Y.Item) deleted.push(s)
  })
  return { added, deleted }
}

/** 項目が `ContentAny` なら、その中の `{ key }` の形の値のキー（`@app/ykv` の配列の項目）。 */
export function entryKeys(item: Y.Item): string[] {
  if (!(item.content instanceof Y.ContentAny)) return []
  const out: string[] = []
  for (const e of item.content.arr as unknown[]) {
    if (e !== null && typeof e === 'object' && typeof (e as { key?: unknown }).key === 'string')
      out.push((e as { key: string }).key)
  }
  return out
}

/** 項目の親の型（親がまだ分からない項目は null）。 */
export function parentOf(item: Y.Item): YType | null {
  return item.parent instanceof Y.AbstractType ? (item.parent as YType) : null
}

/** 型が、文書の根（`doc.share`）なら、その名前。 */
export function rootName(doc: Y.Doc, type: YType | null): string | null {
  if (!type || type._item !== null) return null
  for (const [name, t] of doc.share) if (t === type) return name
  return null
}

/** 型の、親のマップでの名前（`parentSub`）と、親の型。根なら null。 */
export function placeOf(type: YType): { sub: string | null; parent: YType | null } | null {
  const item = type._item
  if (!item) return null
  return { sub: item.parentSub, parent: parentOf(item) }
}

/** 値が同じか（JSON として）。 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  return stable(a) === stable(b)
}

function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([p], [q]) => (p < q ? -1 : 1)))
      : x,
  )
}
