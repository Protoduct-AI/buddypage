// ボードのつなぎ: Excalidraw の場面と、部屋の Yjs の文書（`@app/board` の持ち方 = `@app/ykv` の配列）の間（SPEC v06 2.4・
// 3a 章 R4・R14）。自作（y-excalidraw は使わない。試作C）。ここは Excalidraw の型にも DOM にも頼らない。画面の側
// （scene.ts）が、Excalidraw の API を `SceneApi` の形で渡す（テストは偽の場面で回す）。
//
// 持つもの: `#known` = 要素ごとの「場面と文書がそろっている値」（最後に書いた値か、最後に当てた相手の値）。
//
// 決まり（2.4 の全部）:
//   1. タブの間の同期は切る（つなぎ口 `createRoomProvider` の `disableBc`。ここではしない）。
//   2. 手元 → 文書: Excalidraw が変えた要素（`version` と `versionNonce` の印が `#known` と違う）だけを書く。
//      1回の書き込みは `putElements`（1つの取引）。ドラッグ・大きさ変え・回転・線を引く・文字を打つ最中は、
//      **200 ms に1回まで＋最後に1回**（R14 の A）。
//   3. 文書 → 手元: 相手の変更は、勝つ値が変わったキーだけ（`boardKv(doc).observe`）。Excalidraw の `restoreElements` で
//      整えてから場面に入れ、整えた後の値を `#known` にする（整えただけの変更は、書き戻さない）。場面に入れるときは
//      「元に戻す」の履歴に入れない（場面の側が captureUpdate: NEVER で渡す）。
//   4. 直している最中の要素（`SceneApi.busy`）は、相手の値で上書きしない。相手の値は預かり（`#pending`）、直し終わったとき
//      に、**手元が `#known` から変わっていなければ相手の値を当てる**。変わっていれば手元がまるごと勝つ（書く）。手元の古い
//      値で、相手の変更を巻き戻さない（レビューの「中くらい」の5。試作では直していなかった）。
//      付箋（箱と中の文字）は1組で決める: 組のどれかを手元が変えていたら、組の全部を手元の値で書く（位置がずれない）。
//   5. 空の文字（打ち始め）、作ってすぐ消した要素、部屋が断る要素は送らない。断られる種類（埋め込み・画像など）は場面から
//      消し、知らせる。危ないリンクは外して送る。ほかの決まりに合わない要素は、そろっている値に戻す。
//   6. 画面は片づけ（消すだけの書き込み）をしない（`@app/ykv` の決まり。片づけは部屋と次に書く人）。
//   4b. 直している最中の要素に届いた相手の書き込みは、**勝ち負け・消えたかを問わず**預かる（T3a-5b。SPEC v06 R18）。部屋は
//      負けた書き込みを消す片づけを同じ1通で配るので、`observe`（勝つ値の変化）だけでは、手元が勝った回の相手の直しが
//      見えない。`@app/ykv` の `watchAdded` で、その取引で足された値（消えたものも）を読む。預かるのは、直している間に届いた
//      自分以外の書き込みのうち、**配列の並びでいちばん後ろのもの**（自分が書いていなければ、全員の画面で勝っていた値）。
//      手を離したとき、預かりと手元を合わせて1回書く（`#moveMerge`）。預かりが部屋の勝つ値でなければ（手元が勝っていた）、
//      手元が手を離す前に変わっていなくても書く（でないと、部屋は手元の古い値のまま）。相手が消していたら、生き返らせない。
//   7. 部屋に断られたら、つなぎ口が手元の文書を捨てて新しい文書をくれる。画面は前のつなぎを捨て、新しい文書が部屋と
//      そろってから `attach()` する。attach は場面を文書の中身で**まるごと置き換え**、履歴も消す（断られた変更を、
//      場面から送り直さない。R4 の a）。
import {
  type BoardElement,
  boardKv,
  byIndex,
  checkElement,
  type ElementProblem,
  isElementLike,
  putElements,
  readElements,
  settleBoundTexts,
} from '@app/board'
import type * as Y from 'yjs'

type Kv = ReturnType<typeof boardKv>
type KVListener = Parameters<Kv['observe']>[0]
type KVChanges = Parameters<KVListener>[0]
type AddedWatch = ReturnType<Kv['watchAdded']>
type AddedEntry = Parameters<Parameters<Kv['watchAdded']>[1]>[0][number]
const NONE: ReadonlySet<string> = new Set()
/** 要素ごとに覚える、手元の書き込みの数（`#baseOf`）。 */
const WROTE_KEEP = 64

/** 場面の要素（Excalidraw の要素を、素の JSON として見る）。 */
export type SceneElement = BoardElement

/** つなぎが場面に頼むこと（scene.ts が Excalidraw で作る）。 */
export interface SceneApi {
  /** 場面の要素の全部（消した印も）。 */
  elements(): readonly SceneElement[]
  /** 要素を差し替える。「元に戻す」の履歴に入れない。 */
  replace(elements: readonly SceneElement[]): void
  /** 手元で今まさに直している要素の ID（文字を打つ・引く・大きさを変える・回す・線の点を動かす。組の相手も含める）。 */
  busy(): ReadonlySet<string>
  /** 書き込みを間引く操作の最中か（ドラッグ・大きさ変え・回転・描いている最中・文字を打っている最中）。 */
  interacting(): boolean
  /** 相手から来た要素を、場面に入れる前に整える（Excalidraw の restoreElements）。入れられなければ null。 */
  normalize(element: SceneElement): SceneElement | null
  /** 「元に戻す」の履歴を消す。 */
  clearHistory(): void
  /** 利用者に知らせる（送れなかった要素があった）。 */
  notice?(kind: BoardNotice): void
}

