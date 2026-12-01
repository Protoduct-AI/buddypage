// 部屋が「最後に直した人」を記録して、D1 の文書の行へ送る（T2a-11。SPEC v05 の T2a-11 の行）。
//
// 本文が変わるのは部屋の中だけなので、部屋が記録する。記録するのは3つ:
//   - 人の更新（画面の打鍵）。文書が実際に変わったときだけ。
//   - エージェントの書き込み（`/internal/edit`。本体が「誰か」の列を添える）。
//   - 版の復元（`/internal/snapshot` の restore。頼んだ人）。
// サーバーの手当て（ID の付け直し、保留の片づけ、形の変換、文字を救う入れ直し）は記録しない。
//
// D1 に打鍵ごとに書かない（間引き）:
//   - 同じ人が書き続けている間は、前に送った時刻から `sameMs`（既定60秒）たった後の打鍵で1回。止まったら、最後の
//     記録は、次に鳴る部屋のアラーム（版の写しの予定。最後の変更から最大5分）で送る。**1人の打鍵では、アラームを
//     書き直さない**（直しの一覧の 30 の決まり。snapshot.test.ts の見張り）。だれが直したかは最初の打鍵で送って
//     あるので、遅れるのは時刻だけ（最大 sameMs ＋ 版の写しの待ち）。
//   - 直した人が替わったら、前に送ってから `switchMs`（既定5秒）を空けて送る（2人が同時に打っても、5秒に1回まで）。
//     このときは、送る時刻を部屋のアラームの用事にする（一覧に、前の人が長く残らないように）。
//   - エージェントの書き込みと復元は、すぐ送る（数が少なく、一覧にすぐ出したい）。
// **タイマー（setTimeout）は使わない**（部屋は休眠する決まり。room-restored.test.ts の見張り）。後追いと送り直しは、
// 部屋のアラームの用事（`KV_LAST_EDIT_WAKE` の時刻）にする。待っている記録は部屋の保存（KV）にも置く: 休眠や
// 入れ替わりでメモリーが消えても、だれが直したかは失わない（時刻は、保存に置いた時点の値。最大 `sameMs` 前）。
// 保存に書くのは、待ち始めと、直した人が替わったときだけ（同じ人の打鍵ごとには書かない）。替わったときの書き直しも
// `switchMs` に1回まで（2人が同時に打つと、主体が打鍵ごとに替わるため。最新はメモリーにあり、送る時刻のアラームで
// 送る。部屋が落ちたときに失うのは、最大 `switchMs` 分の「だれ」だけ。コードレビュー1回目の指摘）。
//
// 一覧では、いちばん新しい記録だけが要る。古い記録の送り直しは、D1 の側で、新しい記録を上書きしない
// （lib/last-editor.ts の `lastEditStatement`）。

import { type EditorActor, asEditor, sameEditor } from '../lib/last-editor'

export const LAST_EDIT_SAME_MS = 60_000
export const LAST_EDIT_SWITCH_MS = 5_000
/** 送れなかったとき、アラームで送り直すまでの間。 */
export const LAST_EDIT_RETRY_MS = 60_000

/** 部屋の保存（KV）の鍵: 待っている記録と、それを送るアラームの時刻。 */
export const KV_LAST_EDIT = 'last-edit:pending'
export const KV_LAST_EDIT_WAKE = 'alarm:last-edit'

interface Noted {
  actor: EditorActor
  at: number
}

export interface LastEditDeps {
  now(): number
  sameMs(): number
  switchMs(): number
  /** D1 に書く（失敗したら例外）。 */
  send(actor: EditorActor, at: number): Promise<void>
  kv: { get(key: string): string | null; set(key: string, value: string): void; delete(key: string): void }
  /** 答えの後も続ける仕事（部屋の `ctx.waitUntil`）。 */
  waitUntil(work: Promise<unknown>): void
  /** アラームをかけ直してほしい（部屋が `KV_LAST_EDIT_WAKE` を読んで、いちばん早い用事に入れる）。 */
  rearm(): void
  /** 部屋の保存に触ってよいか（立て直し・完全削除の最中は触らない）。 */
  writable(): boolean
}

export class LastEditRecorder {
  #pending: Noted | null = null
  #sent: Noted | null = null
  /** 最後に送れた時刻（部屋の時計）。 */
  #sentAt = Number.NEGATIVE_INFINITY
  /** 保存に置いてある記録の主体（同じなら、書き直さない）。 */
  #persisted: EditorActor | null = null
  /** 保存に置いた時刻（部屋の時計）。 */
  #persistedAt = Number.NEGATIVE_INFINITY
  #sending: Promise<void> | null = null

  constructor(private readonly deps: LastEditDeps) {}

