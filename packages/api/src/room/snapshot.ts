// 版を写す所（部屋 → R2 と D1 の `versions`）。SPEC 5.3「版を写すとき」、10.2 の T1-7a。
//
// **呼び出し口（何を受けて何を返すか）は T1-4a が決めた。中身は T1-7a が書く**（このファイルの、下の3つの関数の
// 中身だけを書き換える。型と関数の名前・引数は変えない。変えたいときは、仕様設計に言う）。
// 部屋（room.ts）は、下の3つを、決まった時に呼ぶ。部屋のほかのファイルは、T1-7a は触らない。
//
//   onContentChanged   本文が変わるたび（配った後）。「次に起こしてほしい時刻」を返す。
//   onSnapshotAlarm    その時刻に、部屋のアラームから。自動で写す（最後の変更から5分、続いていても30分）。
//   takeSnapshot       明示のきっかけ（手動、共有、復元）。本体が `requestSnapshot` で頼む。
//   beforeAgentWrite / afterAgentWrite / onAgentAlarm
//                      エージェントの作業の終わり（TV-1。SPEC_agent_versions_v01 5章）。部屋が、エージェントの書き込みの
//                      前後と、アラームから呼ぶ（下の「エージェントの作業」）。
//
// 決まり:
//   - **タイマー（setTimeout・setInterval）は使わない。** 時刻で動くものは、返した時刻に部屋がアラームをかける
//     （部屋のアラームは1つ。期限の見張りと共用なので、自分で `setAlarm` を呼ばない）。
//   - 覚えておく値（最後に写した改訂番号など）は `ctx.kv`（部屋の SQLite）に置く。部屋は休眠でメモリーを失う。
//   - 復元は、古い版の中身に戻す更新を作って `ctx.applyRoomUpdate` に渡す（人の更新と同じ
//     「確かめる → 保存する → 当てる → 配る」を通る）。文書を直接書き換えない。
//
// ---- T1-7a が決めたこと（中身） -----------------------------------------------------------------
//
// 写し方（1つの版を足す）:
//   1. 中身（Yjs の状態）と改訂番号を、**同じ瞬間に**取る（待ちをはさまない）。
//   2. R2 に置く。鍵は中身のハッシュ（lib/storage.ts の `putContent`）。**同じ中身でも毎回置き直す**
//      （完全削除の片づけと狭い窓で重なったときに、消える中身を指す行を作らないため。T1-5a のレビュー）。
//      同じ中身の版は、R2 では1つの物にまとまる（鍵が同じなので）。
//   3. D1 に1つの取引で書く: `versions` の行、`artifacts.current_version`、出来事 `version.created`、
//      （復元のときだけ）監査の記録 `version.restore`。
//   4. 行を足した後で、中身がまだあることを確かめる（`ensureContent`。無ければ置き直す）。
//   版の番号は、文書・ボードごとに1つずつ増やす。1つの部屋の中で、写しは1本の列に並べる（`inLane`）ので、
//   同じ番号を2つの写しが取り合わない。
//
// 自動で写す（部屋のアラーム）:
//   - 本文が変わると、最初の変更の時刻（`dirty`）を覚え、「最後の変更から5分」と「最初の変更から30分」の
//     早いほうに起こしてもらう。
//   - 起きたら、前に写した改訂番号より進んでいれば写す。進んでいなければ何もしない。
//   - **写しの保存に失敗したら、やり直す**: 1分、2分、4分 … 30分まで間を空ける（`retryAt`）。その間に本文が
//     変わっても、やり直しの時刻は動かさない（R2 が落ちている間に打鍵ごとに試さない。編集が続いても先送りしない）。
//     失敗しても、編集は続けられる（SPEC 9.4）。
//   - 文書・ボードが無い、ごみ箱の中、または完全に消している最中（`PURGE_CLAIMED`）なら、写さずに止める。
//   - 保守の書き込み止め（`WRITE_FREEZE=1`）の間は写さない（5分後にまた見る）。明示のきっかけも断る。
//
// 明示のきっかけ（手動、共有、エージェントの作業の終わり）は、**中身が前の版と同じでも、新しい版の行を足す**
// （だれが、いつ、何のために残したかを記録する）。中身は R2 で1つにまとまる。
//
// 復元（`restore`）:
//   - 戻す先の版の写しを R2 から読み、ハッシュが行と合うことを確かめる。
//   - 「古い版の上に、その後の変更を全部当ててから、取り消す」ことで、今の文書を古い版の中身に戻す更新を作る
//     （Yjs の UndoManager。文書全体が範囲）。それを `ctx.applyRoomUpdate` に渡す（人の更新と同じ検査を通る）。
//   - 戻した後の中身を、きっかけ `restore`、復元元つきの**新しい版**として足す。前の版は、どれも書き換えない。
//   - 管理者の修復で「最後の正常な写し」に戻すのは、部屋の記録の中の話（T1-4b の repair.ts）。保存した版への
//     復元は、修復で編集止めを解いた後に、この道で行う（止めている間は `frozen` で断られる）。

import { type ArtifactKind, ROOM_RULES_VERSION, slidesHtmlOnly } from '@app/shared'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import * as Y from 'yjs'
import { type ActorColumns, SYSTEM_ACTOR } from '../db/actor'
import { primaryDb } from '../db/client'
import { appendEventStatement } from '../db/comments'
import { artifacts, attachments, auditLog, versions } from '../db/schema'
import { boardRestoreUpdate } from '../board/content'
import { slideImageRefs, SlidesRestoreConvertError, slidesRestoreUpdate } from '../slides/content'
import { pageRestoreUpdate } from '../page/content'
import { sheetRestoreUpdate } from '../sheet/content'
import { sheetRulesStamp } from '@app/sheet'
import { replaceContentUpdate } from '../doc/convert/build'
import { plainTextToNodes } from '../doc/convert/plain'
import { docForm, legacyText, withVersionDoc } from '../doc/read/form'
import { attachmentRefsIn } from '../lib/attachments'
import { batchAll } from '../lib/d1'
import type { AuditAction } from '../lib/audit'
import { ensureContent, putContent, sha256HexOfBytes } from '../lib/storage'
import { type EditorActor, asEditor, sameEditor } from '../lib/last-editor'
import type { Bindings } from '../types'
import { ROOM_PATH, roomRequest, roomStub } from './wire'
import { encodeWithoutPending } from './pending'

/** 版のきっかけ（`versions.trigger` と同じ言葉）。 */
export type SnapshotTrigger = 'auto' | 'manual' | 'share' | 'agent_done' | 'restore'

/** 部屋が作った更新を、部屋に入れた結果。 */
export type RoomUpdateResult =
  | { ok: true; rev: number }
  /** 断った（中身の検査、大きさ、編集を止めている）。何も書いていない。 */
  | { ok: false; reason: 'malformed' | 'content' | 'too-large' | 'too-many-parts' | 'frozen'; detail?: string }
  /** 保存できなかった。何も書いていない。 */
  | { ok: false; reason: 'save-failed' }
  /** 当てられず、取引は取り消された。部屋は、保存から立て直す。 */
  | { ok: false; reason: 'resetting' }

/** 部屋が、版を写す所に渡すもの。 */
export interface SnapshotContext {
  env: Bindings
  /** 文書・ボードの ID。 */
  artifactId: string
  /** 種類。まだ1度もつないでいない部屋では null。 */
  kind: ArtifactKind | null
  /** 今の時刻（ミリ秒）。 */
  now: number
  /** 今の改訂番号（SPEC 5.3）。 */
  rev: number
  /** 呼んだ時点の改訂番号（`rev` は文脈を作った時の値。待ちの後に照らすときに使う。T2a-13）。 */
  currentRev?: () => number
  /** 部屋の記録が壊れていて、編集を止めているか（T1-4b）。止めている間は版を写さない（欠けた中身を版にしない）。 */
  damaged: boolean
  /**
   * 今の中身の決まりの版（T2a-2。文書は形ごと: 段1の素の文字 1、エディターの形 2。ボードは 1）。写した版の
   * `content_format` に入れる（記録。古い形の版かどうかの見分けは、中身で行う）。
   */
  rulesVersion: number
  /** 今の文書。**読むだけ。** */
  doc: Y.Doc
  /** 今の中身（Yjs の状態。段1の版の写しの形）。大きいので、要るときだけ呼ぶ。 */
  encodeState(): Uint8Array
  /** 部屋が作った更新を入れる（復元）。 */
  applyRoomUpdate(update: Uint8Array): RoomUpdateResult
  /** エージェントの書き込みが「落ち着いた」とみなす時間（TV-1。部屋の調整値。無ければ `AGENT_DONE_QUIET_MS`）。 */
  agentQuietMs?: number
  /** 部屋の SQLite に置く、文字の値（キーは、部屋の側で `snapshot:` を頭に付ける）。 */
  kv: {
    get(key: string): string | null
    set(key: string, value: string): void
    delete(key: string): void
  }
}

