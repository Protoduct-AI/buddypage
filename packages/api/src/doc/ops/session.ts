// 文書1つぶんの、エージェントの書き込みの土台（T2a-3）。部屋（room.ts）が、エディターの形の文書に1つ持つ。
//   - 追跡（ブロックごとの最後に変わった改訂番号。tracker.ts）
//   - エンジン（doc_edit の操作を Yjs の更新に。engine.ts）
//   - 文字を救う仕組み（doc/rescue。入れ直しの行き違い）
//   - 人の更新を当てたあとの手当て（文字を救う、ID を付け直す）
//   - 人が触っているか（presence.ts。block_busy）
// 部屋のメモリーの中だけにある（休眠で消え、次の書き込みの前に作り直す）。保存は、部屋の取引の中で、部屋が書く。
//
// 元にしたもの: 試作B（doc-agent-edit/src/core/session.ts）。
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { type RescueEvent, Rescuer, snapshotState } from '../rescue/rescuer'
import type { RescueStore } from '../rescue/store'
import { DocEngine, type DocEditRequest, type Plan } from './engine'
import { type Busy, CursorWatch, busyReason } from './presence'
import { BlockTracker, type BlockVersionRow } from './tracker'

/** 出来事の種類（SPEC v04 10.3）。部屋が、出来事の表（events）へ送る。 */
export type DocEventType = 'text.rescued' | 'text.lost' | 'ids.repaired'

export interface DocEvent {
  type: DocEventType
  /** 入れ直されたブロック・単位の ID（分かるとき）。 */
  block: string | null
  /** 移した・消えた文字（長いものは切る）。出来事は編集以上の人が読むので、文書の文字を入れてよい。 */
  text?: string
}

/** 出来事に入れる文字の上限（長い文字は、ここで切る）。 */
export const EVENT_TEXT_MAX = 200

export interface SessionOptions {
  now: () => number
  /** 人が触っているブロックへの「入れ直し」を断る時間（ミリ秒）。0 で切る。 */
  busyWindowMs: number
  /** 入れ直しのあと、古いブロックに届いた人の文字を救う時間（ミリ秒）。0 で切る。 */
  rescueTtlMs: number
  /** 対応表を置く部屋の SQLite（無ければメモリーの中だけ）。 */
  rescueStore: RescueStore | null
  /** この更新は、部屋が作ったものか（読み込みを含む）。 */
  isRoomOrigin: (origin: unknown) => boolean
}

/** 人の更新のあとに、部屋が続けて入れる更新。`label` は記録用。 */
export interface Aftercare {
  update: Uint8Array
  label: 'rescue' | 'repair'
}

export class DocSession {
  readonly tracker: BlockTracker
  readonly engine = new DocEngine()
  readonly rescuer: Rescuer
  readonly cursors: CursorWatch
  /** まだ部屋が受け取っていない出来事（部屋が `takeEvents` で取り、出来事の送り口に入れる）。 */
  #events: DocEvent[] = []
  /** 「人が触っている」で続けて断った回数（ブロックごと）。通ったら消す。 */
  #busyHits = new Map<string, { count: number; at: number }>()
  #before: Map<number, number> = new Map()
  /** 文字を救う更新の数と、そのうち「入れるだけ」でなかった数（あってはならない。部屋の中を見る道具とテストが読む）。 */
  readonly rescueCounts = { updates: 0, notInsertOnly: 0 }

  constructor(
    readonly doc: Y.Doc,
    readonly awareness: Awareness,
    private opts: SessionOptions,
  ) {
    this.tracker = new BlockTracker(doc, opts.now)
    this.tracker.isRoomOrigin = opts.isRoomOrigin
    this.rescuer = new Rescuer(opts.rescueTtlMs, opts.now, opts.rescueStore)
    this.tracker.onRecreate = (r) => this.rescuer.register(r)
    this.cursors = new CursorWatch(awareness, opts.now)
  }

  /** 保存してある番号を読み、文書と合わせる（作った直後に1度）。 */
  load(rows: Iterable<BlockVersionRow>, rev: number): void {
    this.tracker.load(rows, rev)
  }

