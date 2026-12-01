import {
  type ArtifactRole,
  LIMITS,
  ROOM_RULES_VERSION,
  type RoomCapacityLevel,
  type RoomMessage,
  closeAction,
  isArtifactRole,
  isFullRejection,
  parseRoomMessage,
  rejectAction,
} from '@app/shared'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import YProvider from 'y-partyserver/provider'
import { Awareness, removeAwarenessStates } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { type RebaseAdapter, RebaseJournal, type RebaseResult, REBASE_ORIGIN } from './rebase'

/**
 * 画面に見せる、部屋とのつながり（SPEC 6.2「閉じるコードと画面の動き」、試作A の追記の中くらいの3）。
 * - `retrying`: 一時の障害（券の発行の 5xx・429・通信の失敗、4500、4503、部屋の立て直し）。手元の編集を持ったまま、
 *   間を空けてつなぎ直す。
 * - `signed-out`: ログインが切れた（券の発行が 401）。**手元の編集を捨てずに**止まる。ログインし直したら `reconnect()`。
 * - `forbidden`: 恒久の失効（券の発行が 403・404、閉じるコード 4403）。つなぎ直さない。
 * - `connected` の `rulesVersion` は、部屋が言った文書の形の版（T2a-2）。画面が名乗った版より古い形の文書（段1の
 *   素の文字のまま、変えられずに止めてある文書）は、読むだけでつながる（`canEdit: false`）。
 */
export type RoomConnectionState =
  | {
      status: 'connecting' | 'retrying' | 'signed-out' | 'forbidden' | 'reload-required' | 'too-large' | 'closed'
      canEdit: false
    }
  | { status: 'connected'; role: ArtifactRole; canEdit: boolean; rulesVersion?: number }

/**
 * 部屋から届いた本文の更新を、文書に当てる前にためる口（SPEC v05 の条件 b。日本語入力の守り）。
 * `holding()` が true の間に届いた更新（つなぎ直しの差分 step 2 も）は、当てずに順にためる。ためた分は `release()` で
 * 届いた順に当てる。ためる数と大きさには上限があり（`HELD_MAX_*`）、越えたら、守りを待たずに当てる
 * （画面が古いまま止まらないため）。いつ当てるかの決まり（変換の終わり、フォーカスを外した、時間の上限）は、
 * 画面の側（doc/ime-guard.ts）が持つ。
 */
export interface IncomingGate {
  holding(): boolean
  /** 1つ目をためたときに呼ぶ（画面が、時間の上限を数え始める）。 */
  held?(): void
  /**
   * 部屋からの更新を文書に当てる直前に呼ぶ。エディターが、まだ読んでいない手元の入力と選択（Home などで動かした
   * カーソル）を先に読む（読む前に相手の変更で描き直されると、動かしたカーソルが元に戻るため）。
   */
  beforeApply?(): void
}

/** 部屋に断られて手元の文書を捨てる前に、手元にしか無かった文字（完了の条件 (2)）。 */
export interface DiscardedText {
  /** 部屋が受け取ったと分かっていない、自分が打った文字（打った順）。ボードは、文字の要素の文字。 */
  text: string
  reason: 'rejected' | 'role-changed'
  /** ボードだけ: 部屋が受け取ったと分かっていない、自分が書いた要素の数（文字の無い図形も数える。T3a-5）。 */
  items?: number
}

/**
 * ボードの要素の配列の項目か（`@app/ykv` の `{ key, val }` で、`val` が ID と種類を持つ要素）。更新の中の項目は、左に隣が
 * あると親（配列の名前）を書かないので、形で見分ける（T3a-5）。文書の中身に、この形の値は無い。
 */
function boardEntry(entry: unknown): { key: string; val: Record<string, unknown> } | null {
  if (typeof entry !== 'object' || entry === null) return null
  const { key, val } = entry as { key?: unknown; val?: unknown }
  if (typeof key !== 'string' || typeof val !== 'object' || val === null) return null
  const v = val as Record<string, unknown>
  return v.id === key && typeof v.type === 'string' ? { key, val: v } : null
}