/** 本体から部屋への、版を写す頼み。 */
export interface SnapshotRequest {
  trigger: Exclude<SnapshotTrigger, 'auto'>
  /** だれがしたか（`db/actor.ts` の `actorOf(person)`）。 */
  actor: ActorColumns
  /** 復元元の版の番号（きっかけが `restore` のときだけ）。 */
  restoredFrom?: number
  /**
   * 頼みの印（冪等キーが付いた要求だけ。lib/idempotency.ts の `IdempotentRun.mark`。16進64字）。部屋は
   * 「印 → 版の番号」を24時間覚え、同じ印の2回目は、写さずに同じ版の番号を返す（直しの一覧の 1）。
   */
  mark?: string
  /**
   * 直し L（SPEC v04 10.2a の1。仕様設計の了承で足した任意の項目）: 複製の前に頼む。まだ版になっていない変更が
   * 無く、版が1つ以上あるときは、写さずに `{ ok: true, unchanged: true }` を返す（経路は元の今の版を写す）。
   * 変更があるとき・版が無いときは、**自動の写しの前倒し**として写す（きっかけ 'auto'、作った人は付けない。
   * 頼んだ人の `trigger`・`actor` は使わない）。その後の自動の写しとは二重にならない（同じ改訂番号は写さない）。
   */
  onlyIfChanged?: true
  /**
   * T2a-13（復元だけ）: 当てる直前に照らす `meta_rev`（本体が判定した時の値。承認の実行では、承認に結びつけた値）。
   * 違えば、判定・承認の後に共有か題が変わった（`conflict` / `meta_rev_changed`）。文書の改訂番号には結びつけない
   * （復元の結果は「中身が版 N になる」で、承認の後の人の変更によらない。その変更は、戻す前に版として写す）。
   */
  expect?: { metaRev: number }
  /** T2a-13（復元だけ）: 承認つきの復元。監査の記録の細目に、承認の ID と承認した人を入れる。 */
  approval?: { id: string; approvedBy: string }
}

export type SnapshotResult =
  | {
      ok: true
      versionNo: number
      rev: number
      /**
       * 復元だけ（TC-8。SPEC v08 の A8）: **戻す直前の中身を写した版の番号**。画面の「元に戻す」は、この版へ戻す。
       * 同じ印の2回目（覚えた答え）など、分からないときは null か、項目が無い（画面は版の一覧から選ぶ前の決め方に戻る）。
       */
      before?: number | null
    }
  /** `onlyIfChanged` の頼みで、前の版から変わっていなかった（写していない）。 */
  | { ok: true; unchanged: true; rev: number }
  /** まだ作っていない（T1-7a が書くまでの答え）、部屋に届かなかった、保存に失敗した、頼みの形がおかしい。 */
  | { ok: false; reason: 'not_implemented' | 'unreachable' | 'storage_failed' | 'bad_request'; detail?: string }
  /** T2a-13: `expect` の番号が合わなかった（何も書いていない）。 */
  | { ok: false; reason: 'conflict'; detail: 'meta_rev_changed' }

// ---------------------------------------------------------------------------------------------
// 数字と言葉（T1-7a が決めた。SPEC 5.3 の推測の数字を、そのまま採った）
// ---------------------------------------------------------------------------------------------

/** 最後の変更から、これだけ動きが無ければ写す。 */
export const SNAPSHOT_IDLE_MS = 5 * 60_000
/**
 * 本文の変更のたびの写しの予定は、これ以上遅くなるときだけ書き直す（room.ts。打鍵ごとに書かない。直しの一覧の 30）。
 */
export const SNAPSHOT_WAKE_SLACK_MS = 30_000
/** 変更が続いていても、最初の変更から、これだけ経てば写す。 */
export const SNAPSHOT_MAX_DIRTY_MS = 30 * 60_000
/** 自動の写しに失敗したときの、最初のやり直しまでの間。失敗が続くたびに倍にする。 */
export const SNAPSHOT_RETRY_BASE_MS = 60_000
/** やり直しの間の上限。 */
export const SNAPSHOT_RETRY_MAX_MS = 30 * 60_000

/** 写しの形（`versions.content_format`）。Yjs の状態（update v1）と、そのときの中身の決まりの版（T2a-2 から文書ごと）。 */
export const snapshotContentFormat = (rulesVersion: number) => `yjs-update-v1;rules=${rulesVersion}`
/** 段1の形の写しの形。 */
export const SNAPSHOT_CONTENT_FORMAT = snapshotContentFormat(ROOM_RULES_VERSION)
/**
 * シートの写しの形（TS-2。v07 S12「版の写しにも IronCalc の版を入れる」）: `yjs-update-v1;rules=<シートの決まりの版>;engine=ironcalc-<版>`。
 * 戻せる形の見分け（`yjs-update-v1` で始まる）は同じ。
 */
export function sheetContentFormat(): string {
  const stamp = sheetRulesStamp()
  return `${snapshotContentFormat(stamp.rules)};engine=ironcalc-${stamp.engine}`
}
/** 頼みの印を覚える長さ（冪等キーの結果と同じ24時間。lib/idempotency.ts の `IDEMPOTENCY_TTL_MS`）。 */
export const SNAPSHOT_MARK_TTL_MS = 24 * 60 * 60 * 1000
/** 頼みの印を覚える `ctx.kv` のキーの頭（部屋が `snapshot:` を頭に付ける）。部屋が期限切れを消す。 */
export const SNAPSHOT_MARK_PREFIX = 'mark:'
const MARK_PATTERN = /^[0-9a-f]{64}$/

/** 復元で読める形の頭。 */
const RESTORABLE_FORMAT = /^yjs-update-v1(;|$)/
/** R2 に置くときの種類。 */
const SNAPSHOT_MEDIA_TYPE = 'application/octet-stream'
/** 出来事の種類（routes/events.ts の決まり `<もの>.<したこと>`）。 */
export const VERSION_EVENT = 'version.created'
/** 監査の記録の言葉（復元だけ残す。SPEC 5.2「復元」）。 */
export const VERSION_RESTORE_AUDIT = 'version.restore' satisfies AuditAction

/** `ctx.kv` のキー（部屋が `snapshot:` を頭に付ける）。 */
const KV = {
  /** いちばん新しい版の、写したときの改訂番号。 */
  rev: 'rev',
  /**
   * `rev` の中身を写した版の番号（TC-8）。復元が「戻す直前の中身の版」を答えるのに使う。`rev` と組で書く。この鍵が無い部屋
   * （前の版の部屋）は、次の復元で今の中身を写して番号を得る（下の `restore`）。
   */
  version: 'version',
  /** まだ版になっていない、最初の変更の時刻。 */
  dirty: 'dirty',
  /** 自動の写しが、続けて失敗した回数。 */
  failures: 'failures',
  /** この時刻より前には、自動の写しをやり直さない。 */
  retryAt: 'retry-at',
  /** 開いているエージェントの作業（TV-1。JSON の `AgentWork`）。 */
  agent: 'agent-work',
  /** 版が1つも無い間に、人が本文を変えた印（TV-1 の R1「版が無く、中身が空でない」）。 */
  touched: 'touched',
} as const

// ---------------------------------------------------------------------------------------------
// D1 と R2（テストが差し替える所）
// ---------------------------------------------------------------------------------------------

/** 版の写しが読み書きする R2 の部分。 */
export type SnapshotBucket = Pick<R2Bucket, 'put' | 'head' | 'get'>

/**
 * 版の写しが使う D1 と R2。本物は、部屋の束ね（`env.DB` を主だけに向けたもの、`env.FILES`）。
 * **テストだけが差し替える**（部屋の偽の実行環境には D1 の束ねが無いため）。
 */
export const snapshotIo: {
  db(env: Bindings): DrizzleD1Database
  bucket(env: Bindings): SnapshotBucket
} = {
  db: (env) => primaryDb(env.DB),
  bucket: (env) => env.FILES,
}

// ---------------------------------------------------------------------------------------------
// 部屋が呼ぶ3つ
// ---------------------------------------------------------------------------------------------

/**
 * 本文が変わるたびに、部屋が呼ぶ（配った後）。**同期の関数**（待たせない）。
 * 返すのは「次に起こしてほしい時刻（ミリ秒）」。起こさなくてよければ null。
 */
export function onContentChanged(ctx: SnapshotContext, byPerson = false): number | null {
  // TV-1: 版がまだ無い部屋で、人が書いた（部屋が入れた最初の空の中身と分ける）。版ができた後は読まない。
  if (byPerson && ctx.kv.get(KV.rev) === null && ctx.kv.get(KV.touched) === null) ctx.kv.set(KV.touched, '1')
  // 部屋の SQLite への書き込みは、まだ版になっていない変更の「最初の1回」だけ（打鍵ごとには書かない）。
  let dirty = readNumber(ctx, KV.dirty)
  if (dirty === null) {
    dirty = ctx.now
    ctx.kv.set(KV.dirty, String(dirty))
  }
  return wakeFor(ctx, ctx.now, dirty)
}

/**
 * `onContentChanged`・`onSnapshotAlarm` が返した時刻に、部屋のアラームから呼ばれる。
 * 返すのは、次に起こしてほしい時刻。失敗して例外になったら、部屋は1分後にもう一度呼ぶ（編集は続けられる）。
 */
