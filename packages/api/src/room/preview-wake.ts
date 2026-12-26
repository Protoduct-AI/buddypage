// 部屋が、一覧のカードの下見の要約を作って D1 に書く（SPEC_thumbs_v01 5.4 (1)。TH-2）。作りは room/last-edit.ts にならう。
//
// 人の打鍵・エージェントの書き込み・版の復元は、全部、部屋の中で中身を変える。だから部屋が作れば、3つとも拾える。
//   - 中身が変わったとき（`noteChanged`）: 予定（`KV_PREVIEW_WAKE`）が無ければ、`max(今 + 30 秒, 前に書いた時刻 + 60 秒)` に予定を
//     置く。**予定がもう有れば、何もしない**（打鍵ごとに部屋の保存とアラームを書かない。snapshot.test.ts の見張りと同じ決まり）。
//   - その時刻に、部屋のアラームから（`onAlarm`）: 予定を先に消してから（作っている間の変更が、次の予定を置けるように）、今の文書から
//     要約を作る → 前に書いた要約とハッシュが同じなら **D1 に書かない**（ハッシュは部屋の保存に置く。休眠しても残る）→ 違えば書く。
//   - D1 に書けなかったら、60 秒後にもう1度。3回だめなら、やめる（1時間ごとの cron が拾う）。
//   - 保守の書き込み止め（`WRITE_FREEZE=1`）の間と、壊れた記録で編集を止めている間は、書かない（予定も置かない）。
// **タイマー（setTimeout）は使わない**（部屋は休眠する決まり）。`room/snapshot.ts` は触らない。

import { PREVIEW_VERSION } from '@app/shared/preview'

export const PREVIEW_DELAY_MS = 30_000
export const PREVIEW_MIN_GAP_MS = 60_000
export const PREVIEW_RETRY_MS = 60_000
export const PREVIEW_MAX_TRIES = 3

/** 部屋の保存（KV）の鍵: 作る予定の時刻、前に書いた記録（時刻・ハッシュ・形の版）、続けて書けなかった回数。 */
export const KV_PREVIEW_WAKE = 'alarm:preview'
export const KV_PREVIEW_WRITTEN = 'preview:written'
export const KV_PREVIEW_TRIES = 'preview:tries'

export interface PreviewBuilt {
  /** 元にした中身の改訂番号。 */
  rev: number
  /** 要約の JSON（空・作れなければ null）。 */
  json: string | null
}

export interface PreviewWakeDeps {
  now(): number
  /** 今の文書から要約を作る（待たない）。 */
  build(): PreviewBuilt
  /** D1 に書く（失敗したら例外）。 */
  write(w: { rev: number; v: number; json: string | null; at: number }): Promise<void>
  kv: { get(key: string): string | null; set(key: string, value: string): void; delete(key: string): void }
  /** アラームをかけ直してほしい（部屋が `KV_PREVIEW_WAKE` を読んで、いちばん早い用事に入れる）。 */
  rearm(): void
  /** 部屋の保存に触ってよいか（立て直し・完全削除の最中は触らない）。 */
  writable(): boolean
  /** 書き込み止め・壊れた記録で、編集を止めているか（止めている間は書かない）。 */
  frozen(): boolean
}

interface Written {
  at: number
  hash: string
  v: number
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class PreviewWake {
  constructor(private readonly deps: PreviewWakeDeps) {}

  /** 中身が変わった。予定が無ければ置く（有れば何もしない）。 */
  noteChanged(): void {
    const d = this.deps
    if (!d.writable() || d.frozen()) return
    try {
      if (d.kv.get(KV_PREVIEW_WAKE) !== null) return
      const last = this.#written()
      const at = Math.max(d.now() + PREVIEW_DELAY_MS, last ? last.at + PREVIEW_MIN_GAP_MS : 0)
      d.kv.set(KV_PREVIEW_WAKE, String(Math.floor(at)))
      d.rearm()
    } catch {
      console.error('room: scheduling the list preview failed')
    }
  }

  /** 予定の時刻（無ければ null）。 */
  wake(): number | null {
    let raw: string | null
    try {
      raw = this.deps.writable() ? this.deps.kv.get(KV_PREVIEW_WAKE) : null
    } catch {
      return null
    }
    const n = Number(raw)
    return raw !== null && Number.isFinite(n) && n > 0 ? n : null
  }

  /** アラームが鳴った。時刻が来ていれば作って書く。 */
  async onAlarm(): Promise<void> {
    const d = this.deps
    const wake = this.wake()
    if (wake === null || wake > d.now()) return
    // 予定を先に消す（作っている間・書いている間の変更は、次の予定を置ける）。
    d.kv.delete(KV_PREVIEW_WAKE)
    if (d.frozen()) return
    let built: PreviewBuilt
    try {
      built = d.build()
    } catch {
      console.error('room: building the list preview failed')
      built = { rev: 0, json: null }
    }
    const hash = await sha256(built.json ?? '')
    const last = this.#written()
    if (last && last.hash === hash && last.v === PREVIEW_VERSION) {
      d.kv.delete(KV_PREVIEW_TRIES)
      return
    }
    const at = d.now()
    try {
      await d.write({ rev: built.rev, v: PREVIEW_VERSION, json: built.json, at })
    } catch {
      console.error('room: saving the list preview failed')
      if (!d.writable()) return
      const tries = (Number(d.kv.get(KV_PREVIEW_TRIES)) || 0) + 1
      if (tries >= PREVIEW_MAX_TRIES) {
        // やめる（1時間ごとの cron が拾う）。
        d.kv.delete(KV_PREVIEW_TRIES)
        return
      }
      d.kv.set(KV_PREVIEW_TRIES, String(tries))
      // 書いている間に変更が来て、もう予定があれば、それに任せる。
      if (d.kv.get(KV_PREVIEW_WAKE) === null) {
        d.kv.set(KV_PREVIEW_WAKE, String(Math.floor(d.now() + PREVIEW_RETRY_MS)))
        d.rearm()
      }
      return
    }
    if (!d.writable()) return
    d.kv.set(KV_PREVIEW_WRITTEN, JSON.stringify({ at, hash, v: PREVIEW_VERSION } satisfies Written))
    d.kv.delete(KV_PREVIEW_TRIES)
  }

  #written(): Written | null {
    let raw: string | null
    try {
      raw = this.deps.kv.get(KV_PREVIEW_WRITTEN)
    } catch {
      return null
    }
    if (raw === null) return null
    try {
      const p = JSON.parse(raw) as Partial<Written>
      if (typeof p.at !== 'number' || typeof p.hash !== 'string' || typeof p.v !== 'number') return null
      return { at: p.at, hash: p.hash, v: p.v }
    } catch {
      return null
    }
  }
}