export type BoardNotice = 'unsupported' | 'invalid' | 'link-removed'

export interface BindingOptions {
  /** 今、書いてよいか（編集の役割で、部屋が書いてよいと言っている）。 */
  canWrite(): boolean
  /** 間引きの間（ms）。既定 200（R14 の A）。 */
  throttleMs?: number
  /** テストだけ: 時計とタイマー。 */
  now?(): number
  setTimer?(run: () => void, ms: number): unknown
  clearTimer?(handle: unknown): void
}

/** 書き込みを間引く間（R14 の A。SPEC v06 3a 章）。 */
export const WRITE_THROTTLE_MS = 200

/** 部屋に入れない種類（場面から消す）。`checkElement` の理由で見分ける。 */
const UNSUPPORTED: ReadonlySet<ElementProblem['reason']> = new Set(['forbidden_type', 'unknown_type'])

const sig = (el: { version: unknown; versionNonce: unknown }) => `${el.version}:${el.versionNonce}`

/** 線の点の数を丸める桁（0.01 px。見た目は変わらず、長い手書きでも要素1つの大きさの上限に収まりやすい）。 */
const round2 = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : n)

function randomNonce(): number {
  const a = new Uint32Array(1)
  crypto.getRandomValues(a)
  return a[0]! & 0x7fffffff
}

/** 送る形: 素の JSON に写し、点を丸める（場面の要素は変えない）。 */
function prepare(el: SceneElement): SceneElement {
  const copy = JSON.parse(JSON.stringify(el)) as SceneElement
  if (Array.isArray(copy.points)) copy.points = copy.points.map((p) => p.map(round2) as [number, number])
  if (Array.isArray(copy.pressures)) copy.pressures = (copy.pressures as unknown[]).map(round2)
  return copy
}

/**
 * 値の写し。**Excalidraw は場面の要素を、その場で書き換える**（同じオブジェクトの version を上げる）ので、`#known` に
 * 場面の要素そのものを持つと、手元の変更が見えなくなる（T3a-5 のブラウザーのテストで見つけた）。
 */
const clone = (el: SceneElement): SceneElement => JSON.parse(JSON.stringify(el)) as SceneElement

const isEmptyText = (el: SceneElement) => el.type === 'text' && (typeof el.text !== 'string' || el.text.trim() === '')

/** 付箋などの組の相手（箱 ↔ 中の文字）。 */
function partnersOf(el: SceneElement): string[] {
  const out: string[] = []
  if (typeof el.containerId === 'string') out.push(el.containerId)
  if (Array.isArray(el.boundElements))
    for (const b of el.boundElements) if (b && b.type === 'text' && typeof b.id === 'string') out.push(b.id)
  return out
}

/** 比べるときに見ない項目（Excalidraw が変えるたびに替わる印）。 */
const META = new Set(['version', 'versionNonce', 'updated'])
/**
 * 動かす・回す項目（付箋の箱と文字を手元の値でそろえる理由になる変更）。大きさ（width・height）は入れない: 文字を打つと
 * 文字と箱の大きさが変わるが、それで相手の動かしを消さない（レビュー2回目）。
 */
const MOVE = new Set(['x', 'y', 'angle'])

/** 空の値（無い・null・空の並び）を1つの形にする（Excalidraw は、整えた値と手元の値で書き方が違う。例 boundElements の null と []）。 */
const canon = (v: unknown) => (v === undefined || v === null || (Array.isArray(v) && v.length === 0) ? null : v)

/** 2つの値で違う項目（印を除く。空の値の書き方の違いは数えない）。 */
function diffKeys(a: SceneElement, b: SceneElement): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].filter((k) => !META.has(k) && JSON.stringify(canon(a[k])) !== JSON.stringify(canon(b[k])))
}

/**
 * 形の項目のまとまり（位置・大きさ・向き・線の点）。手を離したときの合わせ（`#moveMerge`）で、手元が変えたまとまりは手元の
 * 値、相手だけが変えた項目は相手の値にする。位置の x と y は1つのまとまり（まざらない）。
 */
const UNITS: Readonly<Record<string, readonly string[]>> = {
  pos: ['x', 'y'],
  size: ['width', 'height'],
  angle: ['angle'],
  points: ['points'],
}
const GEOM = new Set(Object.values(UNITS).flat())
const unitSig = (el: SceneElement, unit: string) =>
  `${unit}|${JSON.stringify(UNITS[unit]!.map((f) => canon((el as Record<string, unknown>)[f])))}`

/** 置き直しで変える項目（文字の位置と向き、箱の結びつけの一覧）。 */
const PLACED = ['x', 'y', 'angle', 'boundElements'] as const

/**
 * 付箋の文字の位置（と向き）を、箱から求めて場面に置く（表示だけ。書き戻さない。版の印も変えないので、つなぎは手元の変更と
 * みなさない）。保存の値は信用しない（T3b-7c。`@app/board` の `settleBoundTexts`。部屋の読む口・`board_read`・配置の計算と
 * 同じ求め方）。同じ要素への同時の書き込みは片方がまるごと勝つので（v06 2.1）、箱と文字の勝つ値が別の書き込みになると、
 * 部屋の文字の値は箱の外に残る。全員が同じ計算をするので、画面どうしは同じになる。次にだれかがその付箋を書くと、求めた位置が
 * 書かれる（Excalidraw は、箱か文字を変えると、文字を箱の中に置き直してから知らせる）。直している最中の要素（`busy`）は置き直さない。変えたら true。
 */