export async function onSnapshotAlarm(ctx: SnapshotContext): Promise<number | null> {
  // 前に写した所から進んでいなければ、写すものは無い。
  if (ctx.rev <= (readNumber(ctx, KV.rev) ?? -1)) {
    clearPending(ctx)
    return null
  }
  // TV-1（レビュー1の任意2）: エージェントの作業が開いている間は、自動の写しを、作業の版の後まで待たせる（先に自動で写すと、
  // エージェントの書き込みが札の無い版に入る。作業は最長30分と、やり直しの間で終わる）。
  // 作業の時刻がもう過ぎている（書き込み止め・やり直しの待ち）ときは待たせない（空回りさせない。レビュー2の必須1）。
  const work = readWork(ctx)
  const due = work === null ? null : agentWake(ctx, work)
  if (due !== null && !ctx.damaged && due > ctx.now) return due + 1
  // 保守の書き込み止めの間は、D1 にも R2 にも書かない。変更の印は残したまま、あとで起こしてもらう。
  if (writeFrozen(ctx)) return ctx.now + SNAPSHOT_IDLE_MS
  // 壊れた記録で編集を止めている間は、自動でも写さない（変更の印は残す。修復で部屋が立て直された後に、
  // 次の変更で起こし直される）。
  if (ctx.damaged) return null
  // 中身と番号は、ここで（待つ前に）取る。中身が指す画像も、同じ瞬間に（T2a-7）。
  const captured: Captured = { bytes: ctx.encodeState(), rev: ctx.rev, images: versionImageRefs(ctx) }
  const dirty = takeDirty(ctx)
  return inLane(ctx.artifactId, async () => {
    let written: Written
    try {
      written = await writeVersion(ctx, captured, {
        trigger: 'auto',
        actor: SYSTEM_ACTOR,
        restoredFrom: null,
        mark: null,
      })
    } catch {
      // 本文は記録に出さない。
      console.error('snapshot: saving an automatic version failed; it will be retried')
      putDirtyBack(ctx, dirty ?? ctx.now)
      const failures = (readNumber(ctx, KV.failures) ?? 0) + 1
      const retryAt = ctx.now + retryDelay(failures)
      ctx.kv.set(KV.failures, String(failures))
      ctx.kv.set(KV.retryAt, String(retryAt))
      return retryAt
    }
    if (written.gone) {
      // 文書・ボードが無い、または完全に消している最中。もう起こさない。
      clearPending(ctx)
      return null
    }
    noteSaved(ctx, captured.rev, written.versionNo)
    // 写している間に、また変わったかもしれない（そのときは `dirty` が入っている）。
    const again = readNumber(ctx, KV.dirty)
    return again === null ? null : wakeFor(ctx, again, again)
  })
}

/** 明示のきっかけで、版を写す。 */
export async function takeSnapshot(ctx: SnapshotContext, request: SnapshotRequest): Promise<SnapshotResult> {
  const parsed = parseRequest(request)
  if (!parsed) return { ok: false, reason: 'bad_request', detail: 'request' }
  // 保守の書き込み止め（SPEC 6.1）。本体の経路も断っているが、部屋でも書かない。
  if (writeFrozen(ctx)) return { ok: false, reason: 'storage_failed', detail: 'write_frozen' }
  // 壊れた記録で編集を止めている部屋は、写さない・戻さない。欠けた中身が「最新」の版になり、公開リンクや
  // 復元で外に出るのを防ぐ（経路は 503 room_frozen で答える）。修復の後に、もう1度頼んでもらう。
  if (ctx.damaged) return { ok: false, reason: 'storage_failed', detail: 'apply_frozen' }
  // 同じ印の2回目（前の答えを受け取れずに、経路が送り直した）。写さずに、同じ版の番号を返す。
  const known = recallMark(ctx, parsed.mark)
  if (known) return known
  if (parsed.trigger === 'restore') {
    return inLane(
      ctx.artifactId,
      async () => (await settleMark(ctx, parsed.mark)) ?? keepMark(ctx, parsed.mark, await restore(ctx, parsed)),
    )
  }
  // 直し L: 前の版から進んでいなければ、写さない（版が1つ以上あるときだけ。無ければ、今の中身を版にする）。
  if (parsed.onlyIfChanged) {
    const saved = readNumber(ctx, KV.rev)
    if (saved !== null && ctx.rev <= saved) return { ok: true, unchanged: true, rev: ctx.rev }
  }
  // 中身と番号は、ここで（列に並ぶ前に）取る。頼まれた時点の中身を写す。中身が指す画像も、同じ瞬間に（T2a-7）。
  const captured: Captured = { bytes: ctx.encodeState(), rev: ctx.rev, images: versionImageRefs(ctx) }
  const dirty = takeDirty(ctx)
  return inLane(ctx.artifactId, async () => {
    // 列で待つ間に、同じ印の先の頼みが写し終えた（または、前の部屋が書きかけのまま落ちた。直しの一覧の 61）。
    const known = await settleMark(ctx, parsed.mark)
    if (known) {
      putDirtyBack(ctx, dirty)
      return known
    }
    let written: Written
    try {
      written = await writeVersion(ctx, captured, parsed)
    } catch {
      console.error('snapshot: saving a version failed')
      putDirtyBack(ctx, dirty)
      return { ok: false, reason: 'storage_failed', detail: 'version_write' }
    }
    if (written.gone) {
      putDirtyBack(ctx, dirty)
      return { ok: false, reason: 'bad_request', detail: 'artifact_gone' }
    }
    noteSaved(ctx, captured.rev, written.versionNo)
    return keepMark(ctx, parsed.mark, { ok: true, versionNo: written.versionNo, rev: captured.rev })
  })
}

/**
 * 部屋が、修復の後・ごみ箱から戻った後に呼ぶ（直しの一覧の 2）。今の改訂番号が、前に写した番号より進んで
 * いれば、「まだ版になっていない変更」の印を付け直し、起こしてほしい時刻を返す。進んでいなければ null。
 * （ごみ箱の中では写さずに印を消し、壊れた記録の間は起こさないので、次の変更まで写しが起きなかった。）
 */
export function onRoomReopened(ctx: SnapshotContext): number | null {
  if (ctx.rev <= (readNumber(ctx, KV.rev) ?? 0)) return null
  let dirty = readNumber(ctx, KV.dirty)
  if (dirty === null) {
    dirty = ctx.now
    ctx.kv.set(KV.dirty, String(dirty))
  }
  return wakeFor(ctx, ctx.now, dirty)
}

// 頼みの印の覚え方（直しの一覧の 1 と 61）:
//   書き終えた印   `<版の番号>:<改訂番号>:<期限>`（復元は `:b<戻す直前の版の番号>` を足す。TC-8）
//   書きかけの印   `<版の番号>:<改訂番号>:<期限>:pending:<版の行の created_at>`
// 版の行（D1）と部屋の SQLite は、1つの取引にできない。だから、D1 に書く**前に**「書きかけ」を覚え、書けたら
// 「書き終えた」に書き換える。D1 に書いた後、書き換える前に部屋が落ちた（または D1 の答えだけが届かなかった）
// ときは、同じ印の次の頼みが、列の中で D1 に「その番号・改訂番号・時刻の行があるか」を聞いて決める（`settleMark`）。
// 行があれば、その版を返す（2つ目を作らない）。無ければ、書きかけを消して、ふつうに写す。
// 前提: 部屋の SQLite への書き込みは、D1 への呼び出しより先に確定する（Durable Objects の出口の門＝output gate が、
// 書き込みの確定まで外への呼び出しを止める）。本物の環境では、まだ確かめていない（T1-2b）。
// 3つ目の欄が期限なのは、部屋の片づけ（room.ts の `#sweepSnapshotMarks`）が、どちらの形も同じに読むため。
const PENDING = 'pending'

/** 覚えている、書き終えた印の答え。無い・期限切れ・書きかけなら null。 */
function recallMark(ctx: SnapshotContext, mark: string | null): SnapshotResult | null {
  if (mark === null) return null
  const value = ctx.kv.get(`${SNAPSHOT_MARK_PREFIX}${mark}`)
  if (value === null) return null
  const parts = value.split(':')
  if (parts[3] === PENDING) return null
  const [versionNo, rev, expiresAt] = parts.slice(0, 3).map(Number)
  if (!(expiresAt > ctx.now) || !Number.isSafeInteger(versionNo) || !Number.isSafeInteger(rev)) return null
  const before = parts[3]?.startsWith('b') ? Number(parts[3].slice(1)) : Number.NaN
  return Number.isSafeInteger(before) ? { ok: true, versionNo, rev, before } : { ok: true, versionNo, rev }
}

/** D1 に書く前に、「この印で、この番号の版を書きかけている」と覚える（直しの一覧の 61）。 */
function rememberPending(ctx: SnapshotContext, mark: string, versionNo: number, rev: number, createdAt: number): void {
  ctx.kv.set(
    `${SNAPSHOT_MARK_PREFIX}${mark}`,
    `${versionNo}:${rev}:${ctx.now + SNAPSHOT_MARK_TTL_MS}:${PENDING}:${createdAt}`,
  )
}

/**
 * 列の中で（同じ部屋の写しが、ほかに書いていない時に）印を決める。書き終えた印なら、その答え。書きかけなら、
 * D1 に行があるかを聞いて、あれば書き終えた印にして返し、無ければ書きかけを消して null（ふつうに写す）。
 * D1 に聞けなければ、写さずに断る（同じ印で、あとでやり直せる）。
 */