export interface RoomProviderOptions {
  artifactId: string
  /**
   * 画面が名乗る、決まりの版。文書は文書の形の版（`DOC_RULES_TARGET`）、ボードはボードの決まりの版
   * （`BOARD_RULES_TARGET`。T3a-5 から。board/index.tsx が渡す）。既定は `ROOM_RULES_VERSION`。
   */
  rulesVersion?: number
  onState?(state: RoomConnectionState): void
  /**
   * 次の文書をエディターにつなぎ、前の文書への参照を捨てる。`info.rebased` は、部屋の世代替え（TC-2）で、手元の変更を当て直した
   * 新しい文書（中身は画面と同じ。画面は作り直さずに、つなぎ直すだけでよい。打っている途中の入力を捨てない）。
   */
  onDocument?(doc: Y.Doc, awareness: Awareness, info?: { rebased: true }): void
  onTitle?(title: string, metaRev: number): void
  /** コメントが変わった（部屋が、コメントを読める接続にだけ送る合図。中身なし。T2a-8）。 */
  onComments?(): void
  /** エージェントの質問のカードが変わった（部屋の合図。中身なし。T2a-10）。画面は、カードの一覧を読み直す。 */
  onQuestions?(): void
  /** 手元の文書を捨てる直前に、手元にしか無かった文字を渡す（無ければ呼ばない）。 */
  onDiscard?(discarded: DiscardedText): void
  /**
   * 部屋の構造の数の段（T3a-6。SPEC v06 R14 の (5)）。部屋の知らせ（`capacity`）で `refused: false`。書き込みが「いっぱい」
   * （構造の数・大きさ・ボードの要素の数の上限）で断られたときは、`{ level: 'full', refused: true }` を、手元の文書を捨てる
   * 前に渡す（画面は「複製して続ける」を案内する）。
   */
  onCapacity?(signal: { level: RoomCapacityLevel; refused: boolean }): void
  /**
   * 「軽くする」（世代替え。TC-2）の、種類ごとの当て直し（ボード・シート・スライド）。渡さない種類（文書）は、部屋の世代が
   * 替わったら、手元を捨てて取り直す（送れなかった文字は `onDiscard`）。
   */
  rebase?: RebaseAdapter
  /**
   * 部屋の世代が替わり、新しい世代の文書に取り替えた（TC-2）。`result` は、未送信の変更を当て直した結果（当て直すものが
   * 無ければ、数は 0）。画面は、構造の数の段を戻し、捨てた変更があれば知らせる。
   */
  onRebase?(result: RebaseResult & { generation: number }): void
  /** テストだけ: WebSocket の代わり。 */
  WebSocketPolyfill?: unknown
}

interface Ticket {
  ticket: string
  role: ArtifactRole
  rulesVersion: number
}

function readTicket(value: unknown): Ticket {
  if (typeof value !== 'object' || value === null || !('ticket' in value) || typeof value.ticket !== 'string') {
    throw new Error('The room ticket response is invalid.')
  }
  if (!('role' in value) || !isArtifactRole(value.role)) throw new Error('The room ticket has no role.')
  if (!('rulesVersion' in value) || !Number.isSafeInteger(value.rulesVersion)) {
    throw new Error('The room ticket has no rules version.')
  }
  return { ticket: value.ticket, role: value.role, rulesVersion: value.rulesVersion as number }
}

const canWrite = (role: ArtifactRole) => role === 'owner' || role === 'editor'

/**
 * y-partyserver の provider は、作るときに window の unload に聞き手を付ける（閉じたときに自分のカーソルを消すため）。
 * 本体の Permissions-Policy（unload=()）がそれを止め、Chromium が開くたびにコンソールへ違反を出す。
 * 作る間だけ unload の登録を飛ばし、代わりに pagehide で自分のカーソルを消す（createRoomProvider の中）。T1-9。
 * 飛ばすのは unload だけ。作り終われば（作るのに失敗しても）元の addEventListener に戻す。
 * Permissions-Policy（unload=()）は緩めない（SPEC v03 の T1-9 (え)）。
 * **y-partyserver の版を上げるときに、この手当てがまだ要るかを見直す**（今の版 2.2.0 は、作るときに
 * window の unload に聞き手を付ける。上流が pagehide に替えたら、この関数は要らない）。
 */
