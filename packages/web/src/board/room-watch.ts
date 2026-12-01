// ブラウザーのテスト（e2e/board-*.spec.ts）用: 画面と部屋の間の WebSocket のやりとり（Playwright の framesent・
// framereceived）から、その画面の Yjs の文書を、テストの側に組み立て直す。本体からは読み込まない（doc/room-relay.ts と同じ扱い）。
//
// 画面の文書 = 部屋から届いた中身（同期の2歩目と更新）＋ 画面が送った更新。読むのは `@app/board` の readElements（部屋と同じ読み方）。
// 本物の部屋の中身を、本番の束にテストの口を足さずに読むため。
import { type BoardElement, readElements } from '@app/board'
import * as Y from 'yjs'

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1
const STEP2 = 1
const UPDATE = 2

class Reader {
  at = 0
  constructor(readonly bytes: Uint8Array) {}
  uint(): number {
    let result = 0
    let mult = 1
    for (;;) {
      const b = this.bytes[this.at++]
      if (b === undefined) throw new Error('truncated')
      result += (b & 0x7f) * mult
      if (b < 0x80) return result
      mult *= 128
    }
  }
  data(): Uint8Array {
    const n = this.uint()
    const out = this.bytes.slice(this.at, this.at + n)
    this.at += n
    return out
  }
  string(): string {
    return new TextDecoder().decode(this.data())
  }
}

export interface BoardWatch {
  /** 画面が持っている（はずの）文書。 */
  readonly doc: Y.Doc
  /** 生きた要素（重なりの順）。 */
  elements(): BoardElement[]
  /** 消した印も入れた要素。 */
  all(): BoardElement[]
  /** 画面が送った、本文の更新（同期の種類 0 の update）の数。 */
  readonly sent: number
  /** 画面が送った更新の中身（そのまま）。 */
  readonly sentUpdates: Uint8Array[]
  /** 部屋から届いた awareness の状態（クライアント番号 → 状態）。 */
  readonly peers: Map<number, unknown>
  /** 部屋から届いた、文字の知らせ（`__YPS:` の JSON）。 */
  readonly notices: unknown[]
  /**
   * 読めずに飛ばした枠の数（形の壊れた知らせ・更新）。テストの終わりに 0 を見る（比べる中身が黙って減らないように。
   * レビュー2回目の軽）。
   */
  readonly skipped: number
  /** 新しい接続が始まった（つなぎ直した）。手元の文書を捨てたときは `reset()` で作り直す。 */
  reset(): void
  frame(direction: 'in' | 'out', payload: string | Uint8Array): void
}

export function watchBoard(): BoardWatch {
  let doc = new Y.Doc()
  let sent = 0
  const sentUpdates: Uint8Array[] = []
  const peers = new Map<number, unknown>()
  const notices: unknown[] = []
  let skipped = 0
  return {
    get doc() {
      return doc
    },
    elements: () => readElements(doc),
    all: () => readElements(doc, { includeDeleted: true }),
    get sent() {
      return sent
    },
    sentUpdates,
    peers,
    notices,
    get skipped() {
      return skipped
    },
    reset() {
      doc = new Y.Doc()
    },
    frame(direction, payload) {
      if (typeof payload === 'string') {
        if (direction === 'in' && payload.startsWith('__YPS:')) {
          try {
            notices.push(JSON.parse(payload.slice(6)))
          } catch {
            skipped++
          }
        }
        return
      }
      try {
        const r = new Reader(payload)
        const type = r.uint()
        if (type === MESSAGE_SYNC) {
          const step = r.uint()
          if (step !== STEP2 && step !== UPDATE) return
          const update = r.data()
          Y.applyUpdate(doc, update)
          if (direction === 'out' && step === UPDATE) {
            sent++
            sentUpdates.push(update)
          }
        } else if (type === MESSAGE_AWARENESS && direction === 'in') {
          const inner = new Reader(r.data())
          const count = inner.uint()
          for (let i = 0; i < count; i++) {
            const client = inner.uint()
            inner.uint()
            const state = JSON.parse(inner.string()) as unknown
            if (state === null) peers.delete(client)
            else peers.set(client, state)
          }
        }
      } catch {
        skipped++
      }
    },
  }
}

/** 更新の中に書かれた、配列の項目 `{ key, val }`（書いた順）。 */
export function updateEntries(update: Uint8Array): { key: string; val: BoardElement }[] {
  const out: { key: string; val: BoardElement }[] = []
  for (const s of Y.decodeUpdate(update).structs) {
    if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentAny)) continue
    for (const v of s.content.arr) {
      const key = v && typeof v === 'object' ? (v as { key?: unknown }).key : undefined
      if (typeof key === 'string') out.push({ key, val: (v as { val: BoardElement }).val })
    }
  }
  return out
}

/** 更新の中に書かれた、要素の ID。 */
export function updateKeys(update: Uint8Array): string[] {
  return updateEntries(update).map((e) => e.key)
}

/** 同期の種類 0 の update の形のメッセージから、更新を取り出す（それ以外は null）。 */
export function syncUpdateOf(message: Uint8Array): Uint8Array | null {
  try {
    const r = new Reader(message)
    if (r.uint() !== MESSAGE_SYNC || r.uint() !== UPDATE) return null
    return r.data()
  } catch {
    return null
  }
}

/** 送った更新の中に、この要素の ID が書かれているか（断られた変更を送り直していないかを見る）。 */
export function updatesMention(updates: readonly Uint8Array[], id: string): boolean {
  return updates.some((u) => updateKeys(u).includes(id))
}