async function settleMark(ctx: SnapshotContext, mark: string | null): Promise<SnapshotResult | null> {
  const done = recallMark(ctx, mark)
  if (done || mark === null) return done
  const key = `${SNAPSHOT_MARK_PREFIX}${mark}`
  const parts = (ctx.kv.get(key) ?? '').split(':')
  if (parts[3] !== PENDING) return null
  const [versionNo, rev, expiresAt] = parts.map(Number)
  const createdAt = Number(parts[4])
  const readable = [versionNo, rev, createdAt].every(Number.isSafeInteger)
  if (!(expiresAt > ctx.now) || !readable) {
    ctx.kv.delete(key)
    return null
  }
  let found: unknown[]
  try {
    const db = snapshotIo.db(ctx.env)
    found = await db
      .select({ versionNo: versions.versionNo })
      .from(versions)
      .where(
        and(
          eq(versions.artifactId, ctx.artifactId),
          eq(versions.versionNo, versionNo),
          eq(versions.rev, rev),
          eq(versions.createdAt, createdAt),
        ),
      )
      .limit(1)
  } catch {
    console.error('snapshot: checking a half-written request mark failed')
    return { ok: false, reason: 'storage_failed', detail: 'mark_check' }
  }
  if (found.length > 0) return keepMark(ctx, mark, { ok: true, versionNo, rev })
  ctx.kv.delete(key)
  return null
}

/** 写せた答えを、印で覚える（印があるときだけ）。断った答えは覚えない（同じ印でやり直せる）。 */
function keepMark(ctx: SnapshotContext, mark: string | null, result: SnapshotResult): SnapshotResult {
  if (mark !== null && result.ok && 'versionNo' in result) {
    const before = typeof result.before === 'number' && Number.isSafeInteger(result.before) ? `:b${result.before}` : ''
    ctx.kv.set(
      `${SNAPSHOT_MARK_PREFIX}${mark}`,
      `${result.versionNo}:${result.rev}:${ctx.now + SNAPSHOT_MARK_TTL_MS}${before}`,
    )
  }
  return result
}

/**
 * 本体（routes/versions.ts、routes/shares.ts、MCP の道具）から、部屋に版を写すよう頼む。
 * 権限の確かめは、呼ぶ側が先に済ませる（部屋は、ここでは権限を聞かない）。
 * ここは T1-4a が書いた（T1-7a は、そのまま使う）。
 */
/** 写した答え（「変わっていない」を除く）。`onlyIfChanged` を付けない頼みの答えは、いつもこれ。 */
export type SnapshotWritten = Exclude<SnapshotResult, { unchanged: true }>

/** 部屋に版を写させる。`onlyIfChanged` を付けたときだけ「変わっていない」が返りうる（直し L）。 */
export function requestSnapshot(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  request: SnapshotRequest & { onlyIfChanged: true },
): Promise<SnapshotResult>
export function requestSnapshot(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  request: Omit<SnapshotRequest, 'onlyIfChanged'>,
): Promise<SnapshotWritten>
export async function requestSnapshot(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  request: SnapshotRequest,
): Promise<SnapshotResult> {
  let res: Response
  try {
    res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.snapshot, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      }),
    )
  } catch {
    return { ok: false, reason: 'unreachable' }
  }
  if (!res.ok) return { ok: false, reason: 'unreachable', detail: `status ${res.status}` }
  return (await res.json()) as SnapshotResult
}

// ---------------------------------------------------------------------------------------------
// エージェントの作業（TV-1。SPEC_agent_versions_v01 5章）
// ---------------------------------------------------------------------------------------------
//
// 同じ主体（`sameEditor`）のエージェントの、続いた書き込みを「作業」として部屋の SQLite に覚える（休眠してもなくさない）。
//   R1 作業が無い時にエージェントが書く: まだ版になっていない変更があれば、当てる前の中身を「自動」の版にする。
//   R2 書き込みが通った後: 作業を開く・最後の時刻を進める。起こす時刻 = min(最後 + 60秒, 始まり + 30分)。
//   R3 その時刻に: 前に写した所から進んでいれば、きっかけ `agent_done`・主体 = 作業の主体で写して閉じる。
//   R4 別の主体のエージェントが書く: 前の作業を、当てる前の中身で `agent_done` として写して閉じ、新しい作業を開く。
//   R5 人の書き込みでは、何もしない（ここは呼ばれない）。
//   R7 写しに失敗: 作業を残し、自動の写しと同じ間でやり直す。R1・R4 の写しの失敗は、あきらめる（後の版に入る）。
//   R8 ごみ箱・完全に消している最中・壊れた記録では写さず、作業を閉じる。書き込み止めの間は後で見る。
// タイマーは使わない。起こす時刻は部屋が `alarm:agent-done` に置き、1つのアラームの用事にする。

/** エージェントの書き込みが落ち着いたとみなす時間（仮の決め。SPEC_agent_versions_v01 12章の1）。 */
export const AGENT_DONE_QUIET_MS = 60_000

interface AgentWork {
  actor: EditorActor
  /** 作業の始まり。 */
  start: number
  /** 最後の書き込み。 */
  last: number
  /**
   * エージェントが最後に書いた後の改訂番号。前に写した番号がこれより前のときだけ、エージェントの版にする（レビュー1の必須1:
   * 途中で手動・共有などの版ができ、その後に人だけが打った分を、エージェントの札の版にしない）。
   */
  agentRev: number
  /** 写しが続けて失敗した回数と、やり直す時刻（R7）。 */
  failures?: number
  retryAt?: number
}

/** 書き込みの前に取った中身と、何として写すか。部屋が `afterAgentWrite` にそのまま渡す。 */
export interface AgentPrep {
  captured: Captured
  meta: ParsedRequest
}

/** エージェントの書き込みの後で、部屋がすること。 */
export interface AgentAfter {
  /** 作業の版を写す時刻（部屋の `alarm:agent-done`）。 */
  wake: number
  /** R1・R4 の写しを、答えを待たせずに続ける仕事（部屋の `waitUntil`）。無ければ null。 */
  work: Promise<void> | null
  /** 自動の写しの予定を、付け直す時刻（R1・R4 で写したとき）。無ければ null。 */
  snapshotWake: number | null
}

const isAgent = (actor: EditorActor) => actor.actorVia === 'api_key' || actor.actorVia === 'oauth'

/**
 * エージェントの書き込みを**当てる直前に**、部屋が呼ぶ（同期。待たせない）。R1・R4 で写す中身を、ここで取る。
 * 書き込みが断られた・何も変わらなかったときは、部屋は答えを捨てる（何も残らない）。
 */
export function beforeAgentWrite(ctx: SnapshotContext, actor: EditorActor): AgentPrep | null {
  if (!isAgent(actor) || writeFrozen(ctx) || ctx.damaged) return null
  const work = readWork(ctx)
  const saved = readNumber(ctx, KV.rev)
  const capture = (): Captured => ({ bytes: ctx.encodeState(), rev: ctx.rev, images: versionImageRefs(ctx) })
  if (work === null) {
    // R1: 版が無いときは、人が書いた中身があるときだけ（部屋が入れた空の中身は版にしない）。
    const unsaved = saved === null ? ctx.kv.get(KV.touched) !== null : ctx.rev > saved
    if (!unsaved) return null
    return { captured: capture(), meta: { trigger: 'auto', actor: SYSTEM_ACTOR, restoredFrom: null, mark: null } }
  }
  if (sameEditor(work.actor, actor)) return null
  // R4: 前の作業を、今の（B が書く前の）中身で閉じる。A の書き込みがもう版になっていれば写さない（閉じるのは
  // `afterAgentWrite`。人の分は自動の版へ回る）。
  if (!agentUnsaved(work, saved)) return null
  return { captured: capture(), meta: { trigger: 'agent_done', actor: work.actor, restoredFrom: null, mark: null } }
}

/** エージェントの書き込みが通り、本文が変わった後に、部屋が呼ぶ（同期）。R2 と、R1・R4 の写しを始める。 */
export function afterAgentWrite(ctx: SnapshotContext, actor: EditorActor, prep: AgentPrep | null): AgentAfter | null {
  if (!isAgent(actor)) {
    // 人が編集の口（取り込み・HTTP の作成）で書いた: 版が無い間は「人が書いた」の印を立てる（R1。レビュー1の必須2）。
    if (ctx.kv.get(KV.rev) === null && ctx.kv.get(KV.touched) === null) ctx.kv.set(KV.touched, '1')
    return null
  }
  const now = ctx.now
  let work = readWork(ctx)
  let job: Promise<void> | null = null
  let snapshotWake: number | null = null
  if (prep) {
    // 写す中身はエージェントが書く前のもの。今の「まだ版になっていない変更」は、この書き込みから数え直す。
    const before = takeDirty(ctx)
    ctx.kv.set(KV.dirty, String(now))
    snapshotWake = wakeFor(ctx, now, now)
    job = inLane(ctx.artifactId, async () => {
      try {
        // 列で待つ間に、ほかの写し（手動など）が同じ所まで写した。
        if (prep.captured.rev <= (readNumber(ctx, KV.rev) ?? -1)) return
        const written = await writeVersion(ctx, prep.captured, prep.meta)
        if (!written.gone) noteSaved(ctx, prep.captured.rev, written.versionNo)
      } catch {
        // あきらめる（R7）。その分は、後の版に入る。
        console.error('snapshot: saving the version before an agent write failed')
        putDirtyBack(ctx, before)
      }
    })
  }
  if (work !== null && !sameEditor(work.actor, actor)) work = null // R4: 前の作業を閉じる。
  work = work === null ? { actor, start: now, last: now, agentRev: ctx.rev } : { ...work, last: now, agentRev: ctx.rev }
  ctx.kv.set(KV.agent, JSON.stringify(work))
  return { wake: agentWake(ctx, work), work: job, snapshotWake }
}