export function withoutUnloadListener<T>(make: () => T): T {
  if (typeof window === 'undefined') return make()
  const original = window.addEventListener
  window.addEventListener = function (this: Window, type: string, ...rest: unknown[]) {
    if (type === 'unload') return
    return (original as (...args: unknown[]) => void).call(this, type, ...rest)
  } as typeof window.addEventListener
  try {
    return make()
  } finally {
    window.addEventListener = original
  }
}

// 同期のメッセージの形（y-protocols の sync: 種類 0 の中に、step1 = 0・step2 = 1・update = 2）。
const MESSAGE_SYNC = 0
const SYNC_STEP1 = 0
const SYNC_STEP2 = 1
const SYNC_UPDATE = 2

/** 部屋へ送る、更新1つの形（種類 0、update）。 */
export function syncUpdateMessage(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  encoding.writeVarUint(encoder, SYNC_UPDATE)
  encoding.writeVarUint8Array(encoder, update)
  return encoding.toUint8Array(encoder)
}

/** 世代替えの後、前の世代の手元への書き込みを新しい文書へ回し続ける時間（ミリ秒。画面が描き直すまでの間の分）。 */
export const LINGER_MS = 5000

/** ためる数と大きさの上限（越えたら、守りを待たずに当てる）。 */
export const HELD_MAX_MESSAGES = 500
export const HELD_MAX_BYTES = 8 * 1024 * 1024

/** 部屋が受け取ったと分かるまで持っておく、自分の更新の大きさの上限（越えたら古い順に手放す）。 */
export const PENDING_MAX_BYTES = LIMITS.artifactBytes

interface Pending {
  update: Uint8Array
  /** この更新が持つ自分の項目の、時刻の終わり（この値まで部屋が持っていれば、受け取り済み）。 */
  end: number
}

type SyncHandler = (
  encoder: encoding.Encoder,
  decoder: decoding.Decoder,
  provider: YProvider,
  emitSynced: boolean,
  messageType: number,
) => void