  /** そのブロックを、今、人が触っているか（続けて断った回数つき）。 */
  busy(id: string): Busy | null {
    const now = this.opts.now()
    const window = this.opts.busyWindowMs
    const busy = busyReason(this.doc, this.awareness, this.tracker, this.cursors, id, window, now)
    if (!busy) {
      this.#busyHits.delete(id)
      return null
    }
    // 続けて何回断ったかを数える（間が長くあいたら、数え直す）。
    const hit = this.#busyHits.get(id)
    const count = hit && now - hit.at < window * 10 ? hit.count + 1 : 1
    this.#busyHits.set(id, { count, at: now })
    return { ...busy, attempts: count }
  }

  /** doc_edit の計画（写しの上。本物の文書は変えない）。 */
  plan(req: DocEditRequest, version: number, opts: { ignoreBusy?: boolean } = {}): Plan {
    // 承認の下見（T2a-13）は、人が今触っているかを見ない（承認するのは後。実行するときに、もう1度見る）。
    const busy = opts.ignoreBusy ? () => null : (id: string) => this.busy(id)
    return this.engine.plan(this.doc, req, { version, tracker: this.tracker, busy })
  }

  /** ID が無い・重なったブロックを直す更新（要らなければ null）。 */
  repairUpdate(): Uint8Array | null {
    return this.engine.planRepairIds(this.doc, this.tracker)
  }

  /** 人の更新を文書に当てる前に呼ぶ。部屋が今持っている分（状態ベクトル）を控える。 */
  beforePerson(): void {
    this.rescuer.begin()
    this.#before = snapshotState(this.doc)
  }

  /**
   * 人の更新を文書に当てたあとに呼ぶ。部屋が続けて入れる更新（文字を救う分、ID を直す分）を、順に返す。
   * 文字を救う表の変化は、まだ書いていない（部屋が、救う更新を保存する取引の中で `flushRescue` を呼ぶ）。
   */
  afterPerson(update: Uint8Array): Aftercare[] {
    const out: Aftercare[] = []
    const res = this.rescuer.plan(this.doc, update, this.#before)
    if (res.update) {
      this.rescueCounts.updates++
      if (!insertsOnly(res.update)) this.rescueCounts.notInsertOnly++
      out.push({ update: res.update, label: 'rescue' })
    }
    for (const e of res.events) this.#noteRescue(e)
    return out
  }

  /** 文字を救う表の、書いていない変化を書く（部屋の取引の中で呼ぶ）。 */
  flushRescue(): void {
    this.rescuer.flush()
  }

  get rescueDirty(): boolean {
    return this.rescuer.dirty
  }

  /** 部屋が、ID を直す更新を入れた（出来事に残す）。 */
  noteRepaired(): void {
    this.#events.push({ type: 'ids.repaired', block: null })
  }

  /** 救えなかった文字（救う更新を入れられなかったとき）。 */
  noteLost(text: string, block: string | null): void {
    if (text) this.#events.push({ type: 'text.lost', block, text: text.slice(0, EVENT_TEXT_MAX) })
  }

  /**
   * 救う更新を、部屋が入れられなかった（保存の失敗など）。救ったはずの文字は「消えた」とする（部屋は、この後で
   * 表を保存から読み直す。入れていない文字に「救った」印を残さない）。
   */
  rescueFailed(): void {
    for (const e of this.#events) if (e.type === 'text.rescued') e.type = 'text.lost'
  }

  #noteRescue(e: RescueEvent): void {
    // 人が行き違いで消した古い文字（残した）は、出来事にしない（記録の数を増やさない。消えた文字は無い）。
    if (e.type === 'delete_not_moved') return
    this.#events.push({ type: e.type, block: e.block, text: e.text.slice(0, EVENT_TEXT_MAX) })
  }

  /** 部屋に渡していない出来事を取る。 */
  takeEvents(): DocEvent[] {
    return this.#events.splice(0)
  }

  /** 番号の書き込み（部屋が、追記と同じ取引で block_ver に書く）。 */
  stamp(rev: number): BlockVersionRow[] {
    return this.tracker.stamp(rev)
  }

  destroy(): void {
    this.cursors.destroy()
    this.tracker.destroy()
  }
}

/** 文字を入れるだけの更新か（消す物が無く、項目は全部文字）。 */
function insertsOnly(update: Uint8Array): boolean {
  const d = Y.decodeUpdate(update) as unknown as { structs: unknown[]; ds: { clients: Map<number, unknown[]> } }
  if (d.ds.clients.size > 0) return false
  return d.structs.every((s) => s instanceof Y.Item && s.content instanceof Y.ContentString)
}