/**
 * 部屋のアラームから（`alarm:agent-done` の時刻が来た）。返すのは、次に起こしてほしい時刻（無ければ null）。
 * 失敗して例外になったら、部屋は1分後にもう一度呼ぶ。
 */
export async function onAgentAlarm(ctx: SnapshotContext): Promise<number | null> {
  const work = readWork(ctx)
  if (work === null) return null
  const due = agentWake(ctx, work)
  if (due > ctx.now) return due // まだ（エージェントが書き続けている）。掛け直す。
  if (writeFrozen(ctx)) return ctx.now + SNAPSHOT_IDLE_MS
  if (ctx.damaged) {
    ctx.kv.delete(KV.agent)
    return null
  }
  // R3: エージェントの書き込みが、もう版になっていれば（手動・共有の版が先にできた）、写さずに閉じる。その後の人の
  // 変更は、自動の版へ回る（人の変更だけの版に、エージェントの札を付けない）。
  if (!agentUnsaved(work, readNumber(ctx, KV.rev))) {
    ctx.kv.delete(KV.agent)
    return null
  }
  const captured: Captured = { bytes: ctx.encodeState(), rev: ctx.rev, images: versionImageRefs(ctx) }
  const dirty = takeDirty(ctx)
  return inLane(ctx.artifactId, async () => {
    let written: Written | null = null
    if (agentUnsaved(work, readNumber(ctx, KV.rev))) {
      try {
        written = await writeVersion(ctx, captured, {
          trigger: 'agent_done',
          actor: work.actor,
          restoredFrom: null,
          mark: null,
        })
      } catch {
        console.error('snapshot: saving the agent version failed; it will be retried')
        putDirtyBack(ctx, dirty ?? ctx.now)
        const cur = readWork(ctx) ?? work
        const failures = (cur.failures ?? 0) + 1
        const retryAt = ctx.now + retryDelay(failures)
        ctx.kv.set(KV.agent, JSON.stringify({ ...cur, failures, retryAt }))
        return retryAt
      }
      if (written.gone) {
        // ごみ箱の中・完全に消している最中（R8）。作業を閉じ、もう起こさない。
        ctx.kv.delete(KV.agent)
        return null
      }
      noteSaved(ctx, captured.rev, written.versionNo)
    } else {
      putDirtyBack(ctx, dirty)
    }
    // 写している間に、エージェントがまた書いた: その分は、新しい作業として続ける（写した時点から数える）。
    const latest = readWork(ctx)
    if (latest === null) return null
    if (latest.last === work.last && sameEditor(latest.actor, work.actor)) {
      ctx.kv.delete(KV.agent)
      return null
    }
    const next: AgentWork = sameEditor(latest.actor, work.actor)
      ? { actor: latest.actor, start: ctx.now, last: latest.last, agentRev: latest.agentRev }
      : latest
    ctx.kv.set(KV.agent, JSON.stringify(next))
    return agentWake(ctx, next)
  })
}

function readWork(ctx: SnapshotContext): AgentWork | null {
  const raw = ctx.kv.get(KV.agent)
  if (raw === null) return null
  try {
    const v = JSON.parse(raw) as Partial<AgentWork>
    const actor = asEditor(v.actor)
    const num = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
    if (!actor || !num(v.start) || !num(v.last) || !num(v.agentRev)) throw new Error('bad agent work')
    return {
      actor,
      start: v.start as number,
      last: v.last as number,
      agentRev: v.agentRev as number,
      ...(num(v.failures) ? { failures: v.failures } : {}),
      ...(num(v.retryAt) ? { retryAt: v.retryAt } : {}),
    }
  } catch {
    ctx.kv.delete(KV.agent)
    return null
  }
}

/** エージェントの書き込みの中に、まだ版になっていない分があるか（前に写した番号が `agentRev` より前）。 */
function agentUnsaved(work: AgentWork, saved: number | null): boolean {
  return saved === null || saved < work.agentRev
}

/** 作業の版を写す時刻: やり直しを待っていればその時刻（書き込みで動かさない）、無ければ最後 + 60秒と始まり + 30分の早い方。 */
function agentWake(ctx: SnapshotContext, work: AgentWork): number {
  if (work.retryAt !== undefined) return work.retryAt
  const quiet = ctx.agentQuietMs ?? AGENT_DONE_QUIET_MS
  return Math.min(work.last + quiet, work.start + SNAPSHOT_MAX_DIRTY_MS)
}

// ---------------------------------------------------------------------------------------------
// 保存が空の部屋の、最初の中身（直し L）
// ---------------------------------------------------------------------------------------------

/**
 * 部屋の保存がまだ空のとき（複製でできた写しが、初めて開かれたとき）に、D1 の「今の版」の中身を返す。
 * 複製は版の行だけを写し、部屋の保存は作らない（`routes/artifacts.ts` の「写しの部屋は、この版から始まる」）。
 * これが無いと、写しの部屋は空で始まり、次の自動の写しで、空に近い中身が版になってしまう（T1-2b の後で見つけた）。
 * - 版が無い（新しく作った文書）・文書が無い: null（空で始める）。
 * - 読めない・中身がハッシュと合わない: 例外（部屋を空で始めない。次に開くときに、もう1度読む）。
 */
export async function readCurrentVersion(
  ctx: Pick<SnapshotContext, 'env' | 'artifactId'>,
  db: DrizzleD1Database = snapshotIo.db(ctx.env),
): Promise<{ bytes: Uint8Array; kind: string; versionNo: number; freshCopy: boolean } | null> {
  const [row] = await db
    .select({
      storageKey: versions.storageKey,
      contentHash: versions.contentHash,
      contentFormat: versions.contentFormat,
      kind: artifacts.kind,
      versionNo: versions.versionNo,
      copiedFromVersion: artifacts.copiedFromVersion,
      startedBefore: sql<number>`EXISTS (SELECT 1 FROM "audit_log" al WHERE al."artifact_id" = ${versions.artifactId} AND al."action" = 'room.started_from_version')`,
      versionCount: sql<number>`(SELECT COUNT(*) FROM "versions" vc WHERE vc."artifact_id" = ${versions.artifactId})`,
    })
    .from(versions)
    .innerJoin(artifacts, and(eq(artifacts.id, versions.artifactId), eq(artifacts.currentVersion, versions.versionNo)))
    .where(eq(versions.artifactId, ctx.artifactId))
    .limit(1)
  if (!row) return null
  if (!RESTORABLE_FORMAT.test(row.contentFormat)) throw new Error('current version has an unknown format')
  const object = await snapshotIo.bucket(ctx.env).get(row.storageKey)
  if (!object) throw new Error('current version content is missing')
  const bytes = new Uint8Array(await object.arrayBuffer())
  if ((await sha256HexOfBytes(bytes)) !== row.contentHash)
    throw new Error('current version content does not match its hash')
  // 複製したばかり（写した版1だけがあり、部屋がまだ版を足していない）か。違えば、前に開いた部屋の保存が
  // 消えた・壊れたことになる（呼ぶ側が、壊れた知らせを出す。SPEC v04 10.2a の1）。
  // 見分けは消えない列で（元を完全に削除すると copied_from_artifact_id は null になるが、copied_from_version は残る）。
  // 部屋が前に1度でも版から始めていれば（D1 の監査に印がある）、複製したばかりではない（保存が消えた）。
  const freshCopy =
    row.copiedFromVersion !== null &&
    row.versionNo === 1 &&
    Number(row.versionCount) === 1 &&
    Number(row.startedBefore) !== 1
  return { bytes, kind: row.kind, versionNo: row.versionNo, freshCopy }
}

/** 版から始めた部屋は、その中身を「写し済み」とする（同じ中身を、自動の写しで版にし直さない）。 */
export function noteStartedFromVersion(ctx: SnapshotContext, versionNo: number | null = null): void {
  noteSaved(ctx, ctx.rev, versionNo)
  clearPending(ctx)
}

// ---------------------------------------------------------------------------------------------
// 復元
// ---------------------------------------------------------------------------------------------