/** 画面から部屋につなぐ入口。接続券は毎回発行し、タブ間の本文の同期は切る。 */
export function createRoomProvider(options: RoomProviderOptions) {
  const path = `/api/artifacts/${encodeURIComponent(options.artifactId)}/room`
  const myRules = options.rulesVersion ?? ROOM_RULES_VERSION
  const controller = new AbortController()
  let doc = new Y.Doc()
  let awareness = new Awareness(doc)
  let provider: YProvider | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let state: RoomConnectionState = { status: 'connecting', canEdit: false }
  let role: ArtifactRole | null = null
  let failures = 0
  let metaRev = -1

  // ---- 部屋が受け取ったと分かるまで持っておく、自分の更新（完了の条件 (3)） ----
  // Yjs は、消された項目の中身を手元で捨てる（GC）。自分が打った段落を、届く前に別の人が消すと、つなぎ直しの差分
  // （step 2）には「消えた n 文字」としか載らず、部屋は文字を救えない（T2a-0 の 1.5）。だから、自分の更新そのもの
  // （中身つき）を、部屋の状態（step 1 の状態ベクトル、または部屋が配り返した自分の更新）が追いつくまで持ち、
  // つなぎ直したら、差分より先に送り直す。
  let pending: Pending[] = []
  let pendingBytes = 0
  /** 部屋が持っていると分かっている、自分の項目の時刻（ここまでは受け取り済み）。 */
  let roomHas = 0

  // ---- 部屋の世代と、当て直し（TC-2） ----
  /** 部屋が hello で言った世代（まだつながっていなければ null）。 */
  let generation: number | null = null
  /** 部屋が「世代が替わった」と知らせた内容（4409 で閉じた時に使う）。 */
  let nextGeneration: { generation: number; received?: number } | null = null
  /** 取り替えた前の世代の手元と、当て直すキー（新しい世代とそろったら書く）。 */
  let rebaseFrom: { doc: Y.Doc; journal: RebaseJournal; received?: number; generation: number } | null = null
  let journal: RebaseJournal | null = null

  // ---- 当てる前にためる、部屋からの更新（条件 b） ----
  let gate: IncomingGate | null = null
  let held: { bytes: Uint8Array; from: YProvider }[] = []
  let heldBytes = 0

  const isRemote = (origin: unknown) => origin instanceof YProvider

  function trackLocal(update: Uint8Array, origin: unknown) {
    if (isRemote(origin)) return
    const meta = Y.parseUpdateMeta(update)
    const me = doc.clientID
    const end = meta.to.get(me)
    if (end === undefined || end <= roomHas) return // 自分の項目が無い（消しただけ）。消した印は step 2 に必ず載る。
    pending.push({ update, end })
    pendingBytes += update.byteLength
    // 上限を越えたら、古い順に手放す（部屋が長く受け取らない間だけ起きる）。手放した分は、つなぎ直しの差分（step 2）
    // では送られるが、届く前に段落を消されていると、中身は救えない。記録に残す（中身は出さない）。
    let droppedCount = 0
    while (pendingBytes > PENDING_MAX_BYTES && pending.length > 1) {
      const dropped = pending.shift()
      if (dropped) {
        pendingBytes -= dropped.update.byteLength
        droppedCount++
      }
    }
    if (droppedCount > 0) {
      console.warn(
        `room: ${droppedCount} unconfirmed update(s) were released over the keep limit; the diff still carries them`,
      )
    }
  }

  function acknowledge(clock: number) {
    if (clock <= roomHas) return
    roomHas = clock
    journal?.acknowledge(clock)
    if (pending.length === 0) return
    const keep = pending.filter((p) => p.end > roomHas)
    if (keep.length !== pending.length) {
      pending = keep
      pendingBytes = keep.reduce((n, p) => n + p.update.byteLength, 0)
    }
  }

  /** 部屋が配り返した更新に、自分の項目が入っていれば、その分は受け取り済み。 */
  function noteEcho(update: Uint8Array) {
    const me = doc.clientID
    try {
      const meta = Y.parseUpdateMeta(update)
      const from = meta.from.get(me)
      const to = meta.to.get(me)
      // 途中から始まる分（自分の前の分が抜けている）は、続いていると言えないので数えない。
      if (from !== undefined && to !== undefined && from <= roomHas) acknowledge(to)
    } catch {
      // 読めない更新は、Yjs が当てるときに断る。
    }
  }

  /**
   * 手元にしか無い（部屋が受け取ったと分かっていない）、自分が打った文字のうち、今も画面にあるもの（打った後に
   * 手元で消した字は含めない）。打った順。
   */
  function unsentText(): { text: string; items: number } {
    const me = doc.clientID
    const deleted = Y.createDeleteSetFromStructStore(doc.store)
    const parts: string[] = []
    // ボード（T3a-5）: 要素の配列に足した項目（`{ key, val }`）。キーごとに数え、文字の要素は文字も見せる。
    const boardKeys = new Set<string>()
    for (const p of pending) {
      try {
        for (const struct of Y.decodeUpdate(p.update).structs) {
          if (!(struct instanceof Y.Item) || struct.id.client !== me) continue
          if (struct.id.clock + struct.length <= roomHas) continue
          if (struct.content instanceof Y.ContentAny && struct.content.arr.some((e: unknown) => boardEntry(e))) {
            struct.content.arr.forEach((entry: unknown, i: number) => {
              const found = boardEntry(entry)
              if (!found || struct.id.clock + i < roomHas || boardKeys.has(found.key)) return
              boardKeys.add(found.key)
              const text = found.val.text
              if (typeof text === 'string' && text.trim() && found.val.isDeleted !== true)
                parts.push(`${text.trim()}\n`)
            })
            continue
          }
          if (struct.content instanceof Y.ContentString) {
            const chars = Array.from(struct.content.str)
            let at = struct.id.clock
            let kept = ''
            for (const ch of chars) {
              // サロゲートの対は2つの時刻を持つ（Yjs は UTF-16 の長さで数える）。
              if (at >= roomHas && !Y.isDeleted(deleted, Y.createID(me, at))) kept += ch
              at += ch.length
            }
            parts.push(kept)
          } else if (struct.content instanceof Y.ContentType && parts.length > 0 && !parts.at(-1)?.endsWith('\n')) {
            // 新しい段落などの区切り。
            parts.push('\n')
          }
        }
      } catch {
        // 読めないものは飛ばす。
      }
    }
    return { text: parts.join('').trim(), items: boardKeys.size }
  }

  function resetTracking() {
    pending = []
    pendingBytes = 0
    roomHas = 0
  }

  function onDocUpdate(update: Uint8Array, origin: unknown) {
    trackLocal(update, origin)
  }

  // ---- ためた更新を当てる ----
  function applyHeld(list: { bytes: Uint8Array; from: YProvider }[]) {
    gate?.beforeApply?.()
    for (const m of list) {
      const handler = original(m.from)
      try {
        // 前の接続（つなぎ直す前）でためた分は、その接続の「同期した」の印を立て直さない（emitSynced は今の接続だけ）。
        handler(encoding.createEncoder(), decoding.createDecoder(m.bytes), m.from, m.from === provider, MESSAGE_SYNC)
      } catch {
        console.error('room: a held update could not be applied')
      }
    }
  }

  function release() {
    if (held.length === 0) return
    const list = held
    held = []
    heldBytes = 0
    applyHeld(list)
  }

  const originals = new WeakMap<YProvider, SyncHandler>()
  const original = (p: YProvider) => originals.get(p) as SyncHandler

  /** provider の同期の受け口（messageHandlers[0]）を包む。条件 b の「通信の受け口でためる」と、受け取りの確かめ。 */
  function wrapSync(next: YProvider) {
    const handlers = (next as unknown as { messageHandlers: SyncHandler[] }).messageHandlers
    const inner = handlers[MESSAGE_SYNC]
    originals.set(next, inner)
    handlers[MESSAGE_SYNC] = (encoder, decoder, p, emitSynced, messageType) => {
      const at = decoder.pos
      const peek = decoding.clone(decoder)
      let sub: number
      let payload: Uint8Array
      try {
        sub = decoding.readVarUint(peek)
        payload = decoding.readVarUint8Array(peek)
      } catch {
        inner(encoder, decoder, p, emitSynced, messageType)
        return
      }
      if (sub === SYNC_STEP1) {
        // 部屋の状態ベクトル: 部屋が持っている自分の時刻が分かる。持っていない自分の更新を、差分（この後
        // 受け口が書く step 2）より**先に**、中身つきで送り直す（差分が先に着くと、消された中身が「消えた n 文字」
        // として入り、送り直した中身は「もう持っている」として捨てられるため）。
        try {
          acknowledge(Y.decodeStateVector(payload).get(doc.clientID) ?? 0)
          if (provider === next && pending.length > 0 && canWriteNow()) {
            const ws = (next as unknown as { ws: WebSocket | null }).ws
            for (const item of pending) ws?.send(syncUpdateMessage(item.update) as Uint8Array<ArrayBuffer>)
          }
        } catch {
          // 読めなければ、ふつうの差分だけを送る。
        }
        inner(encoder, decoder, p, emitSynced, messageType)
        return
      }
      if (sub === SYNC_STEP2 || sub === SYNC_UPDATE) {
        noteEcho(payload)
        if (gate && (held.length > 0 || gate.holding())) {
          const copy = decoder.arr.slice(at, peek.pos)
          held.push({ bytes: copy, from: next })
          heldBytes += copy.byteLength
          // 受け口は、encoder に書いたものを送り返す。種類 0 だけ（長さ 1）なら、何も送らない。
          encoding.writeVarUint(encoder, MESSAGE_SYNC)
          decoder.pos = peek.pos
          if (held.length === 1) gate.held?.()
          if (held.length > HELD_MAX_MESSAGES || heldBytes > HELD_MAX_BYTES) queueMicrotask(release)
          return
        }
        gate?.beforeApply?.()
      }
      inner(encoder, decoder, p, emitSynced, messageType)
    }
  }

  /** 書ける役割でつながっているか（閲覧の人は、自分の更新を送り直さない）。 */
  const canWriteNow = () => role !== null && canWrite(role)

  function publish(next: RoomConnectionState) {
    state = next
    options.onState?.(next)
  }

  function disconnect() {
    const previous = provider
    provider = null
    previous?.destroy()
  }

  function startJournal() {
    journal?.stop()
    journal = options.rebase ? new RebaseJournal(doc, options.rebase, isRemote) : null
  }

  function replaceDocument(reason: DiscardedText['reason'] | null) {
    if (reason) {
      const { text, items } = unsentText()
      if (items > 0) options.onDiscard?.({ text, reason, items })
      else if (text) options.onDiscard?.({ text, reason })
    }
    detachDocument().destroy()
    // 世代替えの当て直しを待っている間に、手元を捨てることになった（断られた・役割が変わった）: 当て直しはしない。
    const from = rebaseFrom
    if (from) {
      const dropped = from.journal.unsent(from.received).length
      dropRebase()
      options.onRebase?.({ reapplied: 0, dropped, generation: from.generation })
    }
    options.onDocument?.(doc, awareness)
  }

  /**
   * 今の文書を、つなぎ口から外して新しい空の文書に替え、外した文書を返す（画面には渡さない。呼ぶ側が渡す・捨てる）。
   * ためていた更新と、受け取りの控えは、外す文書のもの。
   */
  function detachDocument(): Y.Doc {
    held = []
    heldBytes = 0
    resetTracking()
    journal?.stop()
    journal = null
    const old = doc
    old.off('update', onDocUpdate)
    doc = new Y.Doc()
    doc.on('update', onDocUpdate)
    awareness = new Awareness(doc)
    startJournal()
    return old
  }

  /** 前の世代の手元が残っていれば、捨てる（当て直さずに終わるとき）。 */
  function dropRebase() {
    const from = rebaseFrom
    rebaseFrom = null
    from?.journal.stop()
    from?.doc.destroy()
  }

  /**
   * 部屋の世代が替わった（4409。TC-2）: つなぐ文書だけを新しい世代の空の文書に替え、**画面には、そろうまで前の世代の手元を
   * 見せ続ける**（そろう前の空の文書を渡すと、その間に打った分が、まだ無いシート・要素へ書かれて消える）。前の世代の手元は
   * 控え（journal）ごと残し、その間に打った分も控える。新しい世代とそろったら（`ready`）、未送信の分を当て直してから、画面を
   * 新しい文書に替える。当て直しの仕組みが無い種類（文書）は、手元を捨てて取り直す。
   */
  function rebase() {
    disconnect()
    const target = nextGeneration
    nextGeneration = null
    if (target) generation = target.generation
    if (!options.rebase || (!journal && !rebaseFrom)) {
      retry('rejected')
      return
    }
    if (rebaseFrom) {
      // そろう前に、また替わった: 画面の手元（前の前の世代）は、そのまま当て直しの元にする。つなぐ文書だけを替える。
      detachDocument().destroy()
      rebaseFrom.generation = generation ?? 0
    } else {
      const oldJournal = journal
      journal = null
      const old = detachDocument()
      if (oldJournal) {
        rebaseFrom = { doc: old, journal: oldJournal, received: target?.received, generation: generation ?? 0 }
      } else old.destroy()
    }
    if (controller.signal.aborted) return
    if (timer !== undefined) clearTimeout(timer)
    publish({ status: 'retrying', canEdit: false })
    timer = setTimeout(() => {
      timer = undefined
      void connect()
    }, 0)
  }

  /**
   * 新しい世代とそろった: 前の世代の手元の、未送信のキーの値を書き直し（書けない役割なら、捨てた数として知らせる）、画面を
   * 新しい文書に替える。
   */
  function applyRebase(canEditNow: boolean) {
    const from = rebaseFrom
    if (!from || !options.rebase) return
    rebaseFrom = null
    from.journal.stop()
    const keys = from.journal.unsent(from.received)
    let result: RebaseResult
    try {
      result = canEditNow
        ? options.rebase.apply(from.doc, doc, keys, REBASE_ORIGIN)
        : { reapplied: 0, dropped: keys.length }
    } catch {
      console.error('room: re-applying unsent changes to the new generation failed')
      result = { reapplied: 0, dropped: keys.length }
    }
    options.onDocument?.(doc, awareness, { rebased: true })
    lingerOld(from.doc)
    options.onRebase?.({ ...result, generation: from.generation })
  }

  /**
   * 画面が新しい文書に替わるまでの短い間（React が描き直すまで）に、前の世代の手元へ書かれた分を、そのつど新しい文書へ当て直す。
   * `LINGER_MS` の後に捨てる。
   */
  let lingering: { doc: Y.Doc; stop: () => void } | null = null
  function lingerOld(old: Y.Doc) {
    lingering?.stop()
    const adapter = options.rebase
    const forward = (tr: Y.Transaction) => {
      if (!adapter || !tr.local || isRemote(tr.origin) || tr.origin === REBASE_ORIGIN) return
      try {
        const keys = [...adapter.touched(tr)]
        if (keys.length > 0 && state.status === 'connected' && state.canEdit) adapter.apply(old, doc, keys, REBASE_ORIGIN)
      } catch {
        console.error('room: a late change to the previous generation could not be re-applied')
      }
    }
    old.on('afterTransaction', forward)
    const t = setTimeout(() => current.stop(), LINGER_MS)
    const current = {
      doc: old,
      stop: () => {
        clearTimeout(t)
        old.off('afterTransaction', forward)
        old.destroy()
        if (lingering === current) lingering = null
      },
    }
    lingering = current
  }

  function stop(status: 'signed-out' | 'forbidden' | 'too-large' | 'reload-required') {
    disconnect()
    publish({ status, canEdit: false })
  }

  function retry(discard: DiscardedText['reason'] | null) {
    disconnect()
    if (controller.signal.aborted) return
    if (timer !== undefined) clearTimeout(timer)
    const delay = discard ? 0 : Math.min(250 * 2 ** Math.min(failures++, 5), 8000)
    publish({ status: 'retrying', canEdit: false })
    if (discard) {
      role = null
      replaceDocument(discard)
    }
    timer = setTimeout(() => {
      timer = undefined
      void connect()
    }, delay)
  }

  async function connect() {
    try {
      const response = await fetch(`${path}-ticket`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        // 世代（TC-2）: 手元が空なら -1（どの世代でもよい）。でなければ、最後に部屋が言った世代（無ければ 0）。
        body: JSON.stringify({
          rulesVersion: myRules,
          generation: doc.store.clients.size === 0 ? -1 : (generation ?? 0),
          clientId: doc.clientID,
        }),
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (!response.ok) {
        // 一時の障害と、恒久の失効を分ける。手元の文書は、どちらでも、ここでは捨てない。
        if (response.status === 401) {
          stop('signed-out')
          return
        }
        if (response.status === 403 || response.status === 404) {
          stop('forbidden')
          return
        }
        retry(null)
        return
      }
      const ticket = readTicket(await response.json())
      if (controller.signal.aborted) return
      // 券の版は、本体の土台の版（文書の形の版は、部屋が hello で言う）。違えば、画面の束が古い。
      if (ticket.rulesVersion !== ROOM_RULES_VERSION) {
        stop('reload-required')
        return
      }
      // 閲覧で再接続するときは、オフライン中の削除だけでも手元に残さない。
      if (role !== null && (role !== ticket.role || !canWrite(ticket.role))) replaceDocument('role-changed')
      role = ticket.role
      const expectedRole = ticket.role
      const next = withoutUnloadListener(
        () =>
          new YProvider(location.host, options.artifactId, doc, {
            prefix: path,
            protocol: location.protocol === 'https:' ? 'wss' : 'ws',
            params: { ticket: ticket.ticket },
            awareness,
            connect: false,
            disableBc: true,
            ...(options.WebSocketPolyfill ? { WebSocketPolyfill: options.WebSocketPolyfill as typeof WebSocket } : {}),
          }),
      )
      provider = next
      wrapSync(next)
      let hello: Extract<RoomMessage, { type: 'hello' }> | null = null
      let roomRules = myRules
      const ready = () => {
        if (provider !== next || !hello || !next.synced) return
        failures = 0
        const canEditNow = hello.canEdit && canWrite(hello.role) && roomRules === myRules
        applyRebase(canEditNow)
        publish({
          status: 'connected',
          role: hello.role,
          canEdit: canEditNow,
          rulesVersion: roomRules,
        })
      }
      next.on('sync', ready)
      next.on('custom-message', (raw: string) => {
        if (provider !== next) return
        const message = parseRoomMessage(raw)
        if (!message) return
        switch (message.type) {
          case 'hello':
            // 部屋の形の版が、この画面より新しい: 画面の束が古い。読み込み直しを促す。
            // 部屋の形の版が、この画面より古い（段1の形のまま止めてある文書）: 読むだけでつながる。
            if (message.rulesVersion > myRules || (!message.rulesOk && message.rulesVersion === myRules)) {
              stop('reload-required')
              return
            }
            if (message.role !== expectedRole) {
              retry('role-changed')
              return
            }
            roomRules = message.rulesVersion
            hello = message
            generation = message.generation ?? 0
            ready()
            return
          case 'generation':
            // この後 4409 で閉じる。受け取りの時刻は、自分の番号のときだけ使う。
            nextGeneration =
              message.client === doc.clientID && message.received !== undefined
                ? { generation: message.generation, received: message.received }
                : { generation: message.generation }
            return
          case 'write-rejected':
            if (isFullRejection(message.reason, message.detail)) options.onCapacity?.({ level: 'full', refused: true })
            if (rejectAction(message.reason) === 'discard-and-reconnect') retry('rejected')
            else if (message.reason === 'rules-mismatch') {
              if (roomRules < myRules && hello) ready()
              else stop('reload-required')
            } else if (hello) {
              hello = { ...hello, canEdit: false }
              ready()
            }
            return
          case 'title':
            if (message.metaRev > metaRev) {
              metaRev = message.metaRev
              options.onTitle?.(message.title, message.metaRev)
            }
            return
          case 'comments':
            options.onComments?.()
            return
          case 'questions':
            options.onQuestions?.()
            return
          case 'capacity':
            options.onCapacity?.({ level: message.level, refused: false })
            return
        }
      })
      // この画面で再接続を管理する。ライブラリの再接続に期限切れの券を渡さない。
      next.on('connection-close', (event: CloseEvent | null) => {
        if (provider !== next) return
        const action = closeAction(event?.code)
        if (action === 'stop') stop('forbidden')
        else if (action === 'too-large') stop('too-large')
        else if (action === 'rebase') rebase()
        else retry(action === 'discard-and-reconnect' ? 'rejected' : null)
      })
      await next.connect()
    } catch {
      if (!controller.signal.aborted) retry(null)
    }
  }

  // 画面を閉じる・離れるときに、自分のカーソルを消す（unload の代わり。Permissions-Policy で止めていない）。
  // 戻る・進むでページの写し（bfcache）から戻ったときは、消す前のカーソルを出し直す（接続が生きていれば
  // 相手に届き、切れていれば、つなぎ直したときに届く）。
  let hidden: Record<string, unknown> | null = null
  const onPageHide = () => {
    hidden = awareness.getLocalState()
    removeAwarenessStates(awareness, [doc.clientID], 'window unload')
  }
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted || hidden === null) return
    const restore = hidden
    hidden = null
    if (awareness.getLocalState() === null) awareness.setLocalState(restore)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
  }

  doc.on('update', onDocUpdate)
  startJournal()
  options.onDocument?.(doc, awareness)
  void connect()

  return {
    get doc() {
      return doc
    },
    get awareness() {
      return awareness
    },
    get state() {
      return state
    },
    /** ためている、部屋からの更新の数。 */
    get heldCount() {
      return held.length
    },
    /** 部屋が受け取ったと分かっていない、自分の更新の数。 */
    get pendingCount() {
      return pending.length
    },
    /** 部屋の世代（hello で言った値。まだなら null。TC-2）。 */
    get generation() {
      return generation
    },
    /** 当てる前にためる口を付ける・外す（外すと、ためた分を当てる）。 */
    setGate(next: IncomingGate | null) {
      gate = next
      if (!next) release()
    },
    /** ためた更新を、届いた順に当てる。 */
    release,
    /** ログインし直した後などに、止まっている接続をもう一度始める（手元の編集は持ったまま）。 */
    reconnect() {
      if (controller.signal.aborted || provider !== null || timer !== undefined) return
      if (state.status !== 'signed-out' && state.status !== 'forbidden') return
      failures = 0
      publish({ status: 'connecting', canEdit: false })
      void connect()
    },
    destroy() {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide)
        window.removeEventListener('pageshow', onPageShow)
      }
      controller.abort()
      if (timer !== undefined) clearTimeout(timer)
      gate = null
      held = []
      disconnect()
      journal?.stop()
      dropRebase()
      lingering?.stop()
      doc.off('update', onDocUpdate)
      doc.destroy()
      publish({ status: 'closed', canEdit: false })
    },
  }
}