  /** 本文が変わった。`urgent` なら、すぐ送る（エージェントの書き込み・復元）。 */
  note(actor: EditorActor, at: number, urgent = false): void {
    const d = this.deps
    this.#pending = { actor, at }
    const now = d.now()
    const due = urgent
      ? now
      : this.#sent && sameEditor(this.#sent.actor, actor)
        ? this.#sent.at + d.sameMs()
        : this.#sentAt + d.switchMs()
    if (due <= now) {
      d.waitUntil(this.flush())
      return
    }
    // 待つ。だれが直したかを保存に置く（替わったときだけ書く）。
    if (!this.#persisted) this.#persist(this.#pending)
    else if (!sameEditor(this.#persisted, actor) && now - this.#persistedAt >= d.switchMs())
      this.#persist(this.#pending)
    // 直した人が替わったときだけ、送る時刻をアラームの用事にする（早まるときだけ）。同じ人なら、次の打鍵か、次に鳴る
    // アラーム（版の写しの予定）で送る。
    const switching = !(this.#sent && sameEditor(this.#sent.actor, actor))
    if (!switching) return
    const wake = this.#wake()
    if (wake === null || wake > due) this.#setWake(due)
  }

  /** アラームが鳴った。送る時刻が来ていれば送る（待っている記録が無ければ、用事を消す）。 */
  async onAlarm(): Promise<void> {
    const wake = this.#wake()
    if (wake !== null && wake > this.deps.now()) return
    if (!this.hasWork()) {
      if (wake !== null && this.deps.writable()) this.deps.kv.delete(KV_LAST_EDIT_WAKE)
      return
    }
    await this.flush()
  }

  /** 待っている記録（メモリーか、保存）があるか。 */
  hasWork(): boolean {
    return this.#pending !== null || this.#readPersisted() !== null
  }

  /** 待っている記録を送る。送っている途中なら、それが終わってから。 */
  async flush(): Promise<void> {
    while (this.#sending) await this.#sending
    const record = this.#pending ?? this.#readPersisted()
    if (!record) return
    const d = this.deps
    let ok = false
    this.#sending = (async () => {
      try {
        await d.send(record.actor, record.at)
        ok = true
      } catch {
        console.error('room: saving the last editor failed; it will be sent again')
      }
    })()
    try {
      await this.#sending
    } finally {
      this.#sending = null
    }
    if (ok) {
      if (!this.#sent || record.at >= this.#sent.at) this.#sent = record
      this.#sentAt = d.now()
      if (this.#pending === record) this.#pending = null
      if (this.#pending === null) {
        // 待っている記録は、もう無い（保存の記録は、送ったもの以前）。
        if (d.writable()) {
          d.kv.delete(KV_LAST_EDIT)
          d.kv.delete(KV_LAST_EDIT_WAKE)
        }
        this.#persisted = null
      } else {
        // 送っている間に、次の記録が来た。間引きの決まりで、もう1度予定を立てる。
        this.note(this.#pending.actor, this.#pending.at)
      }
      return
    }
    // 送れなかった: 保存に置いて、アラームで送り直す。メモリーにも残す（次の記録が来れば、そちらが新しい）。
    this.#pending ??= record
    this.#persist(this.#pending)
    this.#setWake(d.now() + LAST_EDIT_RETRY_MS)
  }

  #wake(): number | null {
    let raw: string | null
    try {
      raw = this.deps.writable() ? this.deps.kv.get(KV_LAST_EDIT_WAKE) : null
    } catch {
      return null
    }
    const n = Number(raw)
    return raw !== null && Number.isFinite(n) && n > 0 ? n : null
  }

  #setWake(at: number): void {
    if (!this.deps.writable()) return
    try {
      this.deps.kv.set(KV_LAST_EDIT_WAKE, String(Math.floor(at)))
      this.deps.rearm()
    } catch {
      console.error('room: scheduling the last editor failed')
    }
  }

  #persist(record: Noted): void {
    if (!this.deps.writable()) return
    try {
      this.deps.kv.set(KV_LAST_EDIT, JSON.stringify(record))
      this.#persisted = record.actor
      this.#persistedAt = this.deps.now()
    } catch {
      console.error('room: keeping the last editor failed')
    }
  }

  #readPersisted(): Noted | null {
    let raw: string | null
    try {
      raw = this.deps.writable() ? this.deps.kv.get(KV_LAST_EDIT) : null
    } catch {
      return null
    }
    if (raw === null) return null
    try {
      const parsed = JSON.parse(raw) as { actor?: unknown; at?: unknown }
      const actor = asEditor(parsed.actor)
      const at = parsed.at
      if (!actor || typeof at !== 'number' || !Number.isSafeInteger(at)) return null
      return { actor, at }
    } catch {
      return null
    }
  }
}