async function restore(ctx: SnapshotContext, request: ParsedRequest): Promise<SnapshotResult> {
  const restoredFrom = request.restoredFrom
  if (restoredFrom === null) return { ok: false, reason: 'bad_request', detail: 'request' }
  const db = snapshotIo.db(ctx.env)
  const bucket = snapshotIo.bucket(ctx.env)
  let row: { storageKey: string; contentHash: string; contentFormat: string } | undefined
  try {
    ;[row] = await db
      .select({
        storageKey: versions.storageKey,
        contentHash: versions.contentHash,
        contentFormat: versions.contentFormat,
      })
      .from(versions)
      .where(and(eq(versions.artifactId, ctx.artifactId), eq(versions.versionNo, restoredFrom)))
      .limit(1)
  } catch {
    console.error('snapshot: reading the version to restore failed')
    return { ok: false, reason: 'storage_failed', detail: 'version_read' }
  }
  if (!row) return { ok: false, reason: 'bad_request', detail: 'version_not_found' }
  if (!RESTORABLE_FORMAT.test(row.contentFormat)) return { ok: false, reason: 'bad_request', detail: 'version_format' }
  let bytes: Uint8Array
  try {
    const object = await bucket.get(row.storageKey)
    if (!object) return { ok: false, reason: 'storage_failed', detail: 'version_content_missing' }
    bytes = new Uint8Array(await object.arrayBuffer())
  } catch {
    console.error('snapshot: reading the version content failed')
    return { ok: false, reason: 'storage_failed', detail: 'version_read' }
  }
  // 行と中身が合わないものは、当てない（R2 の中身が、ほかの物に置き換わっていた）。
  if ((await sha256HexOfBytes(bytes)) !== row.contentHash) {
    console.error('snapshot: the version content does not match its hash')
    return { ok: false, reason: 'storage_failed', detail: 'version_content_corrupt' }
  }

  // T2a-13 と仕様設計の決め（2026-11-26）: **どの復元でも**（人が画面から戻す、エージェントが戻す、承認つき）、戻す前に、
  // まだ版になっていない変更を、版として写す（自動の写しの前倒し。作った人は付けない。変わっていなければ写さない）。
  // 最後の自動の写しより後に書いた分も、戻した後に版の履歴から取り出せる（「戻しても前の版は残るので、戻し直せる」の
  // 説明が、書きかけの分にも成り立つ。v04 の 4.1）。写している間に人が書いたら、もう1度写す（最大
  // `PRE_RESTORE_ATTEMPTS` 回。落ち着かなければ、戻さずに一時の失敗として断る）。
  // 判定の後に共有が変わっていないか（`expect.metaRev`）も、写した後に D1 から聞き直す。最後の確かめ（版になっていない
  // 変更が無い）から当てるまでは待ちをはさまないので、残るすき間は、meta_rev の問い合わせの往復の間だけ（分かっている動き）。
  const liveRev = () => (ctx.currentRev ? ctx.currentRev() : ctx.rev)
  const unsaved = () => {
    const saved = readNumber(ctx, KV.rev)
    return saved === null ? liveRev() > 0 : liveRev() > saved
  }
  // TC-8: 戻す直前の中身を写した版の番号（答えの `before`）。まだ版になっていない変更を写したらその版、無ければ、部屋が
  // 覚えている「最後に写した中身の版」（`KV.version`。改訂番号が今と同じときだけ）。どちらも分からない（鍵の無い前の部屋、
  // 部屋の保存が消えて始め直した部屋）ときは、変わっていなくても今の中身を版として写して、番号を確かにする（版の一覧から
  // 選ぶと、番号が始め直した文書で、ずっと前の版を選びうる）。
  const knownBefore = (): number | null => {
    const saved = readNumber(ctx, KV.rev)
    const versionNo = readNumber(ctx, KV.version)
    return saved !== null && versionNo !== null && saved === liveRev() ? versionNo : null
  }
  let wrote: { versionNo: number; rev: number } | null = null
  let settled = false
  for (let attempt = 0; attempt < PRE_RESTORE_ATTEMPTS && !settled; attempt++) {
    if (unsaved() || (knownBefore() === null && wrote?.rev !== liveRev())) {
      const pre: Captured = { bytes: ctx.encodeState(), rev: liveRev() }
      const dirty = takeDirty(ctx)
      try {
        const done = await writeVersion(ctx, pre, {
          trigger: 'auto',
          actor: SYSTEM_ACTOR,
          restoredFrom: null,
          mark: null,
        })
        if (done.gone) {
          putDirtyBack(ctx, dirty)
          return { ok: false, reason: 'bad_request', detail: 'artifact_gone' }
        }
        wrote = { versionNo: done.versionNo, rev: pre.rev }
      } catch {
        console.error('snapshot: saving the unsaved changes before a restore failed')
        putDirtyBack(ctx, dirty ?? ctx.now)
        return { ok: false, reason: 'storage_failed', detail: 'pre_restore_write' }
      }
      noteSaved(ctx, pre.rev, wrote.versionNo)
    }
    if (request.expect) {
      let metaRev: number | undefined
      try {
        ;[{ metaRev } = { metaRev: undefined }] = await db
          .select({ metaRev: artifacts.metaRev })
          .from(artifacts)
          .where(eq(artifacts.id, ctx.artifactId))
          .limit(1)
      } catch {
        console.error('snapshot: reading meta_rev before a restore failed')
        return { ok: false, reason: 'storage_failed', detail: 'meta_rev_read' }
      }
      if (metaRev !== request.expect.metaRev) return { ok: false, reason: 'conflict', detail: 'meta_rev_changed' }
    }
    settled = !unsaved()
  }
  if (!settled) return { ok: false, reason: 'storage_failed', detail: 'document_busy' }
  // ここから当てるまで待ちをはさまないので、今の改訂番号は、戻す直前の中身の番号。
  const before = wrote !== null && wrote.rev === liveRev() ? wrote.versionNo : knownBefore()

  // ---- ここから、写しを書き始めるまで、待ちをはさまない（戻す更新を作る → 当てる → 写す） ----
  let update: Uint8Array | null
  try {
    // ボード（T3a-2）: キーごとに版の値と消した印を書く（board/content.ts。取り消しで戻すと、キーが消えるため）。
    // スライド（TL-2）: 文書と同じ取り消しに、版の後に足したスライドを消した印で消す決まりを足す（slides/content.ts）。
    update =
      ctx.kind === 'board'
        ? boardRestoreUpdate(ctx.doc, bytes, ctx.now)
        : ctx.kind === 'slides'
          ? slidesRestoreUpdate(ctx.doc, bytes, {
              crossGeneration: crossGeneration(ctx, restoredFrom),
              // TJ-10: 版 5 の部屋は、型のスライドの版を HTML へ移し替えて戻す（部屋の決まりの版は `slidesRules`）。
              htmlOnly: slidesHtmlOnly(ctx.rulesVersion),
            })
          : ctx.kind === 'page'
            ? pageRestoreUpdate(ctx.doc, bytes)
            : ctx.kind === 'sheet'
              ? sheetRestoreUpdate(ctx.doc, bytes)
              : restoreUpdate(ctx.doc, bytes)
  } catch (err) {
    if (err instanceof VersionFormatError) return { ok: false, reason: 'bad_request', detail: 'version_format' }
    // TJ-10: 型のスライドを HTML へ移し替えられない版は、戻せない版として断る（中身を変えない）。
    if (err instanceof SlidesRestoreConvertError)
      console.error(`snapshot: the version's slides could not be moved to HTML (${err.convertCause})`)
    return { ok: false, reason: 'bad_request', detail: 'version_unreadable' }
  }
  let rev = ctx.currentRev ? ctx.currentRev() : ctx.rev
  if (update !== null) {
    const applied = ctx.applyRoomUpdate(update)
    if (!applied.ok) return applyFailure(applied)
    rev = applied.rev
  }
  const captured: Captured = { bytes: ctx.encodeState(), rev }
  const dirty = takeDirty(ctx)
  let written: Written
  try {
    written = await writeVersion(ctx, captured, request)
  } catch {
    // 本文は戻っている。版の行が無いだけなので、自動の写しが、あとで拾う。
    console.error('snapshot: saving the restored version failed')
    putDirtyBack(ctx, dirty ?? ctx.now)
    return { ok: false, reason: 'storage_failed', detail: 'version_write' }
  }
  if (written.gone) {
    putDirtyBack(ctx, dirty)
    return { ok: false, reason: 'bad_request', detail: 'artifact_gone' }
  }
  noteSaved(ctx, captured.rev, written.versionNo)
  return { ok: true, versionNo: written.versionNo, rev: captured.rev, before }
}

function applyFailure(result: Extract<RoomUpdateResult, { ok: false }>): SnapshotResult {
  switch (result.reason) {
    case 'content':
    case 'too-large':
    case 'too-many-parts':
    case 'malformed':
      return { ok: false, reason: 'bad_request', detail: `apply_${result.reason}` }
    default:
      // frozen（編集を止めている）、save-failed、resetting: 今は書けない。
      return { ok: false, reason: 'storage_failed', detail: `apply_${result.reason}` }
  }
}

const RESTORE_ORIGIN = Symbol('restore')

/**
 * 版の添付の行に入れる添付の ID（文書は画像とファイル。TD-2）。スライドは欄の根から読む（タブの一覧を持たないため。TL-2。
 * スライドはファイルを置かない）。
 * T2b-5: 部屋の読む口（`ROOM_HEADER.want` が `images`）も、同じ関数で「今の中身が指す画像」を答える（取り消しの確かめが、
 * 版の写しと同じ決め方になるように）。
 */
export function versionImageRefs(ctx: Pick<SnapshotContext, 'kind' | 'doc'>): string[] {
  if (ctx.kind === 'page') return [] // ページは添付を持たない（TP-2）。
  return ctx.kind === 'slides' ? slideImageRefs(ctx.doc) : attachmentRefsIn(ctx.doc)
}

/** 戻す前に、版になっていない変更を写し直す回数（写している間に人が書き続けたとき）。 */
const PRE_RESTORE_ATTEMPTS = 3

/**
 * 「軽くする」（TC-2）で、部屋が最後に入れ替えた時の、入れ替えの前の版の番号（部屋が入れ替えの取引で書く。版の番号は増えるだけ
 * なので、この番号まで（以下）の版は、前の世代の文書の版）。
 */
export const KV_COMPACT_BOUNDARY = 'compact-boundary'

function crossGeneration(ctx: SnapshotContext, versionNo: number): boolean {
  const boundary = readNumber(ctx, KV_COMPACT_BOUNDARY)
  return boundary !== null && versionNo <= boundary
}

/** 今の部屋の形に、戻せない形の版（エディターの形の版を、段1の形の部屋に）。 */
class VersionFormatError extends Error {}