function placeBoundTexts(
  elements: Map<string, SceneElement>,
  busy: ReadonlySet<string>,
  stored: (id: string) => unknown,
  known: Map<string, SceneElement>,
): boolean {
  // 置く元は、部屋の保存の値の位置（場面の値と版の印が同じとき）。前に置き直した位置からは求めない: 箱が後で消えたときなどに、
  // 画面ごとに前の置き直しが残って、画面どうしがずれないように（表示は、いつも「部屋の値から求めた形」）。
  const base = new Map(elements)
  for (const [id, el] of elements) {
    if (el.type !== 'text' || typeof el.containerId !== 'string' || busy.has(id)) continue
    const r = stored(id)
    if (!isElementLike(r) || sig(r) !== sig(el)) continue
    if (r.x !== el.x || r.y !== el.y || r.angle !== el.angle) base.set(id, { ...el, x: r.x, y: r.y, angle: r.angle })
  }
  const list = [...base.values()]
  const settled = settleBoundTexts(list, { skip: busy })
  let changed = false
  settled.forEach((el) => {
    const now = elements.get(el.id)
    if (!now || now === el) return
    const same = PLACED.every((f) => JSON.stringify(canon(el[f])) === JSON.stringify(canon(now[f])))
    if (!same) {
      elements.set(el.id, el)
      changed = true
    }
    // そろっている値（`#known`）にも、置いた位置と結びつけを入れる（レビュー1回目の軽の試し）。入れないと、手元が次にその付箋を
    // 直して書いたとき、置き直しただけの位置の違いを、合わせ（`#moveMerge`）が「相手が文字を動かした」と取り違え、相手の直しと
    // ぶつかったとみなして消す。
    const k = known.get(el.id)
    if (k && sig(k) === sig(el) && PLACED.some((f) => JSON.stringify(canon(el[f])) !== JSON.stringify(canon(k[f])))) {
      const next = { ...k } as Record<string, unknown>
      for (const f of PLACED) next[f] = el[f] === undefined ? undefined : JSON.parse(JSON.stringify(el[f]))
      known.set(el.id, next as SceneElement)
    }
  })
  return changed
}
export class BoardBinding {
  readonly doc: Y.Doc
  readonly #scene: SceneApi
  readonly #opts: BindingOptions
  readonly #throttle: number
  readonly #known = new Map<string, SceneElement>()
  /** 直している最中に届いた相手の値（null = 生きた値が無くなった）。 */
  readonly #pending = new Map<string, SceneElement | null>()
  /**
   * 直している最中（ドラッグなど）に、手元が書いた形（位置・大きさ・向き・点。`unitSig`）と、直し始めの形。相手の値の形が
   * この中にあれば、相手はそのまとまりを変えていない（手元の前の値を見ていただけ）と分かる（`#moveMerge`）。直し終わったら捨てる。
   */
  readonly #moves = new Map<string, Set<string>>()
  /** 直している最中に、最初に書いたときの「そろっている値」（直し始めの値。合わせの比べの元）。直し終わったら捨てる。 */
  readonly #start = new Map<string, SceneElement>()
  /** 直している最中に届いた、自分以外の書き込みのうち、並びでいちばん後ろの項目（T3a-5b）。直し終わったら捨てる。 */
  readonly #peer = new Map<string, Y.ID>()
  /**
   * 預かった相手の値の「元」（相手が書いたときに見ていた値。3方向の合わせの元。レビュー1回目の重1）。相手の書き込みと同じ
   * 取引で消えた項目のうち、手元が前に書いた項目（`#wrote`）でいちばん新しいものの値。見つからなければ、手元の記録の
   * いちばん古い書き込みの前の値（相手は、手元の記録のどれも見ていない）。
   */
  readonly #peerBase = new Map<string, SceneElement | null>()
  /**
   * 覚えている書き込みを、古い方から捨てたことがある要素（SPEC v06 R22 の案A）。捨てたことがあると、相手の値が覚えている
   * どれにも合わないとき、相手が見ていた値は分からない（捨てた書き込みか、それより前を見ていたかもしれない）。そのときは
   * 合わせず、手元がまるごと勝つ。印を消すのは、つないだとき（attach）だけ（覚えている書き込みは残るので、途中で消すと、
   * 捨てた後の記録を「全部ある」と取り違える）。
   */
  readonly #dropped = new Set<string>()
  /** 手元が書いた項目（要素ごとに、新しい方から {@link WROTE_KEEP} 個まで。項目の ID、書く前の値、書いた値）。 */
  readonly #wrote = new Map<string, { item: Y.ID; before: SceneElement | undefined; after: SceneElement }[]>()
  readonly #watch: AddedWatch
  #attached = false
  /** 前の `#write` のときの、直している要素（ID を並べた印）。変わったら、場面の付箋の文字を置き直す（T3b-7c）。 */
  #lastBusy = ''
  #destroyed = false
  #lastWrite = Number.NEGATIVE_INFINITY
  #timer: unknown = null
  readonly #onRemote = (changes: KVChanges, tr: Y.Transaction) => this.#applyRemote(changes, tr)
  /** 数えるだけ（テストと計測）: Yjs への書き込み（取引）の数、当てた相手の要素の数。 */
  readonly stats = { writes: 0, applied: 0, deferred: 0, dropped: 0 }