/**
 * 版を戻す更新を作る（T2a-2。形を変える決まりの 6）。
 *   - 部屋がエディターの形で、版が古い形（段1の素の文字）: 版の文字を、部屋が変えるときと同じ変換で段落にし、最初の
 *     タブの本文を入れ替える。`revertUpdate` は使わない（使うと、形を変えた更新まで取り消され、中身が段1の欄に戻って、
 *     エディターの形の読み手には空に見える）。
 *   - 部屋が段1の形で、版がエディターの形: 戻せない（例外）。
 *   - 同じ形: `revertUpdate`（今までどおり）。
 */
export function restoreUpdate(current: Y.Doc, old: Uint8Array): Uint8Array | null {
  const roomForm = docForm(current)
  const version = withVersionDoc(old, (doc, form) => ({ form, text: form === 'plain' ? legacyText(doc) : '' }))
  if (roomForm === 'editor' && version.form === 'plain') {
    return replaceContentUpdate(current, plainTextToNodes(version.text)).update
  }
  if (roomForm === 'plain' && version.form === 'editor') throw new VersionFormatError('editor version in a plain room')
  return revertUpdate(current, old)
}

/**
 * 今の文書 `current` を、古い版 `old`（Yjs の状態）の中身に戻す更新を作る。戻すものが無ければ null。
 *
 * 作り方: 古い版を、ごみ集めを止めた文書に読み込み、そこへ「古い版の後に `current` で起きた変更」を当てる。
 * その変更を UndoManager（範囲は文書全体）で取り消すと、古い版の中身に戻る。最後に、`current` がまだ
 * 持っていない分（取り消しで作った構造と、消した印）だけを取り出す。
 * `current` は読むだけ（書き換えない）。古い版にあって `current` に無い構造（修復で記録を戻した後など）も、
 * 取り出す更新に入る。
 */
export function revertUpdate(current: Y.Doc, old: Uint8Array): Uint8Array | null {
  const target = new Y.Doc({ gc: false })
  try {
    Y.applyUpdate(target, old)
    const undo = new Y.UndoManager(target, { trackedOrigins: new Set([RESTORE_ORIGIN]), captureTimeout: 0 })
    try {
      Y.applyUpdate(target, Y.encodeStateAsUpdate(current, Y.encodeStateVector(target)), RESTORE_ORIGIN)
      // 範囲が文書全体のときは、何も変わらない取引でも空の取り消しが積まれる。だから「戻すものが無い」は、
      // 取り消しの数ではなく、できた更新の中身で決める。
      while (undo.undoStack.length > 0) undo.undo()
      // 戻す更新に、当たらない待ち（古い版の写しに入っていた分と、今の文書の待ち）を入れない（TC-10）。
      const update = encodeWithoutPending(target, Y.encodeStateVector(current))
      return hasStructs(update, current) ? update : null
    } finally {
      undo.destroy()
    }
  } finally {
    target.destroy()
  }
}

/** `update` が、`doc` に無い構造か、消した印を足すか。 */
function hasStructs(update: Uint8Array, doc: Y.Doc): boolean {
  const decoded = Y.decodeUpdate(update)
  if (decoded.structs.length > 0) return true
  const known = Y.createDeleteSetFromStructStore(doc.store)
  for (const [client, ranges] of decoded.ds.clients) {
    const have = known.clients.get(client) ?? []
    for (const range of ranges) {
      const covered = have.some((h) => h.clock <= range.clock && range.clock + range.len <= h.clock + h.len)
      if (!covered) return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------------------------
// 版を1つ書く
// ---------------------------------------------------------------------------------------------

interface Captured {
  bytes: Uint8Array
  rev: number
  /**
   * 中身が指している画像とファイルの添付の ID（T2a-7・TD-2。lib/attachments.ts の `attachmentRefsIn`）。無ければ `writeVersion` が、待つ前に
   * 今の文書から読む（復元は、当てた直後に待たずに写すので、同じ中身になる）。
   */
  images?: string[]
}

interface ParsedRequest {
  trigger: SnapshotTrigger
  actor: ActorColumns
  restoredFrom: number | null
  mark: string | null
  onlyIfChanged?: boolean
  expect?: { metaRev: number }
  approval?: { id: string; approvedBy: string }
}

type Written = { gone: true } | { gone: false; versionNo: number }

/** 版の行の番号が重なったときに、読み直して書き直す回数（1つの部屋の中では列に並ぶので、ふつうは起きない）。 */
const WRITE_ATTEMPTS = 2

/**
 * R2 に置いて、D1 に行を足す。D1 か R2 が使えなければ例外。文書・ボードが無い、または完全に消している
 * 最中なら `{ gone: true }`（R2 にも置かない）。
 */
async function writeVersion(ctx: SnapshotContext, captured: Captured, meta: ParsedRequest): Promise<Written> {
  const db = snapshotIo.db(ctx.env)
  const bucket = snapshotIo.bucket(ctx.env)
  /** 版の行の時刻（書きかけの印と同じ値。印から行を探すため）。 */
  const createdAt = ctx.now
  // 待つ前に読む（`captured` に無いときだけ）。
  const images = captured.images ?? versionImageRefs(ctx)
  let stored: Awaited<ReturnType<typeof putContent>> | null = null
  for (let attempt = 1; ; attempt++) {
    const [state] = await db
      .select({
        orgId: artifacts.orgId,
        deletedAt: artifacts.deletedAt,
        last: sql<number>`(SELECT COALESCE(MAX("version_no"), 0) FROM "versions" WHERE "versions"."artifact_id" = ${ctx.artifactId})`.as(
          'last',
        ),
      })
      .from(artifacts)
      .where(eq(artifacts.id, ctx.artifactId))
      .limit(1)
    // ごみ箱の中（と、完全に消している最中の PURGE_CLAIMED）は写さない。経路もごみ箱の中は 404 で断っている。
    if (!state || state.deletedAt !== null) return { gone: true }
    // 同じ中身でも、毎回置く（lib/storage.ts の決まり）。
    stored ??= await putContent(bucket as R2Bucket, captured.bytes, { contentType: SNAPSHOT_MEDIA_TYPE })
    const versionNo = Number(state.last) + 1
    // 頼みの印があれば、D1 に書く前に「書きかけ」を覚える（直しの一覧の 61。上の `settleMark`）。
    if (meta.mark !== null) rememberPending(ctx, meta.mark, versionNo, captured.rev, createdAt)
    try {
      await batchAll(db, [
        db.insert(versions).values({
          artifactId: ctx.artifactId,
          versionNo,
          rev: captured.rev,
          contentFormat: ctx.kind === 'sheet' ? sheetContentFormat() : snapshotContentFormat(ctx.rulesVersion),
          storageKey: stored.key,
          contentHash: stored.contentHash,
          sizeBytes: stored.sizeBytes,
          // 写したときの題（直しの一覧の 11）。行を足す文の中で読む（同じ取引の中の題。別に読むと、その間の
          // 題の変更を取りこぼす）。自動・手動・共有・エージェント・復元のすべてが、ここを通る。
          title: sql`(SELECT ${artifacts.title} FROM ${artifacts} WHERE ${artifacts.id} = ${ctx.artifactId})`,
          ...meta.actor,
          trigger: meta.trigger,
          restoredFrom: meta.restoredFrom,
          createdAt,
        }),
        // T2a-7: その版の中身が指す画像の添付を、その版の行として足す（「前の版の添付を引き継ぐ」。v04 10.2a・T1-5a の行）。
        ...(images.length > 0 ? [versionAttachmentsStatement(db, ctx.artifactId, versionNo, images, createdAt)] : []),
        db
          .update(artifacts)
          .set({ currentVersion: sql`MAX(${artifacts.currentVersion}, ${versionNo})` })
          .where(eq(artifacts.id, ctx.artifactId)),
        appendEventStatement(db, {
          artifactId: ctx.artifactId,
          type: VERSION_EVENT,
          payload: { versionNo, rev: captured.rev, trigger: meta.trigger, restoredFrom: meta.restoredFrom },
          actor: meta.actor,
        }),
        ...(meta.trigger === 'restore'
          ? [
              db.insert(auditLog).values({
                id: crypto.randomUUID(),
                orgId: state.orgId,
                ...meta.actor,
                action: VERSION_RESTORE_AUDIT,
                targetType: 'artifact',
                targetId: ctx.artifactId,
                artifactId: ctx.artifactId,
                detail: {
                  versionNo,
                  restoredFrom: meta.restoredFrom,
                  ...(meta.approval ? { approvalId: meta.approval.id, approvedBy: meta.approval.approvedBy } : {}),
                },
                createdAt: ctx.now,
              }),
            ]
          : []),
      ])
    } catch (err) {
      if (attempt < WRITE_ATTEMPTS && isVersionNoClash(err)) continue
      throw err
    }
    // 行を足した後で、中身がまだあることを確かめる（完全削除の片づけと重なったときの守り）。
    try {
      await ensureContent(bucket as R2Bucket, stored.key, captured.bytes, { contentType: SNAPSHOT_MEDIA_TYPE })
    } catch {
      console.error('snapshot: checking the stored version content failed')
    }
    return { gone: false, versionNo }
  }
}

/**
 * 版の添付の行を足す文（T2a-7）。元は、その文書の下書きの行（上げた添付。lib/attachments.ts）のうち、中身が指す
 * 添付の ID（ハッシュの頭の32字）に当たるもの。**ほかの文書の行は引かない**（よその添付の ID を中身に書かれても、
 * 版には入らない。公開リンクにも出ない）。中身が指していない添付（消した画像）は、この版には入らない。
 * ごみ箱の中・完全に消している最中の文書には足さない（同じ文の中で確かめる。足すと落ちる見張りのテスト
 * lib/trash.fix64.test.ts）。ID の一覧は1つの値（JSON）で渡す（D1 の1つの文の値の数の上限に当たらないように）。
 */
export function versionAttachmentsStatement(
  db: DrizzleD1Database,
  artifactId: string,
  versionNo: number,
  images: readonly string[],
  createdAt: number,
) {
  return db.insert(attachments).select(
    db
      .select({
        id: sql<string>`lower(hex(randomblob(16)))`.as('id'),
        artifactId: attachments.artifactId,
        versionNo: sql<number>`${versionNo}`.as('version_no'),
        contentHash: attachments.contentHash,
        mediaType: attachments.mediaType,
        sizeBytes: attachments.sizeBytes,
        fileName: attachments.fileName,
        createdBy: attachments.createdBy,
        createdAt: sql<number>`${createdAt}`.as('created_at'),
      })
      .from(attachments)
      .where(
        and(
          eq(attachments.artifactId, artifactId),
          isNull(attachments.versionNo),
          sql`substr(${attachments.contentHash}, 1, 32) IN (SELECT "value" FROM json_each(${JSON.stringify(images)}))`,
          sql`EXISTS (SELECT 1 FROM "artifacts" live WHERE live."id" = ${artifactId} AND live."deleted_at" IS NULL)`,
        ),
      ),
  )
}

function isVersionNoClash(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (/UNIQUE constraint failed: versions\./.test(cause.message)) return true
  }
  return false
}

// ---------------------------------------------------------------------------------------------
// 1つの部屋の写しを、1本の列に並べる（同じ部屋の写しは、前のが終わってから書く）
// ---------------------------------------------------------------------------------------------

const lanes = new Map<string, Promise<void>>()

async function inLane<T>(artifactId: string, run: () => Promise<T>): Promise<T> {
  const before = lanes.get(artifactId) ?? Promise.resolve()
  let release = () => {}
  const mine = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = before.then(() => mine)
  lanes.set(artifactId, tail)
  await before
  try {
    return await run()
  } finally {
    release()
    if (lanes.get(artifactId) === tail) lanes.delete(artifactId)
  }
}

// ---------------------------------------------------------------------------------------------
// 部屋の SQLite に覚える値
// ---------------------------------------------------------------------------------------------

/** 保守の書き込み止め（`WRITE_FREEZE=1`）の間か。 */
const writeFrozen = (ctx: SnapshotContext): boolean => ctx.env.WRITE_FREEZE === '1'

function readNumber(ctx: SnapshotContext, key: string): number | null {
  const value = ctx.kv.get(key)
  if (value === null) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * 次に起こしてほしい時刻: 最後の変更から5分と、最初の変更から30分の早いほう。
 * 写しに失敗してやり直しを待っている間は、やり直しの時刻（編集が続いても、早めない・遅らせない）。
 */
function wakeFor(ctx: SnapshotContext, lastChange: number, dirty: number): number {
  const retryAt = readNumber(ctx, KV.retryAt)
  if (retryAt !== null) return retryAt
  return Math.min(lastChange + SNAPSHOT_IDLE_MS, dirty + SNAPSHOT_MAX_DIRTY_MS)
}

function retryDelay(failures: number): number {
  return Math.min(SNAPSHOT_RETRY_BASE_MS * 2 ** Math.min(failures - 1, 20), SNAPSHOT_RETRY_MAX_MS)
}

/** 「まだ版になっていない変更」の印を取る（写し始めるとき）。 */
function takeDirty(ctx: SnapshotContext): number | null {
  const dirty = readNumber(ctx, KV.dirty)
  ctx.kv.delete(KV.dirty)
  return dirty
}

/** 写せなかった。取った印を戻す（その間に新しい変更があれば、早いほう）。 */
function putDirtyBack(ctx: SnapshotContext, dirty: number | null): void {
  if (dirty === null) return
  const now = readNumber(ctx, KV.dirty)
  ctx.kv.set(KV.dirty, String(now === null ? dirty : Math.min(now, dirty)))
}

/** 写せた。前に写した番号を進め、やり直しの印を消す。 */
/**
 * 今の中身（`ctx.rev`）を写した版の番号（覚えていなければ null）。TJ-10 の移し替えが、`onlyIfChanged` で写さなかったときに、
 * 移す前の版として監査に残す。
 */
export function savedVersionOfCurrent(ctx: SnapshotContext): number | null {
  return readNumber(ctx, KV.rev) === ctx.rev ? readNumber(ctx, KV.version) : null
}

function noteSaved(ctx: SnapshotContext, rev: number, versionNo: number | null): void {
  const last = readNumber(ctx, KV.rev)
  if (last === null || rev > last) {
    ctx.kv.set(KV.rev, String(rev))
    // `rev` と組で書く（番号が分からないときは消す。古い組を残さない）。
    if (versionNo === null) ctx.kv.delete(KV.version)
    else ctx.kv.set(KV.version, String(versionNo))
  } else if (rev === last && versionNo !== null && versionNo > (readNumber(ctx, KV.version) ?? 0)) {
    // 同じ中身を、後の版にも写した（明示のきっかけは、変わっていなくても行を足す）。新しいほうを覚える。
    ctx.kv.set(KV.version, String(versionNo))
  }
  ctx.kv.delete(KV.failures)
  ctx.kv.delete(KV.retryAt)
}

function clearPending(ctx: SnapshotContext): void {
  ctx.kv.delete(KV.dirty)
  ctx.kv.delete(KV.failures)
  ctx.kv.delete(KV.retryAt)
}

// ---------------------------------------------------------------------------------------------
// 頼みの形を確かめる（部屋には本体からしか届かないが、形の崩れた頼みで行を作らない）
// ---------------------------------------------------------------------------------------------

const EXPLICIT_TRIGGERS: ReadonlySet<string> = new Set(['manual', 'share', 'agent_done', 'restore'])
const ACTOR_VIA: ReadonlySet<string> = new Set(['session', 'api_key', 'oauth', 'system'])

const isNullableString = (value: unknown): value is string | null => value === null || typeof value === 'string'

function parseActor(value: unknown): ActorColumns | null {
  if (typeof value !== 'object' || value === null) return null
  const a = value as Record<string, unknown>
  if (typeof a.actorVia !== 'string' || !ACTOR_VIA.has(a.actorVia)) return null
  if (!isNullableString(a.actorUserId) || !isNullableString(a.actorCredentialId) || !isNullableString(a.requestedBy))
    return null
  const via = a.actorVia as ActorColumns['actorVia']
  const agent = via === 'api_key' || via === 'oauth'
  // 表の CHECK（db/schema.ts の actorChecks）と同じ決まり。
  if ((via === 'system') !== (a.actorUserId === null)) return null
  if (agent !== (a.actorCredentialId !== null)) return null
  if (a.requestedBy !== null && !agent) return null
  return {
    actorVia: via,
    actorUserId: a.actorUserId,
    actorCredentialId: a.actorCredentialId,
    requestedBy: a.requestedBy,
  }
}

function parseRequest(request: unknown): ParsedRequest | null {
  if (typeof request !== 'object' || request === null) return null
  const r = request as Record<string, unknown>
  if (typeof r.trigger !== 'string' || !EXPLICIT_TRIGGERS.has(r.trigger)) return null
  const actor = parseActor(r.actor)
  if (!actor) return null
  const trigger = r.trigger as SnapshotRequest['trigger']
  if (r.mark !== undefined && (typeof r.mark !== 'string' || !MARK_PATTERN.test(r.mark))) return null
  const mark = typeof r.mark === 'string' ? r.mark : null
  if (r.onlyIfChanged !== undefined && r.onlyIfChanged !== true) return null
  if (trigger === 'restore') {
    if (r.onlyIfChanged !== undefined) return null
    if (typeof r.restoredFrom !== 'number' || !Number.isSafeInteger(r.restoredFrom) || r.restoredFrom < 1) return null
    const out: ParsedRequest = { trigger, actor, restoredFrom: r.restoredFrom, mark }
    if (r.expect !== undefined) {
      const e = r.expect as Record<string, unknown> | null
      const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
      if (typeof e !== 'object' || e === null || !count(e.metaRev) || Object.keys(e).length !== 1) return null
      out.expect = { metaRev: e.metaRev as number }
    }
    if (r.approval !== undefined) {
      const ap = r.approval as Record<string, unknown> | null
      if (typeof ap !== 'object' || ap === null || typeof ap.id !== 'string' || typeof ap.approvedBy !== 'string')
        return null
      if (ap.id.length > 64 || ap.approvedBy.length > 64) return null
      out.approval = { id: ap.id, approvedBy: ap.approvedBy }
    }
    return out
  }
  if (r.restoredFrom !== undefined && r.restoredFrom !== null) return null
  if (r.expect !== undefined || r.approval !== undefined) return null
  // 前倒しの自動の写し: 頼んだ人の名前もきっかけも版に付けない（閲覧の人の複製で、元の版に名前を残さない）。
  if (r.onlyIfChanged === true)
    return { trigger: 'auto', actor: SYSTEM_ACTOR, restoredFrom: null, mark, onlyIfChanged: true }
  return { trigger, actor, restoredFrom: null, mark }
}