  constructor(doc: Y.Doc, scene: SceneApi, opts: BindingOptions) {
    this.doc = doc
    this.#scene = scene
    this.#opts = opts
    this.#throttle = opts.throttleMs ?? WRITE_THROTTLE_MS
    const kv = boardKv(doc)
    // 見張りを先に（同じ取引で、見張りの知らせは observe の知らせより先に来る）。
    this.#watch = kv.watchAdded(
      (tr) => (tr.origin === this || !this.#attached || this.#destroyed ? NONE : this.#scene.busy()),
      (added, tr) => this.#onAdded(added, tr),
    )
    kv.observe(this.#onRemote)
  }

  get attached(): boolean {
    return this.#attached
  }

  /**
   * 文書が部屋とそろった: 場面を文書の中身でまるごと置き換え、履歴を消す。それまでは読みも書きもしない。
   * `carry`（部屋の世代替え。TC-2）: 新しい世代の文書は、手元の変更を当て直した後の中身。そのうえで、場面にあって新しい文書に
   * まだ無い生きた要素（入れ替えの間に描き終えて、まだ書けていなかったもの）は、場面に残して書く。
   */
  attach(opts: { carry?: boolean } = {}): void {
    if (this.#destroyed) return
    const carried = opts.carry
      ? this.#scene.elements().filter((e) => !e.isDeleted && boardKv(this.doc).get(e.id) === undefined)
      : []
    this.#known.clear()
    this.#pending.clear()
    this.#peer.clear()
    this.#peerBase.clear()
    this.#wrote.clear()
    this.#dropped.clear()
    this.#moves.clear()
    this.#start.clear()
    const next: SceneElement[] = []
    for (const raw of readElements(this.doc, { includeDeleted: true })) {
      const el = this.#accept(raw.id, raw)
      if (!el) continue
      this.#known.set(el.id, clone(el))
      next.push(el)
    }
    this.#attached = true
    const all = new Map(next.map((e) => [e.id, e] as const))
    for (const el of carried) all.set(el.id, el)
    placeBoundTexts(all, new Set(), (id) => boardKv(this.doc).get(id), this.#known)
    this.#replaceScene([...all.values()].sort(byIndex))
    this.#scene.clearHistory()
    // 残した要素は、そろっている値（`#known`）に無いので、手元の変更として書く。
    if (carried.length > 0) this.#write()
  }

  /**
   * 場面を差し替える。Excalidraw は差し替えの中で、並びの印（`index`）が重なった・順に合わない要素の印を付け直し、その場で
   * 版を上げる（`updateScene` の `syncInvalidIndices`）。2人がほぼ同時に足すと、両方の要素が同じ印になる（遅れがあると、
   * 相手の要素が届く前に、自分の要素に同じ印を付ける）。付け直しは手元の人の直しではないので、書かない: 差し替えの前に部屋と
   * そろっていた要素は、付け直した後の値を、そろっている値（`#known`）にする（TF-2）。書くと、相手の要素を、相手が見ていない
   * 版で書き戻し、相手の同時の消す・直すを打ち消す（取り消して消したはずの四角が、部屋で生き返った）。印が重なったままでも、
   * 並べ方（`byIndex`。同じ印は ID の順）は全員で同じなので、画面どうしの重なりの順は同じになる。
   */
  #replaceScene(list: SceneElement[]): void {
    const before = new Map(list.map((e) => [e.id, sig(e)] as const))
    this.#scene.replace(list)
    for (const el of this.#scene.elements()) {
      const was = before.get(el.id)
      if (was === undefined || was === sig(el)) continue
      const known = this.#known.get(el.id)
      if (known && sig(known) === was) this.#known.set(el.id, clone(el))
    }
  }

  /** Excalidraw の onChange から呼ぶ（場面か appState が変わるたび）。 */
  localChanged(): void {
    if (!this.#attached || this.#destroyed) return
    if (this.#scene.interacting()) {
      const now = this.#now()
      const wait = this.#lastWrite + this.#throttle - now
      if (wait <= 0) {
        this.#cancelTimer()
        this.#write()
      } else if (this.#timer === null) {
        this.#timer = (this.#opts.setTimer ?? ((run, ms) => setTimeout(run, ms)))(() => {
          this.#timer = null
          if (!this.#destroyed && this.#attached) this.#write()
        }, wait)
      }
      return
    }
    this.#cancelTimer()
    this.#write()
  }

  /**
   * `flush`（部屋の世代替え。TC-2）: 間引きで待っている書き込みを、捨てる前に書く（前の世代の文書へ。つなぎ口が、しばらく
   * 新しい世代へ回す）。手元を捨てて取り直すときは、書かない（断られた変更を送り直さない）。
   */
  destroy(opts: { flush?: boolean } = {}): void {
    if (this.#destroyed) return
    if (opts.flush && this.#attached && this.#timer !== null) {
      this.#cancelTimer()
      this.#write()
    }
    this.#destroyed = true
    this.#cancelTimer()
    this.#watch.stop()
    boardKv(this.doc).unobserve(this.#onRemote)
  }

  #now(): number {
    return this.#opts.now ? this.#opts.now() : performance.now()
  }

  #cancelTimer(): void {
    if (this.#timer === null) return
    ;(this.#opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.#timer)
    this.#timer = null
  }

  /** 相手から来た値を、場面に入れる形にする。入れられなければ null。 */
  #accept(key: string, raw: unknown): SceneElement | null {
    // 部屋が `checkElement` を通した値しか来ないはず。念のため、ここでも同じ決まりで見る（3か所で切る）。
    if (!isElementLike(raw) || raw.id !== key || checkElement(raw, key).length > 0) {
      this.stats.dropped++
      return null
    }
    try {
      return this.#scene.normalize(raw)
    } catch {
      this.stats.dropped++
      return null
    }
  }

  /**
   * 直している最中の要素に、相手の書き込みが足された（勝ち負け・消えたかを問わない。4b）。並びでいちばん後ろの相手の値を
   * 預かる。並びの順で来るので、後から来たものほど後ろ（ほかの取引で前に預かった値とは、並びで比べる）。
   */
  #onAdded(added: AddedEntry[], tr: Y.Transaction): void {
    if (tr.origin === this || !this.#attached || this.#destroyed) return
    const busy = this.#scene.busy()
    let local: Map<string, SceneElement> | null = null
    for (const e of added) {
      if (e.id.client === this.doc.clientID || !busy.has(e.key)) continue
      const prev = this.#peer.get(e.key)
      if (prev && !this.#watch.isAfter(e.id, prev)) continue
      const remote = this.#accept(e.key, e.val)
      if (!remote) continue
      local ??= new Map(this.#scene.elements().map((el) => [el.id, el] as const))
      if (!local.has(e.key)) continue
      this.#peer.set(e.key, e.id)
      this.#peerBase.set(e.key, this.#baseOf(e.key, remote))
      this.#pending.set(e.key, remote)
      this.stats.deferred++
    }
  }

  /**
   * 相手が書いたときに見ていた値（`#peerBase`）。手元が覚えている書き込み（`#wrote`）を新しい方から見て、相手の値が、その
   * 書き込みまでに手元が変えた欄を**全部**その書き込みの値で持つ最初のものを、相手が見ていた値とする（相手はそれを見てから書いた）。どれも含んでいなければ、
   * 手元の記録のどれも見ていない: 覚えている中でいちばん古い書き込みの前の値（レビュー2回目の重。取引の消す印には、その取引で
   * 新しく消えた項目しか入らないので、手元の古い書き込みを相手が見たかは、消す印からは分からない）。
   */
  #baseOf(key: string, remote: SceneElement): SceneElement | null {
    const wrote = this.#wrote.get(key) ?? []
    const same = (x: unknown, y: unknown) => JSON.stringify(canon(x)) === JSON.stringify(canon(y))
    const R = remote as Record<string, unknown>
    const oldest = wrote[wrote.length - 1]
    const O = (oldest?.before ?? {}) as Record<string, unknown>
    for (const w of wrote) {
      // その書き込みまでに手元が変えた欄の全部（覚えているいちばん古い書き込みの前の値との差）で見る。その書き込みの直しだけで
      // 見ると、相手が手元の古い書き込みだけを見て、偶然、新しい書き込みと同じ値を選んだとき、元を新しすぎる方に取り違える
      // （レビュー3回目の中）。
      const A = w.after as Record<string, unknown>
      const changed = [...new Set([...Object.keys(A), ...Object.keys(O)])].filter(
        (f) => !META.has(f) && !same(A[f], O[f]),
      )
      if (changed.length > 0 && changed.every((f) => same(R[f], A[f]))) return clone(w.after)
    }
    // どれにも合わない: 覚えている書き込みを捨てたことがあれば、相手が見ていた値は分からない（null。合わせない。R22 の案A）。
    if (this.#dropped.has(key)) return null
    return clone(oldest?.before ?? this.#start.get(key) ?? this.#known.get(key) ?? ({} as SceneElement))
  }

  #applyRemote(changes: KVChanges, tr: Y.Transaction): void {
    if (tr.origin === this || !this.#attached || this.#destroyed) return
    const busy = this.#scene.busy()
    const local = new Map(this.#scene.elements().map((e) => [e.id, e] as const))
    const next = new Map(local)
    let touched = false
    for (const [key, raw] of changes) {
      const mine = local.get(key)
      if (raw === undefined) {
        // 生きた値が無くなった（ボードの画面はキーを消さない。部屋も断る。ほかの道のため）。消した印として扱う。
        this.#known.delete(key)
        if (!mine || mine.isDeleted) continue
        if (busy.has(key)) {
          this.#pending.set(key, null)
          this.stats.deferred++
          continue
        }
        next.set(key, { ...mine, isDeleted: true })
        touched = true
        continue
      }
      const remote = this.#accept(key, raw)
      if (!remote) continue
      if (mine && busy.has(key)) {
        // 直している最中: 上書きしない。直し終わったときに決める（4）。相手の書き込みは `#onAdded` が預かった（並びで
        // いちばん後ろの値。勝つ値はそれか、それより前）。預かりが無いときだけ、勝つ値を預かる。
        if (!this.#peer.has(key)) {
          this.#pending.set(key, remote)
          this.stats.deferred++
        }
        continue
      }
      this.#pending.delete(key)
      this.#known.set(key, clone(remote))
      if (mine && sig(mine) === sig(remote)) continue
      if (!mine && remote.isDeleted) continue
      next.set(key, remote)
      touched = true
      this.stats.applied++
    }
    if (touched) {
      placeBoundTexts(next, busy, (id) => boardKv(this.doc).get(id), this.#known)
      this.#replaceScene([...next.values()].sort(byIndex))
    }
  }

  /** 手元の変わった要素を書く。預かっていた相手の値の扱いも、ここで決める。 */
  #write(): void {
    const canWrite = this.#opts.canWrite()
    const busy = this.#scene.busy()
    const elements = this.#scene.elements()
    const byId = new Map(elements.map((e) => [e.id, e] as const))
    const out = new Map<string, SceneElement>()
    /** 場面に戻す・消す・当てる要素（ID → 値）。 */
    const fix = new Map<string, SceneElement>()
    const notices = new Set<BoardNotice>()
    /** 手を離してから相手の値と合わせて書く要素（`#moveMerge` の 'later'）。組をそろえる書き込みにも入れない。 */
    const later = new Set<string>()

    // 手元が変えた要素（そろっている値と印が違う）。預かりを当てる前に決める（当てると `#known` が変わるため）。
    const changedIds = new Set<string>()
    for (const el of elements) {
      const k = this.#known.get(el.id)
      if (!k || sig(k) !== sig(el)) changedIds.add(el.id)
    }
    const changed = (el: SceneElement) => changedIds.has(el.id)
    // 直し終わった要素の預かり（直している間に届いた相手の値。4b）は、手元が手を離す前に変わっていなくても合わせる:
    //   - 預かりが部屋の勝つ値でない（手元の書き込みが勝ち、相手の書き込みは消えた）: 合わせて書かないと、部屋は手元の値のまま。
    //   - 直している間に手元が書いていた（`#start`）: 相手が勝っていても、手元の動かしを相手の値に合わせる。
    // 合わせが無ければ（null）、今までどおり、相手の値を当てる（勝つ値でなければ、手元の値のまま）。
    const kv = boardKv(this.doc)
    const lost = new Set<string>()
    const release = new Set<string>()
    for (const [id, remote] of this.#pending) {
      const peer = this.#peer.get(id)
      if (!remote || busy.has(id) || !peer) continue
      const winner = kv.winnerId(id)
      const now = kv.get(id)
      if (winner && winner.client !== this.doc.clientID && isElementLike(now) && sig(now) !== sig(remote)) {
        // 部屋で勝っているのは、ほかの人の別の値（預かりより後ろ。預かりは、その人に負けた）: その値を預かる（レビュー1回目の重2）。
        const accepted = this.#accept(id, now)
        if (accepted && (this.#watch.isAfter(winner, peer) || !this.#watch.isAfter(peer, winner))) {
          this.#pending.set(id, accepted)
          this.#peer.set(id, winner)
          this.#peerBase.set(id, this.#baseOf(id, accepted))
        }
      }
      // 部屋で勝っているのが手元の書き込み（相手の値は、手元に負けて消えた）ときだけ、手元が書いて部屋をそろえる。
      if (winner && winner.client === this.doc.clientID) lost.add(id)
      if (lost.has(id) || this.#start.has(id)) release.add(id)
    }
    /** 手元は変わっていない: 預かっていた相手の値を、直し終わっていれば当てる（勝つ値でない預かりは捨てる）。 */
    const settle = (el: SceneElement) => {
      if (!this.#pending.has(el.id) || busy.has(el.id) || this.#groupChanged(el, byId, changed)) return
      const remote = this.#pending.get(el.id) ?? null
      this.#pending.delete(el.id)
      if (lost.has(el.id)) return
      if (remote) {
        this.#known.set(el.id, clone(remote))
        fix.set(el.id, remote)
        this.stats.applied++
      } else if (!el.isDeleted) {
        fix.set(el.id, { ...el, isDeleted: true })
      }
    }

    for (const el of elements) {
      const known = this.#known.get(el.id)
      if (!changed(el) && !release.has(el.id)) {
        settle(el)
        continue
      }
      if (!canWrite) continue
      // 作ってすぐ消した要素、打ち始めの空の文字は送らない。
      if (!known && el.isDeleted) continue
      if (isEmptyText(el) && !el.isDeleted) continue
      // 手元の動かしと、相手の中身の直し（文字・大きさ・色など）を合わせる（`#moveMerge`。レビュー1回目の中）。
      const merge = this.#moveMerge(el, lost.has(el.id), changed(el))
      if (merge === null && !changed(el)) {
        settle(el)
        continue
      }
      // ドラッグの間は、相手の中身を合わせた値を書かない（相手がまだ打っているかもしれない。途中の文字を書くと、相手の
      // 最後の書き込みと行き違って、相手の文字が戻ることがある）。手を離したときに、いちばん新しい相手の値と合わせて1回書く。
      if (merge === 'later') {
        later.add(el.id)
        continue
      }
      const base = merge ?? el
      if (merge) fix.set(el.id, merge)
      let value = prepare(base)
      let problems = checkElement(value, el.id)
      if (problems.length > 0 && problems.every((p) => p.reason === 'bad_link')) {
        // 危ないリンク（Excalidraw が通した http(s)・mailto 以外）は外して送る。場面からも外す。
        value = { ...value, link: null }
        problems = checkElement(value, el.id)
        if (problems.length === 0) {
          fix.set(el.id, { ...base, link: null })
          notices.add('link-removed')
        }
      }
      if (problems.length > 0) {
        if (busy.has(el.id)) continue
        if (problems.some((p) => UNSUPPORTED.has(p.reason))) notices.add('unsupported')
        else notices.add('invalid')
        // 場面を、そろっている値に戻す（新しい要素なら消す）。部屋に入らない要素を、手元だけに残さない。
        fix.set(el.id, known ? clone(known) : { ...clone(el), isDeleted: true })
        this.stats.dropped++
        continue
      }
      out.set(el.id, value)
    }

    // 組（箱と中の文字）: 書く要素の相手に、預かっている相手の値があれば、相手も手元の値で書く（組がずれないように）。
    if (canWrite) {
      for (const el of [...out.values()]) {
        // 組を手元の値でそろえるのは、動かした・回したときだけ（色や大きさだけなら、相手の値を当ててよい）。
        if (!this.#moved(byId.get(el.id) ?? el)) continue
        for (const id of partnersOf(el)) {
          if (out.has(id) || later.has(id) || !this.#pending.has(id)) continue
          const partner = byId.get(id)
          if (!partner) continue
          // 相手が、組の相手の中身（文字など）を直していた: 手元の古い中身で消さない。ドラッグの間は待ち、手を離したら
          // 相手の中身に、組の相手の今の位置を当てて書く（`#moveMerge` の 1 と同じ。レビュー2回目）。
          const theirs = this.#pending.get(id)
          const partnerKnown = this.#known.get(id)
          const theirContent =
            !!theirs &&
            !!partnerKnown &&
            !theirs.isDeleted &&
            diffKeys(partnerKnown, theirs).some((f) => f !== 'x' && f !== 'y')
          if (theirContent && this.#scene.interacting()) {
            later.add(id)
            continue
          }
          const base = theirContent && theirs ? { ...clone(theirs), x: partner.x, y: partner.y } : partner
          const bumped = {
            ...base,
            version: Math.max(Number(partner.version), Number(theirs?.version ?? 0)) + 1,
            versionNonce: randomNonce(),
          }
          if (checkElement(prepare(bumped), id).length > 0) continue
          out.set(id, prepare(bumped))
          fix.set(id, bumped)
        }
      }
    }

    if (out.size > 0) {
      const values = [...out.values()]
      // 直している最中の要素は、書く前の位置（直し始め）と、書いた位置を覚える（`#moveMerge`）。
      for (const v of values) {
        if (!busy.has(v.id)) continue
        let set = this.#moves.get(v.id)
        if (!set) {
          set = new Set()
          const k = this.#known.get(v.id)
          if (k) {
            for (const u of Object.keys(UNITS)) set.add(unitSig(k, u))
            this.#start.set(v.id, clone(k))
          }
          this.#moves.set(v.id, set)
        }
        for (const u of Object.keys(UNITS)) set.add(unitSig(v, u))
      }
      const before = new Map(values.map((v) => [v.id, this.#known.get(v.id)] as const))
      putElements(this.doc, values, this)
      this.stats.writes++
      // 手元が書いた項目を覚える（相手が見ていた値を見分ける。`#baseOf`）。
      const kvw = boardKv(this.doc)
      for (const v of values) {
        const mineIds = kvw.liveIds(v.id).filter((i) => i.client === this.doc.clientID)
        const item = mineIds.sort((x, y) => y.clock - x.clock)[0]
        if (!item) continue
        const list = this.#wrote.get(v.id) ?? []
        list.unshift({ item, before: before.get(v.id), after: clone(fix.get(v.id) ?? v) })
        if (list.length > WROTE_KEEP) {
          list.length = WROTE_KEEP
          this.#dropped.add(v.id)
        }
        this.#wrote.set(v.id, list)
      }
      this.#lastWrite = this.#now()
      for (const v of values) {
        const shown = fix.get(v.id)
        this.#known.set(v.id, shown ? clone(shown) : v)
        // 手元が勝った: 預かっていた相手の値は捨てる。
        this.#pending.delete(v.id)
      }
    }
    // 直し終わった要素の、覚えた形・直し始めの値・預かりの並びの印を捨てる。
    for (const id of [...this.#moves.keys()]) if (!busy.has(id)) this.#moves.delete(id)
    for (const id of [...this.#start.keys()]) if (!busy.has(id)) this.#start.delete(id)
    for (const id of [...this.#peer.keys()]) if (!busy.has(id)) this.#peer.delete(id)
    for (const id of [...this.#peerBase.keys()]) if (!this.#peer.has(id)) this.#peerBase.delete(id)
    // 場面の付箋の文字を箱から置き直す: 場面を直すとき（fix）と、直している要素が変わったとき（手を離した。直している間は
    // 置き直さないので、その間にずれた文字を、ここで置く。T3b-7c）。手元の書き込みは増えない（版の印を変えない）。
    const busyKey = [...busy].sort().join(',')
    const busyChanged = busyKey !== this.#lastBusy
    this.#lastBusy = busyKey
    if (fix.size > 0 || busyChanged) {
      const next = new Map(byId)
      for (const [id, v] of fix) next.set(id, v)
      const placed = placeBoundTexts(next, busy, (id) => boardKv(this.doc).get(id), this.#known)
      if (fix.size > 0 || placed) this.#replaceScene([...next.values()].sort(byIndex))
    }
    for (const n of notices) this.#scene.notice?.(n)
  }

  /** 組（箱と中の文字）のどれかを、手元が動かした・回したか（そのときは、組を手元の値でそろえて書く）。 */
  #groupChanged(el: SceneElement, byId: Map<string, SceneElement>, changed: (el: SceneElement) => boolean): boolean {
    for (const id of partnersOf(el)) {
      const p = byId.get(id)
      if (p && changed(p) && this.#moved(p)) return true
    }
    return false
  }

  /** 手元が、そろっている値から動かした・回したか。 */
  #moved(el: SceneElement): boolean {
    const k = this.#known.get(el.id)
    return !k || diffKeys(k, el).some((f) => MOVE.has(f))
  }

  /**
   * 預かっている相手の値と、手元の変更を合わせる（レビュー1回目の中・2回目の重、T3a-5b とそのレビュー1回目の重1）。合わせるのは、
   * **1つの相手の値ごとに1回**（預かりの道でだけ。相手の値をふつうに当てる道では合わせない）ので、書き直しが往復し続けることは
   * ない。**3方向の合わせ**: 元は、相手が書いたときに見ていた値（`#peerBase`。無ければ直し始めの値 `#start`、無ければそろっている
   * 値）。項目は、形のまとまり（位置・大きさ・向き・線の点）と、ほかの1つずつに分けて見る。
   *   0. 相手が**消した**: 生き返らせない（R4 の b、R18 の c・j）。ドラッグの間は 'later'、手を離したら相手の消した印を書く。
   *   1. 付箋の中の文字で、相手が文を直し、手元は文（元の文 originalText）を直していない: 相手の値に、手元の位置（位置は箱から
   *      決まる。手元の折り返しの文は使わない）。
   *   2. 同じまとまり・項目を、2人が違う値に直した: 合わせない（手元がまるごと勝つ。位置がまざらない。v06 2.1）。
   *   3. ほか: 手元の値に、相手が直したまとまり・項目を重ねる。相手の値の形が、手元が直し始めた形か、この間に書いた形なら、
   *      相手はそれを変えていない（`#moves`）。相手が中身（形のほか）を直していれば、ドラッグの間は 'later'（手を離してから書く。
   *      相手がまだ打っているかもしれない）。
   * 手元が元から何も変えていなければ null（相手の値を当てる）。ただし `lost`（部屋で勝っているのが手元の書き込み）なら、相手の
   * 値に合わせて書く（部屋を相手の値にそろえる）。
   */
  #moveMerge(local: SceneElement, lost = false, changedSinceWrite = true): SceneElement | 'later' | null {
    const remote = this.#pending.get(local.id)
    const known = this.#known.get(local.id)
    if (!remote || !known || local.isDeleted) return null
    const bump = (v: SceneElement): SceneElement => ({
      ...v,
      version: Math.max(Number(local.version), Number(remote.version)) + 1,
      versionNonce: randomNonce(),
    })
    if (remote.isDeleted) {
      if (this.#scene.interacting()) return 'later'
      // 消した印が部屋の勝つ値で、手元も書き足していなければ、当てるだけ（書かない）。
      if (!lost && !changedSinceWrite) return null
      return bump(clone(remote))
    }
    const held = this.#peerBase.get(local.id)
    // 相手が見ていた値が分からない（覚えている書き込みを捨てた後で、どれにも合わない）: 合わせず、手元がまるごと勝つ（R22 の案A）。
    if (held === null) return null
    const base = held ?? this.#start.get(local.id) ?? known
    const seen = this.#moves.get(local.id)
    const L = local as Record<string, unknown>
    const R = remote as Record<string, unknown>
    const B = base as Record<string, unknown>
    const same = (x: unknown, y: unknown) => JSON.stringify(canon(x)) === JSON.stringify(canon(y))
    // まとまり: 形の4つと、ほかの項目1つずつ（印は見ない）。
    const groups: { name: string; fields: readonly string[]; unit: boolean }[] = Object.entries(UNITS).map(
      ([name, fields]) => ({ name, fields, unit: true }),
    )
    for (const f of new Set([...Object.keys(L), ...Object.keys(R), ...Object.keys(B)]))
      if (!META.has(f) && !GEOM.has(f)) groups.push({ name: f, fields: [f], unit: false })
    const mineIn = (g: (typeof groups)[number]) => g.fields.some((f) => !same(L[f], B[f]))
    const theirsIn = (g: (typeof groups)[number]) =>
      g.fields.some((f) => !same(R[f], B[f])) && !(g.unit && seen?.has(unitSig(remote, g.name)))
    const mine = groups.filter(mineIn)
    const theirs = groups.filter(theirsIn)
    const bound = typeof local.containerId === 'string'
    const theyRewrote = theirs.some((g) => g.name === 'text' || g.name === 'originalText')
    const iRewrote = mine.some((g) => g.name === 'originalText')
    if (mine.length === 0) return lost && theirs.length > 0 ? bump(clone(remote)) : null
    if (theirs.length === 0) return null
    const content = theirs.some((g) => !g.unit)
    if (bound && theyRewrote && !iRewrote) {
      // 付箋の中の文字: 相手の文と、それに伴う大きさ・折り返しは相手の値。位置は手元（箱から決まる）。手元がほかに直した所
      // （色など）は、相手が同じ所を直していなければ手元の値（レビュー2回目の軽）。
      if (this.#scene.interacting()) return 'later'
      const out = clone(local) as Record<string, unknown>
      for (const g of theirs) {
        if (g.name === 'pos') continue
        const words = g.name === 'text' || g.name === 'originalText' || g.name === 'size'
        if (!words && mine.includes(g) && g.fields.some((f) => !same(L[f], R[f]))) continue
        for (const f of g.fields) {
          if (R[f] === undefined) delete out[f]
          else out[f] = JSON.parse(JSON.stringify(R[f]))
        }
      }
      return bump(out as SceneElement)
    }
    const conflict = theirs.some((g) => mine.includes(g) && g.fields.some((f) => !same(L[f], R[f])))
    if (conflict) return null
    if (content && this.#scene.interacting()) return 'later'
    const out = clone(local) as Record<string, unknown>
    for (const g of theirs)
      for (const f of g.fields) {
        if (R[f] === undefined) delete out[f]
        else out[f] = JSON.parse(JSON.stringify(R[f]))
      }
    return bump(out as SceneElement)
  }
}

/** テストと場面の側が使う: 送る形が決まりに合うか（Excalidraw が書く値を照らす試しにも使う）。 */
export function sendable(el: SceneElement): ElementProblem[] {
  return checkElement(prepare(el), el.id)
}
