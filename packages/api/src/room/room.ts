// 同時編集の部屋（SPEC 6.2）。文書・ボード1つにつき Durable Object 1つ。
//
// 同期（y-protocols の sync と awareness）は y-partyserver に任せ、ここでは次を足す:
//   1. 更新を受けた順番は **確かめる → 保存する → 当てる → 配る**。保存するのは、受け取った更新そのもの。
//      追記と改訂番号は、1つの取引（store.ts）。人の更新も、部屋が作った更新も、同じ道（`#commit`）を通る。
//   2. 役割: つなぐたびに、権限の関数（authz の `roomAccess`）に聞く。接続券の中身を、役割としては信じない。
//   3. 閲覧・コメントの役割からの本文の更新は捨てる（当てない・配らない・保存しない）。
//   4. 配る前・答える前の確かめ: 期限の切れた接続と、閉じると決めた接続は、配る相手から外す。確かめが
//      30秒より古ければ、全部の接続の権限を、まとめて1回で聞き直す。期限は、部屋のアラームでも見る。
//   5. カーソル（awareness）は、接続の本人のものだけを通し、利用者の ID を部屋が入れる。
//   6. 接続券は1回きり。
//   7. 権限を確かめられないとき・保存できないときは、当てず、配らず、送った人の接続を閉じる（4503・4500）。
//      **当てられるかは、保存の前に、文書の写し（probe）で試す**（T1-4b）。当てられない更新は保存せず、送った
//      接続だけを閉じ、利用者ごとに数える（3回続いたら10分つながせない）。ほかの人の接続は切らない。
//      写しで当てられたのに本物で失敗したとき（起きないはずの場合）だけ、書き込みを取り消し、部屋を保存から
//      立て直す。立て直しの最中は、待っていた処理の再開も、新しい接続も受けない。
//  10. 読み込みで壊れた記録が見つかったら、編集を止め、組織の管理者に知らせて監査に残す（repair.ts）。修復は
//      管理者の道具（`/internal/repair`。ふつうの起動と文書の上限に頼らない）。
//   8. 中身の検査（validate.ts）。結果は、通す・断る・保留の3通り。
//   9. 決まりの版: 画面が名乗った版が部屋と違えば、その接続からの本文の更新を受けない。
//
// **眠らせる3つの決まり**（WebSocket Hibernation。Glance の site-room.ts から引き継いだ）:
//   1. 接続は `ctx.acceptWebSocket()` で受ける（`static options = { hibernate: true }`。partyserver が呼ぶ）。
//      `ws.accept()` で受けると、部屋がメモリーに居続ける。
//   2. **このフォルダでは、タイマー（setTimeout・setInterval）を足さない。** 時刻で動くものはアラーム。
//   3. 心拍は自動応答（`setWebSocketAutoResponse`）に任せる。部屋を起こさずに返る。
// 部屋は、何も無い間はメモリーから降りる。だから、接続ごとの状態は、接続の添付（attachment。最大 16,384 バイト）に
// 置き、部屋の状態は SQLite に置く。インスタンスの変数は、失ってよいもの（数え直せるもの）だけ。
// 出典（2026-11-24 に確かめた）: https://developers.cloudflare.com/durable-objects/best-practices/websockets/
//   https://developers.cloudflare.com/durable-objects/api/state/
//   https://developers.cloudflare.com/durable-objects/api/alarms/
//
// このファイルを読み込むのは index.ts（入口）だけ。app.ts は読み込まない。
// クラスの名前は変えない（wrangler.jsonc の束ねと移行が、この名前を指している）。
//
// 元にしたもの: 段0 試作A の src/room.ts。

import {
  type ArtifactKind,
  type ArtifactRole,
  BOARD_RULES_TARGET,
  type ByeReason,
  CAPACITY_NEAR_SHARE,
  CLOSE_CODES,
  RATE_CLOSE_CODE,
  RATE_RETRY_MAX_MS,
  DOC_RULES,
  DOC_EDITOR_RULES,
  DOC_RULES_TARGET,
  type DocRulesVersion,
  LIMITS,
  ROOM_RULES_VERSION,
  type RoomCapacityLevel,
  SLIDES_RULES,
  SLIDES_RULES_TARGET,
  htmlSlidesEnabled,
  slidesHtmlOnly,
  PAGE_RULES_TARGET,
  PAGE_LIMITS,
  type RoomMessage,
  type WriteRejectReason,
  apiError,
  canRole,
  capacityLevelOf,
  isArtifactKind,
  isArtifactRole,
} from '@app/shared'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { type Connection, type ConnectionContext, Server, type WSMessage } from 'partyserver'
import { withYjs } from 'y-partyserver'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import * as Y from 'yjs'
import { Doc, type RelativePosition, applyUpdate, decodeUpdate, encodeStateAsUpdate, mergeUpdates } from 'yjs'
import { BOARD_LIMITS, type BoardElement, boardKv } from '@app/board'
import { boardRules, decodeBoardHold } from '../board/rules'
import { boardFreshStartUpdate, capacityOf, readBoardState } from '../board/content'
import { SLIDES_LIMITS } from '../slides/check'
import {
  KV_SLIDES_DECK_REV,
  KV_SLIDES_REV,
  readSlidesState,
  SlidesRevWatch,
  slidesFreshStartUpdate,
} from '../slides/content'
import { slidesRules } from '../slides/rules'
import { pageRules } from '../page/rules'
import {
  KV_PAGE_FORMAT_REV,
  KV_PAGE_REV,
  KV_PAGE_SOURCE_REV,
  PageRevWatch,
  pageFreshStartUpdate,
  readPageState,
} from '../page/content'
import { type PagePlan, planPageEdit } from '../page/ops/plan'
import { PAGE_CHANGED, pageEventPayload } from '../page/ops/events'
import { type PageAnchor, readPageAnchors } from '../page/ops/request'
import { MAX_CRASH_MARKS, SHEET_RULES_TARGET } from '@app/sheet'
import { sheetLooksContainersUpdate } from '../sheet/content'
import { SHEET_LIMITS, type SheetLimits } from '../sheet/check'
import { readSheetState, SheetRevWatch, sheetFreshStartUpdate } from '../sheet/content'
import { SHEET_CHANGED, SHEET_EVENT_MAX_IDS, sheetEventPayload } from '../sheet/ops/events'
import {
  boundSheetRevs,
  type MarkCandidate,
  planSheetEdit,
  type SheetPlan,
  sheetMarksUpdate,
  staleSheetUnits,
} from '../sheet/ops/plan'
import { sheetRules } from '../sheet/rules'
import { boundSlideRevs, DECK_BOUND_ID, planSlidesEdit, type SlidesPlan, staleSlides } from '../slides/ops/plan'
import { BOARD_CHANGED, BOARD_EVENT_MAX_IDS, boardEventPayload } from '../board/ops/events'
import { SLIDES_CHANGED, SLIDES_EVENT_MAX_IDS, slidesEventPayload } from '../slides/ops/events'
import { type BoardPlan, boardWriteUpdate, boundRevs, planBoardEdit, staleBound } from '../board/ops/plan'
import {
  KV_CLIENT_OWNER,
  KV_CURSOR_CLAIMS,
  CURSOR_CLAIM_KEEP_MS,
  CURSOR_CLAIM_TOUCH_MS,
  type CursorClaim,
  MAX_CURSOR_CLAIMS,
  MAX_CURSOR_CLAIMS_HARD,
  RESERVED_ROOM_CLIENT,
  checkClientIds,
  clientInRoom,
  roomHas,
  parseClaims,
} from './client-ids'
import { countStructs } from './structs'
import {
  type CompactRecord,
  KV_COMPACT_DUE,
  KV_COMPACT_FAILED,
  KV_COMPACT_LAST,
  KV_COMPACT_WAKE,
  KV_GENERATION,
  KV_GENERATION_SV,
  compactedUpdate,
  encodeSv,
  isCompactKind,
  receivedOf,
} from './compact'
import { type RoomAccess, roomAccess } from '../authz'
import { type ActorColumns, SYSTEM_ACTOR } from '../db/actor'
import { type EditorActor, asEditor, lastEditStatement } from '../lib/last-editor'
import { primaryDb } from '../db/client'
import { sha256Hex } from '../db/hash'
import { editorStartUpdate } from '../doc/convert/build'
import { docFreshStartUpdate } from '../doc/convert/fresh'
import { plainTextToNodes } from '../doc/convert/plain'
import {
  type ConversionBlocked,
  reportConversionBlocked,
  reportSlidesConverted,
  SLIDES_CONVERT_FAILED_REASON,
  type SlidesConverted,
} from '../doc/convert/report'
import { CONVERT_HTML_LIMITS, hasLayoutSlides, slidesHtmlUpdate } from '../slides/convert'
import { docForm, legacyText, rulesVersionOf, withVersionDoc } from '../doc/read/form'
import { readDocContent } from '../doc/read/tabs'
import { appendEvent } from '../db/comments'
import { docModel } from '@app/editor'
import { decodeHold } from '../doc/check/rules'
import { type DocEditRequest, type Step, TAB_OPS, makeScratch } from '../doc/ops/engine'
import { previewOf, tabPreview } from '../doc/ops/preview'
import { changesNothing } from '../doc/ops/noop'
import { WRITE_RATE, WriteRate } from './rate'
import {
  MAX_PENDING_BYTES_PER_ROOM,
  MAX_PENDING_BYTES_PER_USER,
  type PendingRefs,
  checkPendingGrowth,
  encodeWithoutPending,
  hasPending,
  pendingBytes,
  pendingRefs,
} from './pending'
import { DocSession } from '../doc/ops/session'
import { RescueStore, type SyncSql } from '../doc/rescue/store'
import type { Bindings } from '../types'
import { KV_LAST_EDIT_WAKE, LAST_EDIT_SAME_MS, LAST_EDIT_SWITCH_MS, LastEditRecorder } from './last-edit'
import { KV_PREVIEW_WAKE, PreviewWake } from './preview-wake'
import { buildPreview, previewJson } from '../lib/preview'
import { previewUpsert } from '../lib/preview/store'
import { type RoomNotice, isRoomNotice } from './notify'
import { isRepairRequest, repairRoomLog, reportDamage, reportStartedFromVersion } from './repair'
import {
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
  SYNC_STEP2,
  cursorName,
  guardAwareness,
  hasNewStructs,
  isEmptyUpdate,
  parseMessage,
  queryAwarenessMessage,
  toBytes,
} from './protocol'
import {
  KV_COMPACT_BOUNDARY,
  type RoomUpdateResult,
  SNAPSHOT_MARK_PREFIX,
  SNAPSHOT_WAKE_SLACK_MS,
  type SnapshotContext,
  AGENT_DONE_QUIET_MS,
  afterAgentWrite,
  beforeAgentWrite,
  noteStartedFromVersion,
  onAgentAlarm,
  readCurrentVersion,
  type SnapshotRequest,
  onContentChanged,
  onRoomReopened,
  onSnapshotAlarm,
  savedVersionOfCurrent,
  takeSnapshot,
  versionImageRefs,
} from './snapshot'
import { LOAD_ORIGIN, type RoomStorage, RoomStore, type RoomTx, type StoreStats } from './store'
import {
  type ContentRules,
  type HeldUpdate,
  MAX_HOLDS_PER_ROOM,
  MAX_HOLDS_PER_USER,
  type UpdateSource,
  rulesFor,
} from './validate'
import { ARTIFACT_ID_PATTERN, ROOM_HEADER, ROOM_INTERNAL_HEADER, ROOM_PATH } from './wire'

/** 内部用のヘッダーの名前を読む（符号を戻し、もう一度整える。読めなければ名前なし）。 */
function decodeName(raw: string | null): string | null {
  if (!raw) return null
  try {
    return cursorName(decodeURIComponent(raw))
  } catch {
    return null
  }
}

/** 接続ごとの状態。接続の添付（attachment）に入るので、休眠をまたいで残る。小さく保つ（上限 16,384 バイト）。 */
export interface ConnState {
  userId?: string
  /** カーソルに入れる表示名（cursorName で整えた後。無ければ null）。聞き直しのたびに読み直す。T1-9。 */
  userName?: string | null
  artifactId?: string
  /** つないだとき・聞き直したときの役割。閉じると決めた接続は null。 */
  role?: ArtifactRole | null
  /** 役割が効く期限（ミリ秒）。これを過ぎた接続には、配らない。 */
  expiresAt?: number | null
  /** 権限を最後に確かめた時刻。 */
  checkedAt?: number
  /** 画面の決まりの版が、部屋と同じか。違えば、本文の更新を受けない。 */
  rulesOk?: boolean
  /**
   * 画面が名乗った決まりの版（ヘッダーの値のまま。名乗らなければ空）。TE-0: 接続がデプロイをまたいで残ったとき
   * （部屋の版が上がったとき）にも、メッセージごとに部屋の版と照らして、古い画面を閉じるため。
   */
  rulesClaim?: string
  /**
   * 画面が「自分の更新をまとめて送る」と名乗った接続（TY-1 の S9。券に入っていたもの）。TY-1 では持つだけ。TY-2 が、回数の
   * 上限の段を選ぶのに使う。偽れるので、守りには使わない。
   */
  batches?: boolean
  /**
   * 画面が「回数の上限の断り（`rate`）を知る」と名乗った接続（TY-2。券に入っていたもの）。越えたとき、名乗った接続は `rate` で
   * 断り（切らない）、名乗らない接続は閉じる（古い画面は `rate` を読み捨てるので、断るだけだと続きを送り続ける）。
   */
  knowsRate?: boolean
  /** 部屋が閉じると決めた接続。閉じ終わる前でも、配らず、受けない。 */
  closing?: boolean
  /** 中身の検査などで更新を断った接続。つなぎ直すまで、本文の更新を受けない（続きの更新は、断った分に頼るため）。 */
  rejected?: boolean
  /** y-partyserver が入れる、この接続のカーソルの ID。 */
  readonly __ypsAwarenessIds?: readonly number[]
}

/** 部屋の数字。既定は SPEC 6.1 の上限（`LIMITS`）。確定は T1-4c。 */
export interface RoomTuning {
  /** 文書1つの保存の合計。つなぎ直しの差分（sync step 2）の1通の上限も兼ねる。 */
  maxDocBytes: number
  /** ふだんの更新とカーソルの1通。 */
  maxMessageBytes: number
  /** 部屋の保存の1行。 */
  chunkBytes: number
  /** まとめを始める、更新の行数。 */
  compactAfterUpdates: number
  /** まとめを始める、更新の合計のバイト数。 */
  compactAfterBytes: number
  /** 権限の聞き直しの間（ミリ秒）。 */
  recheckMs: number
  /** 1つの接続のカーソルの数。 */
  maxCursors: number
  /** 文書の構造の数。 */
  maxStructs: number
  /** カーソル1つの JSON の大きさ。 */
  maxCursorBytes: number
  /**
   * 文書の形の行き先（T2a-2）。`DOC_RULES.editor` なら、段1の素の文字の文書を、読み込むときにエディターの形へ1度だけ
   * 変え、新しい文書もエディターの形で始める。`DOC_RULES.plainText` なら、変えない（段1のまま）。
   * 既定は `DOC_RULES_TARGET`（画面のエディター T2a-5 が入るまで素の文字）。
   */
  docRulesTarget: DocRulesVersion
  /**
   * エディターの形の文書の決まりの版（TE-0。既定は `DOC_EDITOR_RULES`）。部屋は、エディターの形の文書の版として、この数を
   * 画面に言う。テストは、ここを進めて「部屋より古い決まりの画面」を作る。
   */
  docEditorRules: number
  /**
   * スライドの決まりの版（TG-1。既定は `SLIDES_RULES_TARGET`）。部屋はスライドの版として、この数を画面に言う。文書の門
   * （TE-0）と同じく、これより古い版を名乗る画面は、中身を受けずに閉じる。テストは、ここを進めて古い画面を作る。
   */
  slidesRules: number
  /** 確かめが済んでいない保留の数の上限（部屋全体）。T2a-2。 */
  maxHoldsPerRoom: number
  /** 確かめが済んでいない保留の数の上限（人ごと）。T2a-2。 */
  maxHoldsPerUser: number
  /** 当たらない待ち（Yjs が待たせている分）の中身の合計の上限（1人。v1 のバイト数）。TC-10。 */
  maxPendingBytesPerUser: number
  /** 当たらない待ちの中身の合計の上限（部屋。v1 のバイト数）。TC-10。 */
  maxPendingBytesPerRoom: number
  /** 人が触っているブロックへの「入れ直し」を断る時間（ミリ秒。0 で切る）。T2a-3。 */
  busyWindowMs: number
  /** 文字を救う時間（ミリ秒。0 で、文字を救う仕組みを切る）。T2a-3。 */
  rescueTtlMs: number
  /** 流す書き込みの、1回ごとの間（ミリ秒）。T2a-3。 */
  streamStepMs: number
  /** 流す書き込みを、何回までに分けて配るか（長い書き込みでも、配り終わるまでの時間を抑える）。T2a-3。 */
  streamMaxBatches: number
  /** 保留を作った人がつながっていないとき、その保留を片づけるまでの時間（ミリ秒）。T2a-3。 */
  holdStaleMs: number
  /** つながっていても、保留を片づけるまでの時間（ミリ秒）。T2a-3。 */
  holdMaxAgeMs: number
  /** 同じ人が書き続けている間、「最後に直した人」を D1 に送る間（ミリ秒）。T2a-11。 */
  lastEditSameMs: number
  /** 直した人が替わったとき、前に送ってから空ける間（ミリ秒）。T2a-11。 */
  lastEditSwitchMs: number
  /**
   * 一覧のカードの下見を作る（TH-2）。既定は作る。人ごとの設定 `preferences.listPreviews`（一覧で下見を見るか）とは別の物。版の写しの時刻だけを見るテスト（アラームの時刻が写しの予定と同じことを
   * 確かめるもの）が切る。
   */
  previewWake: boolean
  /** ボードの、消していない要素の数の上限（T3a-2。既定は `@app/board` の `BOARD_LIMITS.elements`）。 */
  maxBoardElements: number
  /**
   * エージェントがボードに書いた後、書いている印（awareness のエージェントのカーソル）を残す時間（ミリ秒。T3a-6）。続けて
   * 書けば延びる。消えたら、画面が「Done」を出す。
   */
  boardAgentLingerMs: number
  /** スライドの、生きたスライドの数の上限（TL-2。既定は `@app/slides` の `MAX_SLIDES`）。 */
  maxSlides: number
  /** スライドの、1つの欄の字数の上限（TL-2。隠れた欄にも掛かる。既定は `@app/slides` の `MAX_SLOT_CHARS`）。 */
  maxSlotChars: number
  /** ページのソースの UTF-8 のバイト数の上限（TP-2。既定は `@app/shared` の `PAGE_LIMITS.sourceBytes`）。 */
  maxPageSourceBytes: number
  /** シートの上限（TS-2。既定は `@app/sheet` の limits.ts・marks.ts の数）。 */
  sheetLimits: SheetLimits
  /**
   * 「軽くする」（TC-2）を自動でするとき、人の最後の書き込みから空ける時間（ミリ秒）。人が打っている最中を避ける。
   */
  compactQuietMs: number
  /** 自動で軽くしたいと決めてから、人が打ち続けていても、これ以上は待たない（ミリ秒）。 */
  compactMaxWaitMs: number
  /** 編集の人の「軽くする」を、続けて受ける間（ミリ秒。これより早い2回目は断る）。 */
  compactMinIntervalMs: number
  /** 写した中身が合わずにやめた後、自動でやり直すまでの間（ミリ秒）。 */
  compactRetryMs: number
  /**
   * 前に軽くした後の構造の数から、これだけ（上限に対する割合）増えるまでは、自動では軽くしない（中身そのものが 8 割を越える
   * 部屋で、軽くし続けないため）。
   */
  compactRegrowShare: number
  /** エージェントの書き込みが落ち着いたとみなす時間（ミリ秒。TV-1）。この後に `agent_done` の版を写す。 */
  agentDoneQuietMs: number
  /**
   * 画面が自分の更新をまとめて送る間（ミリ秒。TY-1。SPEC_room_writes_v02 6章）。hello で画面に言う。0 なら、画面は今までどおり
   * 1通ずつ送る。部屋の受け方は変えない（届いた1通は、その場で1つの取引で保存する）。250 より短くするときは、TY-2 の回数の
   * 上限も見直す。
   */
  sendWindowMs: number
  /**
   * 人の更新の、利用者ごとの回数の上限（TY-2。SPEC_room_writes_v02 9.1）。`windowMs` の間に保存してよい通の数。`batched` は、
   * まとめると名乗った接続で、部屋の W（`sendWindowMs`）が 0 より大きいとき（シートの部屋は当たらない）。`single` はそのほか。
   * W を 250 より短くするときは、`batched` も見直す。
   */
  writeRate: { windowMs: number; batched: number; single: number }
}

/** 画面が自分の更新をまとめて送る間の既定（ミリ秒。TY-1。SPEC_room_writes_v02 の W。仮の決め）。 */
export const SEND_WINDOW_MS = 500

/** 落とす用意の途中で鳴ったアラームを、かけ直すまでの間（ミリ秒。直し G のレビューの軽い点）。 */
export const DROP_REARM_MS = 200
/** かけ直しを続けてよい長さ（ミリ秒）。越えたら、待たずにその場で落とす（部屋を起こし続けないため）。 */
export const DROP_REARM_LIMIT_MS = 30_000
/**
 * 完全削除で、落とすと決めてから、実際に落とすまでの間（ミリ秒。TF-10）。この間に、今の答えと閉じる知らせが部屋から出る。
 * アラームは、ほかの要求と同時に走りうる（https://developers.cloudflare.com/durable-objects/api/state/ 「A Durable
 * Object can run an alarm concurrently with another request」）。今の時刻にかけると、本物の Cloudflare では答えが出る前に
 * 鳴って、`abort` が答えを捨てていた（2026-12-01 に検証用の配置で見つけた）。
 */
export const DROP_AFTER_REPLY_MS = 1_000

export const DEFAULT_TUNING: RoomTuning = {
  maxDocBytes: LIMITS.artifactBytes,
  maxMessageBytes: LIMITS.messageBytes,
  chunkBytes: LIMITS.roomRowBytes,
  compactAfterUpdates: 500,
  compactAfterBytes: LIMITS.roomRowBytes,
  recheckMs: LIMITS.authzRecheckSeconds * 1000,
  maxCursors: LIMITS.cursorsPerConnection,
  maxStructs: LIMITS.docStructs,
  maxCursorBytes: LIMITS.cursorStateBytes,
  docRulesTarget: DOC_RULES_TARGET,
  docEditorRules: DOC_EDITOR_RULES,
  slidesRules: SLIDES_RULES_TARGET,
  maxHoldsPerRoom: MAX_HOLDS_PER_ROOM,
  maxHoldsPerUser: MAX_HOLDS_PER_USER,
  maxPendingBytesPerUser: MAX_PENDING_BYTES_PER_USER,
  maxPendingBytesPerRoom: MAX_PENDING_BYTES_PER_ROOM,
  busyWindowMs: 3000,
  rescueTtlMs: 60_000,
  streamStepMs: 40,
  streamMaxBatches: 60,
  holdStaleMs: 10 * 60_000,
  holdMaxAgeMs: 60 * 60_000,
  lastEditSameMs: LAST_EDIT_SAME_MS,
  lastEditSwitchMs: LAST_EDIT_SWITCH_MS,
  previewWake: true,
  maxBoardElements: BOARD_LIMITS.elements,
  boardAgentLingerMs: 2500,
  maxSlides: SLIDES_LIMITS.slides,
  maxSlotChars: SLIDES_LIMITS.slotChars,
  maxPageSourceBytes: PAGE_LIMITS.sourceBytes,
  sheetLimits: SHEET_LIMITS,
  compactQuietMs: 3000,
  compactMaxWaitMs: 60_000,
  compactMinIntervalMs: 120_000,
  compactRetryMs: 60 * 60_000,
  compactRegrowShare: 0.1,
  agentDoneQuietMs: AGENT_DONE_QUIET_MS,
  sendWindowMs: SEND_WINDOW_MS,
  writeRate: WRITE_RATE,
}

/** 部屋が作った更新の印（Yjs の origin）。 */
export const ROOM_ORIGIN = Symbol('room')

/** 手当てが、部屋の更新を重ねて作れる深さ（手当て → その更新の手当て → …）。 */
const MAX_HOOK_DEPTH = 4
/** アラームを、期限より少し後にかける（ちょうどの時刻だと、まだ切れていない）。 */
const ALARM_SLACK_MS = 5
/** 版の写しのアラームが失敗したとき、もう一度呼ぶまでの間。 */
const SNAPSHOT_RETRY_MS = 60_000

const APPLY_FAILURE_LIMIT = 3
const APPLY_BLOCK_MS = 10 * 60_000
const KV_APPLY_FAILURE = 'apply-failure:'
/** この数より多くの番号を持つ更新は、番号の持ち主をまとめて読む（TC-9）。 */
const OWNER_PREFETCH_MIN = 16
const KV_KIND = 'kind'
/** 部屋の保存が空で、D1 の版から始めたとき、その版の番号（直し L）。 */
const KV_STARTED_FROM = 'started-from-version'
/** 版から始めたことを D1 に残す知らせの、出し損ね（出せたら消す）。 */
const KV_START_NOTICE = 'started-from-version:pending'
const KV_SNAPSHOT_WAKE = 'alarm:snapshot'
/** エージェントの作業の版を写す時刻（TV-1。snapshot.ts の `onAgentAlarm`）。 */
const KV_AGENT_WAKE = 'alarm:agent-done'
const KV_HOLD = 'hold:'
const KV_SNAPSHOT_PREFIX = 'snapshot:'
/** 段1の文書を変えられなかった（上限を越える）印。あれば、読むだけで開く（T2a-2。形を変える決まりの 4）。 */
const KV_CONVERT_BLOCKED = 'doc:convert-blocked'
/** 変えられなかった知らせの、出し損ね（出せたら消す）。 */
const KV_CONVERT_NOTICE = 'doc:convert-blocked:pending'
/** 段1の文書を変えた記録（どの改訂番号から。記録だけ）。 */
const KV_CONVERTED = 'doc:converted-from'
/**
 * 型のスライドを HTML へ移し替えられなかった印（TJ-10。版 5）。あれば、読むだけで開く。開くたびに、もう1度移し替えを試す
 * （通れば消える）。知らせは、印が無かったときに1度だけ（`KV_CONVERT_NOTICE` で出す。出し損ねは次に読み込んだときに）。
 */
const KV_SLIDES_CONVERT_BLOCKED = 'slides:convert-blocked'
/** 型のスライドを HTML へ移し替えた記録（どの改訂番号から・何枚。記録だけ。TJ-10）。 */
const KV_SLIDES_CONVERTED = 'slides:converted-from'
/** 移し替えを監査に残す知らせの、出し損ね（出せたら消す。TJ-10）。 */
const KV_SLIDES_CONVERTED_NOTICE = 'slides:converted-from:pending'
/** 文書の出来事（text.rescued など）の送り口（D1 の events に送れたら消す）。T2a-3。 */
const KV_DOC_EVENT = 'doc-event:'
const KV_DOC_EVENT_SEQ = 'doc-event-seq'
/** 管理者に知らせた、壊れた記録の印（同じ壊れ方を、起きるたびに知らせ直さない）。修復で消える。 */
const KV_DAMAGE_REPORTED = 'damage:reported'
/**
 * エージェントの書き込みの冪等の印（T2a-4。版の写しの印と同じやり方）。`docedit:<印>` → `{ hash, exp, result }`。
 * 印は本体が作る（だれの・どの鍵の・どの文書の・どのキーか のハッシュ。キーそのものは入れない）。書き込みと同じ取引で
 * 覚えるので、保存の後・答えの前に落ちても、同じキーの2回目は書かずに1回目の結果を返す。
 */
const KV_EDIT_MARK = 'docedit:'
/**
 * 冪等の印の、期限の順の索引（`docedit-exp:<期限（ミリ秒、16桁）>:<印>` → 空）。印と同じ取引で書く。掃除は、この頭から
 * 期限の切れたものだけを見る（印の鍵はでたらめな順なので、印の頭から見ると、期限切れが残り続ける。レビュー2回目）。
 */
const KV_EDIT_EXP = 'docedit-exp:'
/** 1回の掃除で見る索引の数（書き込みのたびに掃除するので、たまっても数回で追いつく）。 */
const EDIT_SWEEP_BATCH = 200
/** 冪等の印を覚える長さ（冪等キーの結果と同じ24時間。lib/idempotency.ts の `IDEMPOTENCY_TTL_MS`）。 */
export const EDIT_MARK_TTL_MS = 24 * 60 * 60 * 1000
const HEX64 = /^[0-9a-f]{64}$/
/** 立て直しのときに、残っている接続を閉じるコード（Service Restart。画面は手元の編集を持ったまま、つなぎ直す）。 */
const CLOSE_RESTART = 1012

const userTag = (userId: string) => `u:${userId}`

/**
 * 番号の範囲を消すだけの更新（項目は持たない）。まだ文書に無い項目の範囲でもよい（Yjs が覚えておき、項目が届いたら
 * その場で消す）。解けない保留を片づけるのに使う（T2a-3）。
 */
function deleteRangesUpdate(ranges: Map<number, { from: number; to: number }>): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0) // 項目の数（client の数）
  encoding.writeVarUint(encoder, ranges.size)
  for (const [client, r] of ranges) {
    encoding.writeVarUint(encoder, client)
    encoding.writeVarUint(encoder, 1)
    encoding.writeVarUint(encoder, r.from)
    encoding.writeVarUint(encoder, Math.max(1, r.to - r.from + 1))
  }
  return encoding.toUint8Array(encoder)
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** `#commit` に渡す、更新の出どころ。 */
type CommitSource = { by: 'person'; conn: Connection<ConnState> } | { by: 'room' }

type CommitOutcome =
  /** `unchanged`: 当てても文書が変わらない更新だった（保存も配りもせず、番号も進めていない。T2a-3）。 */
  | { ok: true; rev: number; unchanged?: boolean }
  | {
      ok: false
      kind: 'rejected'
      reason: Exclude<WriteRejectReason, 'read-only' | 'rules-mismatch' | 'rate'>
      detail?: string
    }
  | { ok: false; kind: 'save-failed' }
  | { ok: false; kind: 'resetting' }
  /** 形は読めるが、当てられない（写しで試して失敗した）。何も保存していない。 */
  | { ok: false; kind: 'invalid' }
  /** 確かめが済んでいない保留が、上限に達した。何も保存していない。送った人の手元の編集は捨てさせない。 */
  | { ok: false; kind: 'holds-full' }

/** 部屋の今の様子（テストと、T1-4c の計測が読む。本体の入口からは届かない）。 */
export interface RoomInspection {
  connections: { userId: string | undefined; role: ArtifactRole | null | undefined; rulesOk: boolean | undefined }[]
  kind: ArtifactKind | null
  rejectedWrites: number
  accessQueries: number
  docBytes: number
  hasPending: boolean
  /** 当たらない待ちの中身の合計（v1 のバイト数。TC-10）。 */
  pendingBytes: number
  alarm: number | null
  usedTickets: number
  holds: HeldUpdate[]
  frozen: boolean
  /** 部屋の文書を、保存から読み込んだか（修復は読み込まずに動く）。 */
  loaded: boolean
  /** 当てられるかを試す写しを、今持っているか。 */
  probing: boolean
  store: StoreStats
  /** エージェントの書き込みの土台（T2a-3）。作っていなければ null。 */
  docOps: {
    blockVersions: number
    rescueRows: Record<string, number> | null
    rescueRanges: number
    rescueRowsWritten: number
    rescueUpdates: number
    rescueNotInsertOnly: number
    eventsQueued: number
  } | null
}

export class ArtifactRoom extends withYjs(Server<Bindings>) {
  // WebSocket Hibernation を使う（眠らせる決まりの1）。
  static options = { hibernate: true }

  // 下の変数は、休眠で失ってよいものだけ（保存から作り直せる、または数え直せる）。
  #store: RoomStore | null = null
  #loaded = false
  #applying = false
  /** 当てられるかを試す、文書の写し。最初の書き込みで作り、汚れたら捨てる（次の書き込みで作り直す）。 */
  #probe: Doc | null = null
  #rejectedWrites = 0
  /** 人の更新の回数（TY-2）。部屋のメモリーだけ（休眠・起き直しで 0 から）。 */
  readonly #writeRate = new WriteRate()
  #accessQueries = 0
  /** 進行中の聞き直し（同時に何度も聞かない）。 */
  #recheck: Promise<{ closed: number; roleChanged: number }> | null = null
  #accessVersion = 0
  /** 立て直しの最中。メッセージも、新しい接続も受けない。 */
  #resetting = false
  /**
   * 読むだけの読み取りが見つけた止まる式の控え（TS-8。SPEC v07 4.9 の P10 の (4)）。部屋の文書の外（この部屋の記憶の中だけ）。
   * 版・写し・画面には出ない。改訂番号が今と違えば使わない（中身が変われば捨てる）。部屋が眠ると消える（次の読み取りが探し直す）。
   */
  #sheetReadHints: { rev: number; marks: MarkCandidate[] } | null = null
  /** 落とす用意の途中でアラームをかけ直し始めた時刻（上限を数えるため）。 */
  #rearmSince: number | null = null
  /** 落とすと決めた（`#dropAfterReply`）。次のアラームで、この理由で落とす。決めたら、もう何も受けない。 */
  #drop: { reason: string; retryAlarm: boolean; at: number } | null = null
  /** 本体が付けた部屋の名前（`ctx.id.name` が無い実行環境のための控え）。 */
  #nameFromHeader: string | null = null
  /**
   * 部屋が作る更新（形を変える、版から始める）の間だけ、検査の形を決める（T2a-2）。ふだんは null で、形は文書の中身で
   * 見分ける（`docForm`）。
   */
  #rulesOverride: DocRulesVersion | null = null
  /** 段1の文書を変えられず、読むだけで開いている（読み込みで決める。T2a-2）。 */
  #convertBlocked = false
  /**
   * 版 5 の部屋が、版から始める間だけ、型のスライドを入れさせる（TJ-10）。入れた直後に `#ensureSlidesHtml` が移し替える
   * （移し替えられなければ、読むだけで開く）。
   */
  #slidesLegacyStart = false
  /** エージェントの書き込みの土台（T2a-3）。エディターの形の文書で、最初の書き込みの前に作る。休眠で消えてよい。 */
  #session: DocSession | null = null
  #rescueStore: RescueStore | null = null
  /** 出来事の送り口に、送っていないものがあるかもしれない（起きた直後は、あるとみなす）。 */
  #eventsMaybe = true
  #eventsSending = false
  /** 最後に直した人の記録（T2a-11。room/last-edit.ts）。休眠で消えてよい（待っている記録は保存に置く）。 */
  #lastEditRecorder: LastEditRecorder | null = null
  #previewWake: PreviewWake | null = null
  /** ボードの検査（要素の数の上限ごとに作る。T3a-2）。 */
  #boardRules: { limit: number; rules: ContentRules } | null = null
  /**
   * 画面に最後に知らせた、構造の数の段（T3a-6。SPEC v06 R14 の (5)）。部屋のメモリーだけ（眠って起きたら null。null のときは
   * `ok` でなければ知らせ直す。同じ段が2回届いても、画面は変えない）。
   */
  #capacityTold: RoomCapacityLevel | null = null
  /**
   * ボードに書いているエージェントの印（T3a-6。SPEC v06 W18）。エージェント（鍵か OAuth の券）ごとに、awareness の番号と、
   * 最後の書き込みの順番。最後の書き込みから `boardAgentLingerMs` たつと消す（画面は、消えたら「Done」を出す）。
   */
  #boardAgents = new Map<string, { clientID: number; clock: number; seq: number }>()
  /** カーソルで覚えた番号（`#cursorClaimSet`。TC-9）。 */
  #cursorClaims: Set<number> | null = null
  #boardAgentSeq = 0
  /**
   * 部屋が自分で置いたカーソル（エージェント）の awareness の番号（T3a-6）。画面の provider は、受け取った相手の状態も部屋へ
   * 送り返すので、守り（`guardAwareness`）がこの番号を「送った人の新しいカーソル」として受け取ると、エージェントの印が送った人の
   * 名前に書き換わり、エージェントが消えたように見えた（2人目の画面があるとき）。この番号は、どの接続からも受け取らない。
   * 消した後も外さない（消した後に、行き違いで古い状態が送り返されても、人のカーソルにしない）。メモリーだけ（眠ると空に戻る。
   * 番号は 31 ビットの乱数で、エージェントの書き込み1回の流れごとに1つ）。
   */
  #roomCursorIds = new Set<number>()
  /** 確かめが古くて、まだ送っていない本文の更新（接続ごと。TF-7）。 */
  #owed = new Map<string, { frames: Uint8Array[]; bytes: number }>()
  #owing = false
  /** スライドの検査（上限ごとに作る。TL-2）。 */
  #slidesRules: { key: string; rules: ContentRules } | null = null
  /** ページの検査（上限ごとに作る。TP-2）。 */
  #pageRules: { limit: number; rules: ContentRules } | null = null
  /** シートの検査（上限ごとに作る。TS-2）。 */
  #sheetRules: { key: string; rules: ContentRules } | null = null
  /** 人の最後の書き込みの時刻（TC-2。自動で軽くするのを、人が打っている最中に始めない）。眠ると 0（静か、とみなす）。 */
  #lastPersonWrite = 0
  /** 軽くしている最中（版を写すのを待つ間に、2回目を始めない）。 */
  #compacting = false

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env)
    // 眠らせる決まりの3: 心拍（"ping"）には、部屋を起こさずに "pong" が返る。
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  // ---- 差し替えられる所（テストと、あとの作業のため。外からは呼べない） ------------------------------

  /** 部屋の数字。 */
  protected tuning(): RoomTuning {
    return DEFAULT_TUNING
  }

  /** 今の時刻（ミリ秒）。 */
  protected now(): number {
    return Date.now()
  }

  /**
   * 権限を聞く所は、部屋の中ではここ1つ。何人ぶんでも、D1 への問い合わせは1回（authz の `roomAccess`）。
   * 答えに入っていない人は、権限なし。聞けなかったら例外（呼んだ側が、安全側に倒す）。
   */
  protected queryAccess(userIds: readonly string[]): Promise<Map<string, RoomAccess>> {
    return roomAccess(primaryDb(this.env.DB), this.artifactId, userIds, this.now())
  }

  /** 種類ごとの中身の検査と手当て（差し込み口の 1 と 2）。文書は、形（決まりの版）ごとに分ける（T2a-2）。 */
  protected contentRules(kind: ArtifactKind | null): ContentRules {
    if (kind === 'board') {
      const limit = this.tuning().maxBoardElements
      if (this.#boardRules?.limit !== limit) this.#boardRules = { limit, rules: boardRules(limit) }
      return this.#boardRules.rules
    }
    if (kind === 'slides') {
      const t = this.tuning()
      // M2: HTML のスライド・テーマ・共通の CSS を書けるかは、部屋の版から（`htmlSlidesEnabled`。版 4 から）。
      const htmlEnabled = htmlSlidesEnabled(t.slidesRules)
      // TJ-10: 版 5 から、型のスライドを閉じる（型の名前の `:l` と、ノート以外の欄への書き込みを断る）。版から始める間だけ開く。
      const htmlOnly = slidesHtmlOnly(t.slidesRules) && !this.#slidesLegacyStart
      const key = `${t.maxSlides}:${t.maxSlotChars}:${t.slidesRules}:${htmlOnly}`
      if (this.#slidesRules?.key !== key)
        this.#slidesRules = {
          key,
          rules: slidesRules({
            slides: t.maxSlides,
            slotChars: t.maxSlotChars,
            notesChars: SLIDES_LIMITS.notesChars,
            htmlEnabled,
            htmlOnly,
          }),
        }
      return this.#slidesRules.rules
    }
    if (kind === 'page') {
      const limit = this.tuning().maxPageSourceBytes
      if (this.#pageRules?.limit !== limit) this.#pageRules = { limit, rules: pageRules({ sourceBytes: limit }) }
      return this.#pageRules.rules
    }
    if (kind === 'sheet') {
      const limits = this.tuning().sheetLimits
      const key = JSON.stringify(limits)
      if (this.#sheetRules?.key !== key) this.#sheetRules = { key, rules: sheetRules(limits) }
      return this.#sheetRules.rules
    }
    return rulesFor(kind, this.#docRules())
  }

  /** 文書の形（決まりの版）。部屋が作る更新の間は、その形。ふだんは中身で見分ける。 */
  #docRules(): DocRulesVersion {
    return this.#rulesOverride ?? rulesVersionOf(docForm(this.document))
  }

  /** 部屋の決まりの版（画面が名乗った版と照らす）。文書は形の版。ボードは `BOARD_RULES_TARGET`（T3a-2）。 */
  #roomRulesVersion(): number {
    if (this.kind === 'doc') {
      const form = this.#docRules()
      return form === DOC_RULES.editor ? this.tuning().docEditorRules : form
    }
    if (this.kind === 'board') return BOARD_RULES_TARGET
    if (this.kind === 'slides') return this.tuning().slidesRules
    if (this.kind === 'page') return PAGE_RULES_TARGET
    if (this.kind === 'sheet') return SHEET_RULES_TARGET
    return ROOM_RULES_VERSION
  }

  /** 決まりの版を決めて、部屋が作った更新を入れる（形を変える・版から始める）。 */
  #commitAs(rules: DocRulesVersion, update: Uint8Array): RoomUpdateResult {
    const before = this.#rulesOverride
    this.#rulesOverride = rules
    try {
      return this.commitRoomUpdate(update)
    } finally {
      this.#rulesOverride = before
    }
  }

  /** 保存する（1つの取引: 追記・改訂番号・一緒に書くもの）。失敗したら例外。 */
  protected persist(update: Uint8Array, extra?: (tx: RoomTx) => void): { rev: number; seq: number; advanced: boolean } {
    return this.store.commit(update, extra)
  }

  /** 当てる。y-partyserver が、文書の update の合図で、生きている接続に配る。 */
  protected applyToDocument(update: Uint8Array, origin: unknown): void {
    applyUpdate(this.document, update, origin)
  }

  /**
   * 当てられるかを、文書の写しで試す（SPEC 6.2「当てられない更新」）。当てられなければ例外。
   * 写しは部屋の文書と同じ中身を持ち続けるので、試すのにかかるのは、更新の大きさぶんだけ。
   */
  protected probeUpdate(update: Uint8Array): { before: PendingRefs; after: PendingRefs } {
    if (!this.#probe) {
      const copy = new Doc({ gc: this.document.gc })
      applyUpdate(copy, encodeStateAsUpdate(this.document))
      this.#probe = copy
    }
    // 当たらない待ちの前後（TC-10）。Yjs は待ちのバイト列を置き換えるので、参照を持てば前の中身が残る。
    const before = pendingRefs(this.#probe)
    applyUpdate(this.#probe, update)
    return { before, after: pendingRefs(this.#probe) }
  }

  /**
   * 流す書き込みの間を空ける（T2a-3）。部屋が要求に答えている間だけ待つ（要求の外に残るタイマーにしない）。
   * `scheduler.wait` の無い実行環境（bun のテスト）では、待たない。
   */
  protected pause(ms: number): Promise<void> {
    const s = (globalThis as { scheduler?: { wait?: (ms: number) => Promise<void> } }).scheduler
    return s?.wait ? s.wait(ms) : Promise.resolve()
  }

  /** 最後に直した人を書く、D1（T2a-11）。テストが差し替える。 */
  protected lastEditDb(): DrizzleD1Database {
    return primaryDb(this.env.DB)
  }

  /** 一覧のカードの下見を書く、D1（TH-2）。テストが差し替える。 */
  protected previewDb(): DrizzleD1Database {
    return primaryDb(this.env.DB)
  }

  /** 管理者への知らせと監査を書く、D1。 */
  protected adminDb(): DrizzleD1Database {
    return primaryDb(this.env.DB)
  }

  /** 修復で外した記録の退避先（R2）。 */
  protected quarantineBucket(): Pick<R2Bucket, 'put'> {
    return this.env.FILES
  }

  #dropProbe(): void {
    this.#probe?.destroy()
    this.#probe = null
  }

  // ---- 保存 -------------------------------------------------------------------------------------

  /** 文書・ボードの ID（＝ 部屋の名前）。 */
  protected get artifactId(): string {
    return this.ctx.id.name ?? this.#nameFromHeader ?? this.name
  }

  /** 部屋の SQLite。表が無ければ作る。文書を読み込まなくても使える（接続券、文字の値）。 */
  protected get store(): RoomStore {
    if (!this.#store) {
      const t = this.tuning()
      this.#store = new RoomStore(this.ctx.storage as RoomStorage, {
        compactAfterUpdates: t.compactAfterUpdates,
        compactAfterBytes: t.compactAfterBytes,
        chunkBytes: t.chunkBytes,
      })
    }
    return this.#store
  }

  /** 種類。最初につないだときに、本体が券に入れたものを覚える（変わらない値）。 */
  protected get kind(): ArtifactKind | null {
    const stored = this.store.kvGet(KV_KIND)
    return isArtifactKind(stored) ? stored : null
  }

  /** 部屋の世代（TC-2。「軽くする」のたびに 1 進む。無ければ 0）。 */
  protected get generation(): number {
    const v = Number(this.store.kvGet(KV_GENERATION))
    return Number.isSafeInteger(v) && v > 0 ? v : 0
  }

  /** 部屋が編集を止めているか（壊れた記録が見つかった、保守の書き込み止め）。 */
  protected get frozen(): boolean {
    return this.env.WRITE_FREEZE === '1' || (this.#loaded && (this.store.damaged || this.#convertBlocked))
  }

  async onLoad(): Promise<void> {
    const store = this.store
    this.#dropSession()
    store.load(this.document)
    this.#loaded = true
    this.#dropProbe()
    if (store.damaged) this.ctx.waitUntil(this.#reportDamage())
    // 版から始めた知らせを出し損ねていたら、出し直す（直し L）。
    if (store.kvGet(KV_START_NOTICE) !== null) this.ctx.waitUntil(this.#sendStartNotice())
    // 段1の文書を変えられなかった印と、その知らせの出し損ね（T2a-2）。
    this.#convertBlocked = store.kvGet(KV_CONVERT_BLOCKED) !== null || store.kvGet(KV_SLIDES_CONVERT_BLOCKED) !== null
    if (store.kvGet(KV_CONVERT_NOTICE) !== null) this.ctx.waitUntil(this.#sendConvertNotice())
    if (store.kvGet(KV_SLIDES_CONVERTED_NOTICE) !== null) this.ctx.waitUntil(this.#sendSlidesConvertedNotice())
    // 直し L: 保存が空の部屋（複製でできた写しが、初めて開かれた）は、D1 の「今の版」から始める。
    // 読めなければ例外のまま（空で始めて、空に近い中身を版にしないため。次に開くときに、もう1度読む）。
    // 版から始めて、中身が空のまま（生きた要素の無いボードの複製。T3a-2 R14）の部屋は、もう1度始めない（印は部屋の保存に
    // あるので、保存が消えたときは印も無く、今までどおり版から始める）。
    if (store.rev === 0 && !store.damaged && this.env.WRITE_FREEZE !== '1' && store.kvGet(KV_STARTED_FROM) === null)
      await this.#startFromCurrentVersion()
    // T2a-2: 段1の素の文字の文書を、エディターの形へ1度だけ変える（行き先がエディターの形のときだけ）。新しい文書も、
    // ここでエディターの形で始める。人が開いたときも、エージェントの読む口・版の写しの頼みで初めて開いたときも、同じ道。
    await this.#ensureDocForm()
    // TJ-10: 版 5 の部屋は、型のスライドを HTML のスライドへ1度だけ移し替える（開くたび。型のスライドが無ければ何もしない）。
    await this.#ensureSlidesHtml()
    // TS-5: 書式と列の幅の入れ物が無いシート（前の決まりで作ったもの）に、部屋が入れ物を足す。
    this.#ensureSheetContainers()
    // 立て直したあとに記録が溜まっていたら、ここでまとめる。
    try {
      if (store.shouldCompact()) store.compact(this.document)
    } catch {
      console.error('room: compaction after loading failed')
    }
  }

  /**
   * TS-5 より前のシートに `styles`・`colWidths` を足す（部屋の更新。人が初めて書く時に同時に作って、片方が断られないように）。
   * 書き込みを止めている部屋・壊れた部屋では足さない（足せなければ、画面が初めて書く時に作る、のまま）。
   */
  #ensureSheetContainers(): void {
    if (this.kind !== 'sheet' || this.store.damaged || this.env.WRITE_FREEZE === '1') return
    const update = sheetLooksContainersUpdate(this.document)
    if (!update) return
    const r = this.commitRoomUpdate(update)
    if (!r.ok) console.error(`room: adding the sheet style containers was refused (${r.reason})`)
  }

  /** 版の行を読む D1（主だけ）。テストが差し替える。 */
  protected versionDb(): DrizzleD1Database {
    return primaryDb(this.env.DB)
  }

  async #startFromCurrentVersion(): Promise<void> {
    const current = await readCurrentVersion({ env: this.env, artifactId: this.artifactId }, this.versionDb())
    if (!current) return
    // 種類は、ふつうは最初の接続の券から覚える。ここでは中身の検査に要るので、D1 の値で先に覚える（変わらない値）。
    if (this.kind === null && isArtifactKind(current.kind)) this.store.kvSet(KV_KIND, current.kind)
    // 複製したばかりでないのに保存が空（前に開いた部屋の保存が消えた・壊れた）: 最後の版より後の編集は失われて
    // いるので、黙って始めない。壊れたときと同じ知らせ（監査 room.damaged と管理者への通知）を先に出す。
    // 知らせられなければ例外のまま（部屋を開かない。次に開くときに、もう1度）。
    // T2a-2: 古い形（段1の素の文字）の版から始めるときは、行き先がエディターの形なら、同じ変換を通してから入れる
    // （形を変える決まりの 6）。変えた結果が上限を越えるなら、古い形のまま入れて、読むだけで開く（決まりの 4）。
    const result = this.#startContent(current.bytes, current.freshCopy)
    if (!result.ok) throw new Error(`room: starting from the current version was refused (${result.reason})`)
    // どの版から始めたかを、部屋の記録に残す（複製でも、そうでなくても）。
    this.store.kvSet(KV_STARTED_FROM, String(current.versionNo))
    noteStartedFromVersion(this.#snapshotContext(), current.versionNo)
    // D1 に印（と、複製したばかりでなければ壊れた知らせ）を残す。中身が入った後に出すので、開けないまま知らせが
    // 重なることは無い。出せなければ印を部屋に残し、次に起きたときに出し直す。
    this.store.kvSet(KV_START_NOTICE, JSON.stringify({ versionNo: current.versionNo, freshCopy: current.freshCopy }))
    await this.#sendStartNotice()
  }

  /** 版の中身を、空の部屋に入れる（版から始める）。形に合わせた検査で入れる。 */
  #startContent(bytes: Uint8Array, freshCopy = false): RoomUpdateResult {
    // ボード（T3a-2、R14）: 複製したばかりなら、今の要素だけから始める（構造の数を引き継がない。複製して続けられるように）。
    // 生きた要素が無ければ、空のまま始める（版の状態を入れると、消えた値の項目ごと構造の数を引き継ぐ。レビュー3回目の中）。
    if (this.kind === 'board' && freshCopy) {
      const fresh = boardFreshStartUpdate(bytes)
      return fresh === null ? { ok: true, rev: this.store.rev } : this.commitRoomUpdate(fresh)
    }
    if (this.kind === 'board') {
      const whole = this.commitRoomUpdate(bytes)
      if (whole.ok || whole.reason !== 'content') return whole
      // 版が前の決まりの形（版 2 のマップの形。T3a-2 から T3a-2b までの間）: 今の部屋の検査が断るので、そのままでは部屋が
      // 開かなかった（R16 の 2）。今の決まりで読める要素だけで始める（マップの形は読めないので、空で始める）。
      console.error('room: the current board version uses older rules; starting from what today’s rules can read')
      const fresh = boardFreshStartUpdate(bytes)
      return fresh === null ? { ok: true, rev: this.store.rev } : this.commitRoomUpdate(fresh)
    }
    // スライド（TL-2）: 複製したばかりなら、生きたスライドだけから始める（消したスライドの印と欄の根を引き継がない）。
    if (this.kind === 'slides') {
      // TJ-10: 版 5 でも、版の型のスライドはそのまま入れる（入れた直後に `#ensureSlidesHtml` が移し替える）。
      this.#slidesLegacyStart = true
      try {
        if (!freshCopy) return this.commitRoomUpdate(bytes)
        // 複製したばかりなら、生きたスライドだけから始める（消したスライドの印と欄の根を引き継がない。TL-2）。
        const fresh = slidesFreshStartUpdate(bytes)
        return fresh === null ? { ok: true, rev: this.store.rev } : this.commitRoomUpdate(fresh)
      } finally {
        this.#slidesLegacyStart = false
      }
    }
    // ページ（TP-2）: 複製したばかりなら、今のソースと形だけから始める（消した文字の跡を引き継がない）。
    if (this.kind === 'page' && freshCopy) {
      const fresh = pageFreshStartUpdate(bytes)
      return fresh === null ? { ok: true, rev: this.store.rev } : this.commitRoomUpdate(fresh)
    }
    // シート（TS-2。v07 6.2 の2）: 複製したばかりなら、今の値・数の形・並びだけから始める（構造の数を引き継がない。10 割の後に
    // 複製して続けられるように）。
    if (this.kind === 'sheet' && freshCopy) {
      const fresh = sheetFreshStartUpdate(bytes)
      return fresh === null ? { ok: true, rev: this.store.rev } : this.commitRoomUpdate(fresh)
    }
    if (this.kind !== 'doc') return this.commitRoomUpdate(bytes)
    const version = withVersionDoc(bytes, (d, form) => ({ form, text: form === 'plain' ? legacyText(d) : '' }))
    if (version.form === 'editor' && freshCopy) {
      // 文書（T2b-17。F14）: 複製したばかりなら、今のタブと本文だけから始める（構造の数を引き継がない）。部屋の検査に
      // 断られたら（起きないはず）、版の写しをそのまま入れる（写しを開けなくしない）。
      const fresh = docFreshStartUpdate(bytes)
      if (fresh !== null) {
        const started = this.#commitAs(DOC_RULES.editor, fresh)
        if (started.ok) return started
        console.error('room: the fresh start of a copied document was refused; starting from the version as is')
      }
    }
    if (version.form === 'editor') return this.#commitAs(DOC_RULES.editor, bytes)
    if (this.tuning().docRulesTarget !== DOC_RULES.editor) return this.#commitAs(DOC_RULES.plainText, bytes)
    const t = this.tuning()
    const built = editorStartUpdate(this.document, plainTextToNodes(version.text))
    if (built.structs <= t.maxStructs && built.storedBytes <= t.maxDocBytes) {
      const converted = this.#commitAs(DOC_RULES.editor, built.update)
      if (converted.ok || (converted.reason !== 'too-large' && converted.reason !== 'too-many-parts')) return converted
    }
    const plain = this.#commitAs(DOC_RULES.plainText, bytes)
    if (plain.ok) this.#blockConversion({ rev: plain.rev, structs: built.structs, bytes: built.storedBytes })
    return plain
  }

  /**
   * T2a-2: 段1の素の文字の文書を、エディターの形へ1度だけ変える（SPEC v05 3章「形を変える決まり」）。
   *   1. 行き先がエディターの形で、文書がまだ段1の形のときだけ（タブがあれば、もう変えてある。二重に変えない）。
   *      壊れた記録・書き込み止め・変えられない印があれば、何もしない。
   *   2. 変えた結果が上限（構造の数・文書の大きさ）を越えるなら、変えない。読むだけで開き、管理者に知らせる。
   *   3. 変える前に版を写す（まだ版になっていない変更があるときだけ。`onlyIfChanged`）。頼みの印は、文書と改訂番号から
   *      決めた値なので、写した後・印を覚える前に落ちても、やり直しで同じ版が返る（2つ目を作らない。直しの一覧の 61）。
   *      写せなければ例外（部屋を開かない。次に開くときに、もう1度）。
   *   4. 変える更新（素の文字を消し、タブを作り、段落を入れる）を、部屋の1つの取引で入れる。タブがあることが「変えた」の
   *      印なので、途中で落ちても、変えたか変えていないかのどちらか（形を変える決まりの 2）。
   * 新しい文書（何も無い）も、ここでエディターの形（空の段落1つ）で始める。そのときは写す版が無い。
   */
  async #ensureDocForm(): Promise<void> {
    const store = this.store
    const t = this.tuning()
    if (this.kind !== 'doc' || t.docRulesTarget !== DOC_RULES.editor) return
    if (store.damaged || this.env.WRITE_FREEZE === '1' || this.#convertBlocked) return
    if (docForm(this.document) === 'editor') return
    const fromRev = store.rev
    const built = editorStartUpdate(this.document, plainTextToNodes(legacyText(this.document)))
    if (built.structs > t.maxStructs || built.storedBytes > t.maxDocBytes) {
      this.#blockConversion({ rev: fromRev, structs: built.structs, bytes: built.storedBytes })
      return
    }
    if (fromRev > 0) {
      const mark = await sha256Hex(`convert:${this.artifactId}:${fromRev}`)
      const saved = await takeSnapshot(this.#snapshotContext(), {
        trigger: 'manual',
        actor: SYSTEM_ACTOR,
        onlyIfChanged: true,
        mark,
      })
      if (!saved.ok) throw new Error(`room: the version before converting could not be saved (${saved.reason})`)
      // 待つ間に中身が動いた（読み込みの間は、ほかの書き込みは待たされるので、起きないはず）。次に開くときにやり直す。
      if (store.rev !== fromRev || docForm(this.document) === 'editor') {
        throw new Error('room: the document changed while converting')
      }
    }
    const result = this.#commitAs(DOC_RULES.editor, built.update)
    if (!result.ok) {
      if (result.reason === 'too-large' || result.reason === 'too-many-parts') {
        this.#blockConversion({ rev: fromRev, structs: built.structs, bytes: built.storedBytes })
        return
      }
      throw new Error(`room: converting the document was refused (${result.reason})`)
    }
    store.kvSet(KV_CONVERTED, JSON.stringify({ fromRev, rev: result.rev, at: this.now() }))
  }

  /**
   * TJ-10: 版 5（`slidesHtmlOnly`）の部屋で、型のスライドを HTML のスライドへ移し替える（SPEC_slides_ext_v03 5.5）。
   *   1. スライドで、版 5 のときだけ。版 4 以下では何もしない（前に付けた移し替えられない印は消す。版を戻した部屋を開ける）。
   *      壊れた記録・書き込み止め・段1の文書の印があれば何もしない。型のスライド（消したものも）が無ければ、印を消して終わり。
   *   2. 写しで移し替え、1枚ずつ文字・グラフ・画像を比べ、大きさ（1枚・CSS・合計）と部屋の上限（構造の数・保存の大きさ）を
   *      見る。通らなければ変えない。読むだけで開き、管理者に知らせる（印が無かったときだけ。開くたびに試し直す）。
   *   3. 変える前に版を写す（`onlyIfChanged`。頼みの印は改訂番号から決めた値なので、2度開いても版は1つ）。写せなければ 2 と同じ。
   *   4. 移し替える更新を、部屋の1つの取引で入れる（`:l` がすべて `html` になることが「移した」の印）。断られたら 2 と同じ。
   * 開いたままの部屋は移し替えない（読み込みの時だけ。コードを替えると部屋は起き直すので、次に読み込んだときに移す）。
   */
  async #ensureSlidesHtml(): Promise<void> {
    const store = this.store
    if (this.kind !== 'slides') return
    const blockedBefore = store.kvGet(KV_SLIDES_CONVERT_BLOCKED) !== null
    const unblock = () => {
      if (!blockedBefore) return
      store.kvDelete(KV_SLIDES_CONVERT_BLOCKED)
      this.#convertBlocked = store.kvGet(KV_CONVERT_BLOCKED) !== null
    }
    const t = this.tuning()
    if (!slidesHtmlOnly(t.slidesRules)) return unblock()
    if (store.damaged || this.env.WRITE_FREEZE === '1' || store.kvGet(KV_CONVERT_BLOCKED) !== null) return
    if (!hasLayoutSlides(this.document)) return unblock()
    const fromRev = store.rev
    const built = slidesHtmlUpdate(this.document, {
      ...CONVERT_HTML_LIMITS,
      structs: t.maxStructs,
      storedBytes: t.maxDocBytes,
    })
    const block = (info: Omit<ConversionBlocked, 'rev' | 'reason'>) =>
      this.#blockSlidesConversion({ rev: fromRev, reason: SLIDES_CONVERT_FAILED_REASON, ...info }, blockedBefore)
    if (!built.ok) {
      return block({ structs: 0, bytes: 0, cause: built.cause, slides: built.slides, count: built.layoutSlides })
    }
    const sizes = { structs: built.structs, bytes: built.storedBytes, count: built.converted }
    let versionNo: number | null = null
    if (fromRev > 0) {
      const mark = await sha256Hex(`convert-slides:${this.artifactId}:${fromRev}`)
      let saved: Awaited<ReturnType<typeof takeSnapshot>> | null = null
      try {
        saved = await takeSnapshot(this.#snapshotContext(), {
          trigger: 'manual',
          actor: SYSTEM_ACTOR,
          onlyIfChanged: true,
          mark,
        })
      } catch {
        saved = null
      }
      if (!saved?.ok) {
        console.error(`room: the version before moving slides to HTML could not be saved (${saved?.reason ?? 'error'})`)
        return block({ ...sizes, cause: 'snapshot' })
      }
      // 待つ間に中身が動いた（読み込みの間は、ほかの書き込みは待たされるので、起きないはず）。次に開くときにやり直す。
      if (store.rev !== fromRev) throw new Error('room: the deck changed while moving slides to HTML')
      versionNo = 'unchanged' in saved ? savedVersionOfCurrent(this.#snapshotContext()) : saved.versionNo
    }
    // 前に付けた印で止めていた書き込みを、移し替えの間だけ開ける（部屋の更新も、止めている部屋には入らない）。
    this.#convertBlocked = store.kvGet(KV_CONVERT_BLOCKED) !== null
    const result = this.commitRoomUpdate(built.update)
    if (!result.ok) {
      console.error(
        `room: moving slides to HTML was refused (${result.reason}${'detail' in result && result.detail ? ` ${result.detail}` : ''})`,
      )
      return block({ ...sizes, cause: 'refused' })
    }
    unblock()
    const record: SlidesConverted = {
      versionNo,
      fromRev,
      rev: result.rev,
      converted: built.converted,
      deleted: built.deleted,
    }
    store.kvSet(KV_SLIDES_CONVERTED, JSON.stringify({ ...record, at: this.now() }))
    store.kvSet(KV_SLIDES_CONVERTED_NOTICE, JSON.stringify(record))
    this.ctx.waitUntil(this.#sendSlidesConvertedNotice())
  }

  /** 移し替えを監査に残す（TJ-10）。出し損ねたら、次に読み込んだときに出し直す。 */
  async #sendSlidesConvertedNotice(): Promise<void> {
    const pending = this.store.kvGet(KV_SLIDES_CONVERTED_NOTICE)
    if (pending === null) return
    try {
      await reportSlidesConverted(this.adminDb(), this.artifactId, JSON.parse(pending) as SlidesConverted, this.now())
      this.store.kvDelete(KV_SLIDES_CONVERTED_NOTICE)
    } catch {
      console.error('room: recording the move of slides to HTML failed; it will be sent again')
    }
  }

  /** 移し替えられなかった（TJ-10）。読むだけで開く。知らせは、前に印が無かったときだけ（同じデッキで知らせ直さない）。 */
  #blockSlidesConversion(info: ConversionBlocked, blockedBefore: boolean): void {
    console.error(`room: the slides could not be moved to HTML (${info.cause ?? 'unknown'}); the deck opens read-only`)
    this.store.kvSet(KV_SLIDES_CONVERT_BLOCKED, JSON.stringify(info))
    this.#convertBlocked = true
    if (blockedBefore) return
    this.store.kvSet(KV_CONVERT_NOTICE, JSON.stringify(info))
    this.ctx.waitUntil(this.#sendConvertNotice())
  }

  /** 変えられなかった（上限を越える）。読むだけで開き、管理者に知らせる（出せなければ、次に読み込んだときに出し直す）。 */
  #blockConversion(info: ConversionBlocked): void {
    console.error('room: the document is too large to convert to the editor form; it opens read-only')
    this.store.kvSet(KV_CONVERT_BLOCKED, JSON.stringify(info))
    this.store.kvSet(KV_CONVERT_NOTICE, JSON.stringify(info))
    this.#convertBlocked = true
    this.ctx.waitUntil(this.#sendConvertNotice())
  }

  async #sendConvertNotice(): Promise<void> {
    const pending = this.store.kvGet(KV_CONVERT_NOTICE)
    if (pending === null) return
    try {
      await reportConversionBlocked(
        this.adminDb(),
        this.artifactId,
        JSON.parse(pending) as ConversionBlocked,
        this.now(),
      )
      this.store.kvDelete(KV_CONVERT_NOTICE)
    } catch {
      console.error('room: reporting a blocked conversion failed; it will be sent again')
    }
  }

  async #sendStartNotice(): Promise<void> {
    const pending = this.store.kvGet(KV_START_NOTICE)
    if (pending === null) return
    try {
      const start = JSON.parse(pending) as { versionNo: number; freshCopy: boolean }
      await reportStartedFromVersion(this.adminDb(), this.artifactId, start, this.now())
      this.store.kvDelete(KV_START_NOTICE)
    } catch {
      console.error('room: recording the start from a version failed; it will be sent again')
    }
  }

  async onStart(): Promise<void> {
    await super.onStart()
    // 休眠から起きたとき、部屋のカーソル（awareness）の一覧は空に戻っている。画面の provider は、カーソルを
    // 定期には送り直さない。だから、つながっている接続に「今のカーソルを教えて」と聞く。
    const query = queryAwarenessMessage()
    for (const conn of this.getConnections()) {
      try {
        conn.send(query)
      } catch {
        // 切れかけの接続。閉じる合図は、別に届く。
      }
    }
  }

  // 保存は `#commit` が毎回するので、y-partyserver の「少し待ってから保存」（onSave）では何もしない（SPEC 6.2）。
  async onSave(): Promise<void> {}

  // ---- 配る相手 ---------------------------------------------------------------------------------

  /**
   * 生きている接続だけを返す。y-partyserver も、配るときにこれを使う（＝ 配る前の確かめ）。
   * 閉じると決めた接続は外す。期限が切れた接続は、ここで閉じて外す。
   */
  *getConnections<TState = unknown>(tag?: string): Iterable<Connection<TState>> {
    if (this.#applying || this.#resetting) return
    const now = this.now()
    for (const conn of super.getConnections<ConnState>(tag)) {
      const state = conn.state
      if (!state?.role || state.closing) continue
      if (state.artifactId !== this.artifactId) {
        this.#close(conn, CLOSE_CODES.forbidden, 'revoked')
        continue
      }
      if (state?.expiresAt != null && state.expiresAt <= now) {
        this.#closeExpired(conn)
        continue
      }
      yield conn as unknown as Connection<TState>
    }
  }

  /** この接続から受けてよいか。だめなら null。 */
  #live(conn: Connection<ConnState>): Readonly<ConnState> | null {
    const state = conn.state
    if (!state?.role || state.closing || state.artifactId !== this.artifactId) return null
    if (state.expiresAt != null && state.expiresAt <= this.now()) {
      this.#closeExpired(conn)
      return null
    }
    return state
  }

  /**
   * 役割の期限が切れた接続。弱い役割が残っていることがあるので「権限なし」と決めつけず、4401 で閉じて、
   * つなぎ直させる（何も残っていなければ、接続券が出ない）。
   */
  #closeExpired(conn: Connection<ConnState>): void {
    this.#close(conn, CLOSE_CODES.roleChanged, 'expired')
  }

  // ---- 入口 -------------------------------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url)
    const name = request.headers.get(ROOM_HEADER.name)
    const knownName = this.ctx.id.name ?? this.#nameFromHeader
    if (!name || !ARTIFACT_ID_PATTERN.test(name) || (knownName !== null && name !== knownName)) {
      return json(apiError('not_found', 'There is nothing at this address.'), 404)
    }
    this.#nameFromHeader = name
    if (pathname === ROOM_PATH.connect) return this.#connect(request)
    if (request.method === 'POST' && pathname === ROOM_PATH.notice) return this.#notice(request)
    if (request.method === 'POST' && pathname === ROOM_PATH.snapshot) return this.#snapshotRequest(request)
    if (request.method === 'POST' && pathname === ROOM_PATH.repair) return this.#repair(request)
    if (request.method === 'GET' && pathname === ROOM_PATH.read) return this.#read(request)
    if (request.method === 'POST' && pathname === ROOM_PATH.edit) return this.#edit(request)
    if (request.method === 'POST' && pathname === ROOM_PATH.sheetMarks) return this.#sheetMarks(request)
    if (request.method === 'POST' && pathname === ROOM_PATH.sheetReadHints) return this.#sheetReadHintsPut(request)
    if (request.method === 'POST' && pathname === ROOM_PATH.compact) return this.#compactRequest(request)
    return json(apiError('not_found', 'There is nothing at this address.'), 404)
  }

  /** つなぐ。本体（routes/room.ts）が、接続券とセッションの人を確かめた後で呼ぶ。 */
  async #connect(request: Request): Promise<Response> {
    if (this.#resetting) {
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    }
    const userId = request.headers.get(ROOM_HEADER.user)
    const jti = request.headers.get(ROOM_HEADER.jti)
    const ticketExp = Number(request.headers.get(ROOM_HEADER.ticketExp))
    const kind = request.headers.get(ROOM_HEADER.kind)
    const artifactId = this.ctx.id.name ?? request.headers.get(ROOM_HEADER.name)
    if (
      !userId ||
      !jti ||
      !Number.isFinite(ticketExp) ||
      !isArtifactKind(kind) ||
      !artifactId ||
      !ARTIFACT_ID_PATTERN.test(artifactId)
    ) {
      return json(apiError('bad_request', 'The room request is not well formed.'), 400)
    }
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return json(apiError('upgrade_required', 'This address accepts WebSocket connections only.'), 426)
    }
    // つなぐたびに、今の権限を聞く。権限が無ければ、つながせない。**権限は、保存の読み込みより先に聞く**
    // （T1-4b のレビュー。完全に消した文書の部屋を、読み込みで開き直して空の表を作らない）。
    let access: RoomAccess | null = null
    let version = this.#accessVersion
    const ask = async () => {
      // A share can change while the D1 result is on the way. An access notice also
      // covers a connection that has not joined the room yet.
      do {
        version = this.#accessVersion
        this.#accessQueries++
        access = (await this.queryAccess([userId])).get(userId) ?? null
      } while (version !== this.#accessVersion && !this.#resetting)
    }
    const refused = (): Response | null => {
      const a = access as RoomAccess | null
      if (!a || (a.expiresAt !== null && a.expiresAt <= this.now())) {
        return json(apiError('not_found', 'There is nothing at this address.'), 404)
      }
      return null
    }
    const unavailable = () => {
      console.error('room: the access check failed on connect')
      return json(apiError('authz_unavailable', 'We could not check your access.', 'Try again in a moment.'), 503)
    }
    try {
      await ask()
    } catch {
      return unavailable()
    }
    const denied = refused()
    if (denied) return denied
    if (this.#resetting) {
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    }
    // 種類は、最初につないだときに覚える（本体が D1 から読んだ値。変わらない）。読み込み（形を変える）が種類を見るので、
    // 読み込みの前に覚える（T2a-2）。あとは、覚えたものが正（券の値では変えない）。
    if (this.kind === null) this.store.kvSet(KV_KIND, kind)
    // 次に、保存してある中身を読み込む（partyserver の中で失敗すると、例外の中身が画面に送られるため、
    // ここで受けて 503 にする）。
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      console.error('room: loading the stored content failed')
      return json(apiError('room_unavailable', 'The room could not be opened.', 'Try again in a moment.'), 503)
    }
    // 読み込みを待つ間に、権限の知らせが届いた。聞き直す。
    if (version !== this.#accessVersion && !this.#resetting) {
      try {
        await ask()
      } catch {
        return unavailable()
      }
      const deniedNow = refused()
      if (deniedNow) return deniedNow
    }
    const granted = access as RoomAccess | null
    if (!granted) return json(apiError('not_found', 'There is nothing at this address.'), 404)
    if (this.#resetting) {
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    }
    // ここから下は await をはさまない（券の確かめと記録を、ひと続きにする）。
    const store = this.store
    const now = this.now()
    if (store.ticketUsed(jti)) {
      return json(apiError('ticket_reused', 'This connection ticket was already used.', 'Request a new one.'), 401)
    }
    if (ticketExp <= now) {
      // 本体が確かめた後、ここに来るまでに期限が過ぎた券。
      return json(apiError('ticket_expired', 'This connection ticket has expired.', 'Request a new one.'), 401)
    }
    const failures = this.#applyFailures(userId)
    if (failures.blockedUntil > now) {
      return json(apiError('rate_limited', 'Too many rejected updates.', 'Try connecting again later.'), 429)
    }
    if (failures.blockedUntil > 0) store.kvDelete(KV_APPLY_FAILURE + userId)
    store.consumeTicket(jti, ticketExp, now)
    const rules = request.headers.get(ROOM_HEADER.rules)
    const headers = new Headers(request.headers)
    // 外から来た値は、ここで必ず上書きする。
    headers.set(ROOM_INTERNAL_HEADER.role, granted.role)
    headers.set(ROOM_INTERNAL_HEADER.expires, granted.expiresAt === null ? '' : String(granted.expiresAt))
    // 決まりの版は、文書ごと（段1の形は 1、エディターの形は 2。T2a-2）。違う版の画面（前の束を開いたままのタブ）は、
    // 編集を始められず、「読み直してください」と出る（形を変える決まりの 5）。
    headers.set(ROOM_INTERNAL_HEADER.rulesOk, rules === String(this.#roomRulesVersion()) ? '1' : '0')
    // 名前は ASCII でないことがあるので、ヘッダーには符号にして渡す（外から来た値は、空でも上書きする）。
    headers.set(ROOM_INTERNAL_HEADER.name, encodeURIComponent(cursorName(granted.name) ?? ''))
    // 世代（TC-2）: 古い世代の同期は受けない（古い記録を丸ごと持ち込んで、二重になる）。外から来た値は、必ず上書きする。
    const gen = this.#generationVerdict(request)
    headers.set(ROOM_INTERNAL_HEADER.generation, gen.verdict)
    headers.set(ROOM_INTERNAL_HEADER.received, gen.received === null ? '' : String(gen.received))
    return super.fetch(new Request(request, { headers }))
  }

  /**
   * 画面が名乗った世代を、部屋の世代と照らす（TC-2）。
   *   - 名乗らない（前の版の画面）: 部屋の世代が 0 なら通す。0 でなければ `legacy`（読み込み直しを促す）。
   *   - `-1`（手元の文書が空）: どの世代でも通す（持ち込むものが無い）。
   *   - 同じ世代: 通す。違えば `stale`。1つ前の世代なら、前の世代の部屋が、名乗ったクライアント番号の項目をどこまで受け取って
   *     いたかを答える（画面は、それより後の自分の変更だけを当て直す）。
   */
  #generationVerdict(request: Request): { verdict: 'ok' | 'stale' | 'legacy'; received: number | null } {
    const gen = this.generation
    const raw = request.headers.get(ROOM_HEADER.generation)
    if (raw === null || raw === '') return { verdict: gen === 0 ? 'ok' : 'legacy', received: null }
    const claimed = Number(raw)
    if (!Number.isSafeInteger(claimed) || claimed < -1) return { verdict: gen === 0 ? 'ok' : 'legacy', received: null }
    if (claimed === -1 || claimed === gen) return { verdict: 'ok', received: null }
    const client = Number(request.headers.get(ROOM_HEADER.clientId) ?? '')
    const userId = request.headers.get(ROOM_HEADER.user)
    // 答えるのは、名乗った番号がその人の番号のとき（TC-9 の持ち主の表）だけ（ほかの人の番号の時刻を教えない。レビュー 1往復め）。
    const owned =
      request.headers.get(ROOM_HEADER.clientId) &&
      Number.isSafeInteger(client) &&
      client >= 0 &&
      userId !== null &&
      this.store.kvGet(`${KV_CLIENT_OWNER}${client}`) === userId
    const received =
      claimed === gen - 1 && owned ? receivedOf(this.store.kvGet(KV_GENERATION_SV), claimed, client) : null
    return { verdict: 'stale', received }
  }

  /**
   * 読むだけの口（T2a-2。SPEC v04 7.1 の約束）。今の改訂番号と、タブごとの中身（素の JSON の節）を返す。
   * - **権限の無い人には答えない**: 読む人の今の権限を、つなぐときと同じ関数で聞く（保存の読み込みより先に）。
   *   権限が無い・期限切れなら 404（文書の有無を出さない）。聞けなければ 503。
   * - 初めて開く段1の文書は、読み込みで先に形を変えてから答える（人が開いたときと同じ道。形を変える決まりの 1）。
   * - 何も書かない（形を変える以外）。部屋が変えられなかった段1の文書は、同じ変換で読んだ中身を返す（読むだけ）。
   * 道具（doc_read）の答えの形にするのは T2a-4。
   * **注意（T2a-4）**: ここが見るのは「その利用者が、人としてこの文書を読めるか」だけ。API キー・OAuth の券の範囲
   * （`artifacts:read` など）と、エージェントの道具の決まりは見ない。呼ぶ経路が、券の範囲を必ず先に確かめること。
   */
  async #read(request: Request): Promise<Response> {
    if (this.#resetting)
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    const userId = request.headers.get(ROOM_HEADER.user)
    const kind = request.headers.get(ROOM_HEADER.kind)
    if (!userId || !isArtifactKind(kind))
      return json(apiError('bad_request', 'The room request is not well formed.'), 400)
    let access: RoomAccess | null
    try {
      this.#accessQueries++
      access = (await this.queryAccess([userId])).get(userId) ?? null
    } catch {
      console.error('room: the access check failed on read')
      return json(apiError('authz_unavailable', 'We could not check your access.', 'Try again in a moment.'), 503)
    }
    if (!access || (access.expiresAt !== null && access.expiresAt <= this.now())) {
      return json(apiError('not_found', 'There is nothing at this address.'), 404)
    }
    if (this.#resetting)
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    if (this.kind === null) this.store.kvSet(KV_KIND, kind)
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      console.error('room: loading the stored content failed')
      return json(apiError('room_unavailable', 'The room could not be opened.', 'Try again in a moment.'), 503)
    }
    if (this.#resetting)
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    const base = {
      ok: true as const,
      kind: this.kind ?? kind,
      rev: this.store.rev,
      rulesVersion: this.#roomRulesVersion(),
      frozen: this.frozen,
      role: access.role,
    }
    if (request.headers.get(ROOM_HEADER.want) === 'images') {
      // T2b-5: 今の中身が指す添付（画像とファイル）の ID だけ（版の写しと同じ関数）。ボード・シートは、添付を持たないので空。
      const images =
        base.kind === 'doc' || base.kind === 'slides' ? versionImageRefs({ kind: base.kind, doc: this.document }) : []
      return json({ ...base, images })
    }
    if (base.kind === 'board') {
      // ボード（T3a-2）: 生きた要素（重なりの順）と、要素ごとの最後の改訂番号。番号は数（接続の回数で長くならない。R5b）。
      const board = readBoardState(this.document, (id) => this.store.blockVersion(id)?.rev ?? null)
      // 構造の数（R14: 8割で知らせ、10割で書き込みを断る）。エージェントの道具（T3a-4）が、この印で知らせる。
      const capacity = capacityOf(countStructs(this.document), this.tuning().maxStructs)
      return json({ ...base, ...board, capacity })
    }
    if (base.kind === 'slides') {
      // スライド（TL-2）: 生きたスライド（並びの順）、型が見せている欄の中身、隠れていて中身のある欄の名前、スライドごと・
      // 欄ごとの最後の改訂番号。隠れた欄の中身と、消したスライドの中身は返さない（L3・L4）。構造の数の印はボードと同じ。
      const revAt = (key: string) => {
        const v = Number(this.store.kvGet(key))
        return Number.isSafeInteger(v) && v > 0 ? v : null
      }
      const slides = readSlidesState(
        this.document,
        (id) => revAt(`${KV_SLIDES_REV}${id}`),
        () => revAt(KV_SLIDES_DECK_REV),
      )
      const capacity = capacityOf(countStructs(this.document), this.tuning().maxStructs)
      return json({ ...base, ...slides, capacity })
    }
    if (base.kind === 'page') {
      // ページ（TP-2）: 形、ソース（文字のまま。道具はデータの枠に入れて返す）、ソースのバイト数、ページ・ソース・形の最後の
      // 改訂番号。画面で出たエラーは部屋に無い（4.6）。構造の数の印はボードと同じ。
      const page = readPageState(this.document, (key) => {
        const v = Number(this.store.kvGet(key))
        return Number.isSafeInteger(v) && v > 0 ? v : null
      })
      const capacity = capacityOf(countStructs(this.document), this.tuning().maxStructs)
      return json({ ...base, ...page, capacity })
    }
    if (base.kind === 'sheet') {
      // シート（TS-2）: 今の値だけの写し（A1 のブック）、シートの並び、単位ごとの最後の改訂番号、計算できない式の印。構造の数の
      // 印はボードと同じ（8 割で知らせ、10 割で書き込みを断る。v07 6.2 の2）。
      const revs = this.store.blockVersionsWithPrefix(['cell:', 'fmt:', 'rows:', 'cols:', 'sheets', 'book'])
      const sheet = readSheetState(this.document, (unit) => revs.get(unit) ?? null)
      const capacity = capacityOf(countStructs(this.document), this.tuning().maxStructs)
      // 読むだけの読み取りの控え（TS-8）。今の改訂番号のものだけ渡す。
      const hints = this.#sheetReadHints
      const readHints = hints && hints.rev === this.store.rev ? hints.marks : []
      return json({ ...base, ...sheet, capacity, readHints })
    }
    if (base.kind !== 'doc') return json(base)
    const content = readDocContent(this.document)
    return json({ ...base, form: content.form, tabs: content.tabs, skipped: content.skipped })
  }

  getConnectionTags(_connection: Connection, ctx: ConnectionContext): string[] {
    const userId = ctx.request.headers.get(ROOM_HEADER.user)
    return userId ? [userTag(userId)] : []
  }

  async onConnect(conn: Connection<ConnState>, ctx: ConnectionContext): Promise<void> {
    // 受けるまでの間に、立て直しが始まった。今の文書（汚れているかもしれない）は見せずに閉じる。
    if (this.#resetting) {
      conn.setState((prev) => ({ ...prev, role: null, closing: true }))
      try {
        conn.close(CLOSE_RESTART, 'resetting')
      } catch {
        // もう閉じている。
      }
      return
    }
    const header = (name: string) => ctx.request.headers.get(name)
    const role = header(ROOM_INTERNAL_HEADER.role)
    const expires = header(ROOM_INTERNAL_HEADER.expires)
    const state: ConnState = {
      userId: header(ROOM_HEADER.user) ?? undefined,
      userName: decodeName(header(ROOM_INTERNAL_HEADER.name)),
      artifactId: this.artifactId,
      role: isArtifactRole(role) ? role : null,
      expiresAt: expires ? Number(expires) : null,
      checkedAt: this.now(),
      rulesOk: header(ROOM_INTERNAL_HEADER.rulesOk) === '1',
      rulesClaim: header(ROOM_HEADER.rules) ?? '',
      batches: header(ROOM_HEADER.batches) === '1',
      knowsRate: header(ROOM_HEADER.knowsRate) === '1',
    }
    conn.setState((prev) => ({ ...prev, ...state }))
    // 名乗らない（まとめない）編集の接続の記録（TY-2。SPEC 9.1「緩い段を外す時」）。14 日続けて 0 なら、段を 60 にそろえる。
    // 中身・利用者は出さない。
    if (!state.batches && this.#roleCanEdit(state)) console.log('room: an editing connection that does not batch')
    // 世代が古い（TC-2）: 同期を始めずに（部屋の中身も送らず、画面の差分も受けずに）知らせて閉じる。新しい画面は、手元を
    // 新しい世代に取り替えて当て直す。前の版の画面（世代を名乗らない）には、決まりの版が違う hello を送る（読み込み直しを促す）。
    const verdict = header(ROOM_INTERNAL_HEADER.generation)
    if (verdict === 'stale' || verdict === 'legacy') {
      conn.setState((prev) => ({ ...prev, role: null, closing: true }))
      if (verdict === 'legacy' && state.role) {
        const hello = this.#hello(state.role, false)
        if (hello.type === 'hello') this.#tell(conn, { ...hello, canEdit: false, rulesOk: false })
      } else {
        const received = header(ROOM_INTERNAL_HEADER.received)
        const client = header(ROOM_HEADER.clientId)
        this.#tell(
          conn,
          received && client
            ? { type: 'generation', generation: this.generation, client: Number(client), received: Number(received) }
            : { type: 'generation', generation: this.generation },
        )
      }
      this.#tell(conn, { type: 'bye', reason: 'generation', code: CLOSE_CODES.generation })
      try {
        conn.close(CLOSE_CODES.generation, 'generation')
      } catch {
        // もう閉じている。
      }
      return
    }
    // 決まりの版の門（TE-0。SPEC_doc_rich_v01 6.1）: 部屋より古い決まりの画面（前の束を開いたままのタブ）には、文書の
    // 中身を送らない。古い画面は、知らない部品を共有の文書から消すため（packages/editor/test/schema-gate.test.ts）。
    // 書き込みは `rulesOk` で断っているが、画面の手元の文書から部品が消えて見えるのも防ぐ。hello（版と rulesOk: false）
    // だけを送って閉じる。画面は、hello の版が自分より新しいので「読み直してください」になる（前の束も同じ動き）。
    if (this.#olderRules(state.rulesClaim ?? null)) {
      this.#closeOlderRules(conn)
      return
    }
    if (state.role) {
      const hello = this.#hello(state.role, state.rulesOk === true)
      this.#tell(conn, hello)
      // 構造の数の段（T3a-6）。`ok` でなければ、hello の後に1通。
      const level = this.#capacityLevel()
      if (level !== 'ok') this.#tell(conn, { type: 'capacity', level })
    }
    // 部屋の sync step 1 は、ここで（画面の step 1 に答える前に）出る。画面は、部屋の中身を当てる前に、
    // 手元の変更を送ることになる（SPEC 6.2「つなぎ直しの順番」）。
    super.onConnect(conn, ctx)
    await this.#scheduleAlarm()
  }

  /**
   * 画面が名乗った決まりの版が、部屋のエディターの形の版より古いか（TE-0）。文書だけ。名乗りが無い・読めない画面は、
   * 門より前の束として、版 2（`DOC_RULES.editor`）として扱う。部屋の文書が段1の形なら、門は掛けない（新しい画面が
   * 読むだけでつながる道。T2a-2）。
   * スライドも同じ門を掛ける（TG-1。SPEC_slides_ext_v01 5.5）。名乗りが無い・読めない画面は、デッキの版 2
   * （`SLIDES_RULES.deck`）として扱う。
   */
  #olderRules(claim: string | null): boolean {
    if (this.kind === 'slides') {
      const n = claim !== null && /^\d+$/.test(claim) ? Number(claim) : SLIDES_RULES.deck
      return n < this.tuning().slidesRules
    }
    if (this.kind !== 'doc' || this.#docRules() !== DOC_RULES.editor) return false
    const n = claim !== null && /^\d+$/.test(claim) ? Number(claim) : DOC_RULES.editor
    return n < this.tuning().docEditorRules
  }

  /** 部屋より古い決まりの画面に、版を言う hello（rulesOk: false）だけを送って閉じる（TE-0）。中身は送らない。 */
  #closeOlderRules(conn: Connection<ConnState>): void {
    const role = conn.state?.role
    conn.setState((prev) => ({ ...prev, role: null, closing: true }))
    if (role) this.#tell(conn, this.#hello(role, false))
    try {
      conn.close(1000, 'rules')
    } catch {
      // もう閉じている。
    }
  }

  #hello(role: ArtifactRole, rulesOk: boolean): RoomMessage {
    const frozen = this.frozen
    return {
      type: 'hello',
      role,
      canEdit:
        (role === 'editor' || role === 'owner') &&
        rulesOk &&
        !frozen &&
        (this.kind === 'doc' ||
          this.kind === 'board' ||
          this.kind === 'slides' ||
          this.kind === 'sheet' ||
          this.kind === 'page'),
      kind: this.kind ?? 'doc',
      rulesVersion: this.#roomRulesVersion(),
      rulesOk,
      frozen,
      rev: this.store.rev,
      generation: this.generation,
      sendWindowMs: this.#sendWindowMs(),
    }
  }

  /**
   * 画面に言う、まとめる間（TY-1）。シートは 0（1通ずつ）: シートは Enter ごとに1通で、まとめても行は減らない（TY-0 の測りで
   * 100%）。まとめると、続けて打ったセルが相手に出るまで最大 W 遅れ、シートの成功の条件（相手の画面に 100 ms）を越える。
   */
  #sendWindowMs(): number {
    return this.kind === 'sheet' ? 0 : this.tuning().sendWindowMs
  }

  /** 今の構造の数の段（T3a-6）。数えるのは、利用者ごとの構造の並びの長さの合計（利用者の数だけの手間）。 */
  #capacityLevel(): RoomCapacityLevel {
    return capacityLevelOf(countStructs(this.document), this.tuning().maxStructs)
  }

  /**
   * 構造の数の段が、前に知らせた段から変わっていたら、つながっている全員に知らせる（T3a-6。SPEC v06 R14 の (5)。T3a-2 の
   * 報告 5b）。`#commit` の終わり（入れ子でない所）で呼ぶ。中身は段だけ（数も文字も入れない）。
   */
  #noteCapacity(): void {
    const level = this.#capacityLevel()
    const before = this.#capacityTold
    this.#capacityTold = level
    if (level === (before ?? 'ok')) return
    for (const conn of this.getConnections<ConnState>()) {
      if (conn.state?.role && !conn.state.closing) this.#tell(conn, { type: 'capacity', level })
    }
  }

  #tell(conn: Connection<ConnState>, message: RoomMessage): boolean {
    return this.#send(conn, `__YPS:${JSON.stringify(message)}`)
  }

  #send(conn: Connection<ConnState>, message: string | Uint8Array): boolean {
    try {
      conn.send(message)
      return true
    } catch {
      // A failed peer must not stop delivery to the rest of the room.
      conn.setState((prev) => ({ ...prev, role: null, closing: true }))
      try {
        conn.close(1011, 'delivery failed')
      } catch {
        // The socket already closed.
      }
      return false
    }
  }

  #broadcastUpdate(update: Uint8Array): void {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    syncProtocol.writeUpdate(encoder, update)
    const frame = encoding.toUint8Array(encoder)
    const t = this.tuning()
    const cutoff = this.now() - t.recheckMs
    let owe = false
    for (const conn of this.getConnections<ConnState>()) {
      const owed = this.#owed.get(conn.id)
      if (!owed && (conn.state?.checkedAt ?? 0) >= cutoff) {
        this.#send(conn, frame)
        continue
      }
      // TF-7: 確かめが古い接続（受けた時は新しかったが、確かめる・当てるの間に期限を越えた、も含む）には、今は送らない。
      // 前は黙って捨てていた。その画面は、この更新を受け取らないまま、続きの更新を「先の分を待つ」で止めていた。
      // 今は取っておき、権限を聞き直してから、まだ見てよい接続にだけ、同じ順で送る。取っておく分は文書の上限まで。
      // 越えたら 4503 で閉じる（画面は手元を持ったままつなぎ直し、同期で全部を受け取る）。
      const list = owed ?? { frames: [] as Uint8Array[], bytes: 0 }
      list.frames.push(frame)
      list.bytes += frame.byteLength
      this.#owed.set(conn.id, list)
      if (list.bytes > t.maxDocBytes) {
        this.#owed.delete(conn.id)
        this.#close(conn, CLOSE_CODES.authzUnavailable, 'authz-unavailable')
        continue
      }
      owe = true
    }
    if (owe && !this.#owing) {
      this.#owing = true
      this.ctx.waitUntil(this.#deliverOwed())
    }
  }

  /** 取っておいた更新を、権限を聞き直してから送る（TF-7）。聞けなければ、その接続を 4503 で閉じる。 */
  async #deliverOwed(): Promise<void> {
    try {
      let failed = false
      try {
        await this.#queueRecheck()
      } catch {
        failed = true
      }
      for (const conn of this.getConnections<ConnState>()) {
        const owed = this.#owed.get(conn.id)
        if (!owed) continue
        this.#owed.delete(conn.id)
        if (failed) {
          console.error('room: the access check failed; closing a connection that had updates waiting')
          this.#close(conn, CLOSE_CODES.authzUnavailable, 'authz-unavailable')
          continue
        }
        for (const frame of owed.frames) if (!this.#send(conn, frame)) break
      }
    } catch {
      console.error('room: waiting updates could not be delivered')
    } finally {
      // 閉じた接続の分（聞き直しで閉じた・もういない）も、ここで捨てる。
      this.#owed.clear()
      this.#owing = false
    }
  }

  /** 役割として、本文を書けるか。役割が分からない接続は、読むだけとして扱う。 */
  #roleCanEdit(state: Readonly<ConnState> | null | undefined): boolean {
    return state?.role === 'editor' || state?.role === 'owner'
  }

  // y-partyserver の中でも、読むだけの接続の更新は捨てられる（二重の守り）。
  isReadOnly(conn: Connection<ConnState>): boolean {
    const state = conn.state
    return !this.#roleCanEdit(state) || state?.rulesOk !== true || state?.rejected === true || this.frozen
  }

  async onMessage(conn: Connection<ConnState>, message: WSMessage): Promise<void> {
    try {
      // 画面からの文字のメッセージは、段1では使わない（心拍の "ping" は、自動応答が部屋を起こさずに返す）。
      if (typeof message === 'string') return
      if (this.#resetting) return
      const live = this.#live(conn)
      if (!live) return
      // TE-0: 部屋の版が、つないだ後に上がった（接続がデプロイをまたいで残った）。古い画面には、何も返さず閉じる。
      // つないだときの名乗りが残っていない接続（門より前の部屋でつないだ接続）は、版 2 として扱う。
      if (this.#olderRules(live.rulesClaim ?? null)) {
        this.#closeOlderRules(conn)
        return
      }
      const bytes = toBytes(message)
      const t = this.tuning()
      if (bytes.byteLength > t.maxDocBytes + 1024) {
        this.#close(conn, CLOSE_CODES.tooLarge, 'too-large')
        return
      }
      let parsed: ReturnType<typeof parseMessage>
      try {
        parsed = parseMessage(bytes)
      } catch {
        return // 形がおかしいものは捨てる。
      }
      if (parsed.kind === 'other') return
      // つなぎ直しの差分（sync step 2）は、文書の上限まで1通で受ける。文書の上限を「受け取れる1通の上限
      // （32 MiB）」より小さくしておけば、差分は必ず1通に収まる。ふだんの更新とカーソルは、もっと小さい上限。
      const isSyncDiff = parsed.kind === 'write' && parsed.sub === SYNC_STEP2
      if (!isSyncDiff && bytes.byteLength > t.maxMessageBytes) {
        this.#close(conn, CLOSE_CODES.tooLarge, 'too-large')
        return
      }

      // 配る前・答える前の確かめ: 確かめが古い接続があれば、全部の接続の権限を聞き直す。
      try {
        await this.#ensureFresh()
      } catch {
        // 権限を確かめられない（D1 に聞けない）。このメッセージは、当てず、配らず、答えない。
        // 黙って捨てると、送った人の続きの編集が「先の分を待つ」状態になる。だから、送った人に知らせて
        // 接続を閉じる（4503）。画面は、手元の編集を持ったままつなぎ直し、同じ変更をもう1度送る。
        console.error('room: the access check failed; closing the sender')
        if (this.#live(conn)) this.#close(conn, CLOSE_CODES.authzUnavailable, 'authz-unavailable')
        return
      }
      // 待っている間に、立て直しが始まった・この接続が閉じられた、かもしれない。
      if (this.#resetting) return
      const state = this.#live(conn)
      if (!state) return

      switch (parsed.kind) {
        case 'step1':
          this.handleMessage(conn, bytes) // 送った人にだけ、足りない分を返す。
          return
        case 'awareness':
          this.#handleAwareness(conn, state, parsed.payload)
          return
        case 'write':
          this.#handleWrite(conn, state, parsed.sub, parsed.update)
          return
      }
    } catch {
      // 中身（本文かもしれない）は記録に出さない。
      console.error('room: a message could not be handled and was dropped')
    }
  }

  /** 人の接続からの、本文の更新。 */
  #handleWrite(conn: Connection<ConnState>, state: Readonly<ConnState>, sub: number, update: Uint8Array): void {
    // 空の更新は、つないだ直後の決まったやり取り。何もしない。
    if (isEmptyUpdate(update)) return

    const blocked: WriteRejectReason | null = !this.#roleCanEdit(state)
      ? 'read-only'
      : state.rulesOk !== true
        ? 'rules-mismatch'
        : this.frozen
          ? 'frozen'
          : null
    if (blocked !== null || state.rejected) {
      // 書けない接続からの本文の更新は、当てない・配らない・保存しない。
      // ただし、同期の返事（sync step 2）には、何も書いていなくても「削除の履歴」が入る。それは決まった
      // やり取りなので、静かに捨てる。部屋に無い中身（その人が書いた分）が入っているときだけ、知らせる。
      if (sub === SYNC_STEP2) {
        let fresh: boolean
        try {
          fresh = hasNewStructs(this.document, update)
        } catch {
          return
        }
        if (!fresh) return
      }
      // すでに断った接続には、もう知らせない（つなぎ直すまで、黙って捨てる）。
      if (blocked !== null) this.#reject(conn, blocked)
      return
    }

    // 回数の上限（TY-2）。上限に当たっているときだけ、当てても変わらない更新か（つなぎ直しの決まった差分など。保存しないので
    // 数えない）を先に見る。
    const t = this.tuning()
    const user = state.userId ?? ''
    const at = this.now()
    const limit = this.#writeLimit(state, t)
    const wait = this.#writeRate.waitFor(user, limit, t.writeRate.windowMs, at)
    if (wait > 0 && this.#changesSomething(update)) {
      this.#overRate(conn, state, wait)
      return
    }

    const outcome = this.#commit(update, { by: 'person', conn })
    if (outcome.ok) {
      if (outcome.unchanged !== true) {
        this.#writeRate.record(user, at, Math.max(t.writeRate.batched, t.writeRate.single))
      }
      return
    }
    switch (outcome.kind) {
      case 'rejected':
        // 続きの更新は、断った分に頼る。つなぎ直すまで、この接続からの本文の更新は受けない。
        conn.setState((prev) => ({ ...prev, rejected: true }))
        this.#reject(conn, outcome.reason, outcome.detail)
        return
      case 'save-failed':
        // 保存できなかった更新は、当てていない・配っていない。送った人の接続だけを閉じる（4500）。
        this.#close(conn, CLOSE_CODES.saveFailed, 'save-failed')
        return
      case 'holds-full':
        // 保留の上限（T2a-2）。確かめられないだけの更新なので、手元の文書は捨てさせない（完了の条件 (1)）。
        // 4500 で閉じる: 画面は手元の編集を持ったまま、間を空けてつなぎ直し、同じ変更をもう1度送る。
        this.#close(conn, CLOSE_CODES.saveFailed, 'holds-full')
        return
      case 'resetting':
        return // 部屋ごと立て直す。接続は、まとめて切れる。
      case 'invalid': {
        // 形は読めるが当てられない更新。保存していない。**この接続だけ**を閉じ（4401: 画面は手元の文書を
        // 捨てて取り直す）、利用者ごとに数える。3回続いたら10分つながせない。ほかの人は、そのまま続けられる。
        const user = state.userId
        this.#close(conn, CLOSE_CODES.roleChanged, 'invalid-update')
        if (user) this.#recordApplyFailure(user)
        return
      }
    }
  }

  /** この接続の段の上限（TY-2。SPEC 9.1）: 名乗った接続で、部屋の W が 0 より大きければ `batched`、そのほかは `single`。 */
  #writeLimit(state: Readonly<ConnState>, t: RoomTuning): number {
    return state.batches === true && this.#sendWindowMs() > 0 ? t.writeRate.batched : t.writeRate.single
  }

  /** 当てると文書が変わる更新か（読めない更新は、変わる側に数える。断るのは `#commit`）。 */
  #changesSomething(update: Uint8Array): boolean {
    try {
      return !changesNothing(this.document, decodeUpdate(update) as never)
    } catch {
      return true
    }
  }

  /**
   * 回数の上限を越えた人の更新（TY-2）。保存しない・当てない・配らない。`rate` を知る接続には、次に送ってよいまでの時間を
   * 添えて断る（切らない。画面は手元を捨てず、待ってから受け取られていない分をまとめて送り直す）。知らない接続（古い画面）は、
   * 「手元を捨てずに、間を空けてつなぎ直す」コードで閉じる（つなぎ直しで、受け取られていない分を先に送り直す）。
   */
  #overRate(conn: Connection<ConnState>, state: Readonly<ConnState>, waitMs: number): void {
    this.#rejectedWrites++
    if (state.knowsRate === true) {
      this.#tell(conn, { type: 'write-rejected', reason: 'rate', retryAfterMs: Math.min(waitMs, RATE_RETRY_MAX_MS) })
      return
    }
    console.warn('room: a connection that does not know the rate refusal went over the write rate; closing it')
    this.#close(conn, RATE_CLOSE_CODE, 'rate')
  }

  /**
   * 更新を1つ、部屋に入れる。**人の更新も、部屋が作った更新も、ここを通る。**
   * 順番は「確かめる → 保存する → 当てる → 手当て → 配る」。そのあと、版を写すきっかけ（4）。
   * 手当て（差し込み口の2）が作った更新（保留の打ち消しなど）は、この更新と**同じ配りの1通にまとめて**配る
   * （T2a-2 のレビューの指摘: 先に配ると、ほかの人の画面が、決まりに合わない中身を短い間受け取る）。
   * `deferred` を渡されたら（手当ての中の入れ子）、自分では配らず、当たった差分をそこに足す。
   */
  #commit(
    update: Uint8Array,
    source: CommitSource,
    depth = 0,
    deferred: Uint8Array[] | null = null,
    writes?: (tx: RoomTx) => void,
  ): CommitOutcome {
    if (this.#resetting) return { ok: false, kind: 'resetting' }
    const store = this.store
    const t = this.tuning()
    const by: UpdateSource = source.by

    // ---- 1. 確かめる ----
    if (this.frozen) return { ok: false, kind: 'rejected', reason: 'frozen' }
    let decoded: ReturnType<typeof decodeUpdate>
    try {
      decoded = decodeUpdate(update) // 形の検証。読めないものは保存しない。
    } catch {
      return { ok: false, kind: 'rejected', reason: 'malformed' }
    }
    // 当てても文書が変わらない更新（部屋がもう持っている項目と、もう消えている物だけ）。保存も、当てることも、配る
    // こともしない。改訂番号もブロックごとの番号も進めない（T2a-3。休眠から起きたときの、開いたままの画面の送り直し）。
    if (changesNothing(this.document, decoded as never)) return { ok: true, rev: store.rev, unchanged: true }
    // クライアント番号の持ち主（TC-9）。ほかの人の番号で書く・ほかの人のまだ無い番号を消す・指す更新を断る。中身の検査の前。
    const ownerOf = this.#ownerLookup(decoded)
    const ids = checkClientIds(
      decoded,
      this.document,
      source.by === 'person' ? (source.conn.state?.userId ?? '') : null,
      ownerOf,
    )
    if (!ids.ok) return { ok: false, kind: 'rejected', reason: 'content', detail: ids.rule }
    const rules = this.contentRules(this.kind)
    const verdict = rules.check({
      update,
      decoded,
      doc: this.document,
      source: by,
      actor: source.by === 'person' ? source.conn.state?.userId : undefined,
    })
    if (verdict.verdict === 'reject') return { ok: false, kind: 'rejected', reason: 'content', detail: verdict.rule }
    // 保留の数の上限（T2a-2 のレビューの指摘）。確かめられない更新を送り続けて、保留（と、Yjs が待たせている項目）を
    // 積ませない。部屋全体と、人ごとに数える。越えたら、作り物として断る（正しい画面の、切れていた間の編集は、
    // つなぎ直しで先の編集も一緒に届くので、保留はすぐ解ける）。上限に当たったら、先に、解けないまま古くなった保留を
    // 片づける（T2a-3。保留を作った人がつながっていない・長く解けない）。
    const holder = source.by === 'person' ? (source.conn.state?.userId ?? '') : 'room'
    if (verdict.verdict === 'hold') {
      const full = () => {
        const holds = this.#holds()
        return holds.length >= t.maxHoldsPerRoom || holds.filter((h) => h.by === holder).length >= t.maxHoldsPerUser
      }
      if (full() && (!this.#sweepHolds(depth) || full())) {
        if (this.#resetting) return { ok: false, kind: 'resetting' }
        console.error('room: too many unchecked updates are held; the sender reconnects later')
        return { ok: false, kind: 'holds-full' }
      }
    }
    // 文書の上限。まとめれば収まるかもしれないので、1度まとめてから比べ直す。
    if (store.storedBytes + update.byteLength > t.maxDocBytes) {
      try {
        if (store.updateRows > 0) store.compact(this.document)
      } catch {
        // まとめ（保存の書き換え）に失敗した。保存の失敗として扱う（当てない・配らない）。
        console.error('room: compaction before a large write failed')
        return { ok: false, kind: 'save-failed' }
      }
      if (store.storedBytes + update.byteLength > t.maxDocBytes) {
        return { ok: false, kind: 'rejected', reason: 'too-large' }
      }
    }
    // 当てられるかを、写しで試す（保存の前）。失敗した写しは汚れているので捨てる。
    let pending: { before: PendingRefs; after: PendingRefs }
    try {
      pending = this.probeUpdate(update)
    } catch {
      console.error('room: an update could not be applied to the probe copy; it was not saved')
      this.#dropProbe()
      return { ok: false, kind: 'invalid' }
    }
    // 当たらない待ちの中身の上限（TC-10。SPEC v08 2f F7）。人の更新が待ちを増やし、上限を越えるなら断る（保存しない・
    // 当てない・配らない）。待ちの番号の持ち主は、送った人か（この更新で持ち主になる番号も含める）。
    if (source.by === 'person' && hasPending(pending.after)) {
      const sender = source.conn.state?.userId ?? ''
      const claimed = new Set(ids.claims)
      const rule = checkPendingGrowth(
        pending.before,
        pending.after,
        (client) => claimed.has(client) || ownerOf(client) === sender,
        { perUser: t.maxPendingBytesPerUser, perRoom: t.maxPendingBytesPerRoom },
      )
      if (rule !== null) {
        this.#dropProbe()
        return { ok: false, kind: 'rejected', reason: 'content', detail: rule }
      }
    }
    // 構造の数の上限（SPEC v03 6.1）。写しに当てた後の数で見る。越えるなら、写しを捨てて断る（保存しない・
    // 当てない・配らない）。数えるのは、利用者ごとの構造の並びの長さの合計（利用者の数だけの手間）。
    if (this.#probe && countStructs(this.#probe) > t.maxStructs) {
      this.#dropProbe()
      return { ok: false, kind: 'rejected', reason: 'too-many-parts' }
    }
    // 当てた後の形の確かめ（T3a-2。ボードの要素の数）。合わなければ、写しを捨てて断る。
    if (verdict.probeCheck && this.#probe) {
      const rule = verdict.probeCheck(this.#probe)
      if (rule !== null) {
        this.#dropProbe()
        return { ok: false, kind: 'rejected', reason: 'content', detail: rule }
      }
    }

    // エージェントの書き込みの土台（T2a-3）。当てる前に作る（追跡が、この更新から見るため）。
    const session = this.#docSession()
    if (session && source.by === 'person') session.beforePerson()

    // ---- 2. 保存する・3. 当てる（1つの取引） ----
    // Yjs の通知から、実際に当たった差分を拾う。先に届いて保留になっていた差分もここに入る。
    // y-partyserver には、この取引の間だけ配る相手を返さない。
    let saved: { rev: number; seq: number; advanced: boolean }
    let applyStarted = false
    const applied: Uint8Array[] = []
    const collect = (bytes: Uint8Array) => applied.push(bytes)
    this.document.on('update', collect)
    // ボードの要素ごとの最後の改訂番号（T3a-2。SPEC v06 2.1「改訂番号は、部屋が数える通し番号と、要素ごとの最後の番号」）。
    // 当てたときに勝つ値が実際に変わったキーを拾い（`@app/ykv` の知らせ。T3a-2b）、追記と同じ取引で書く。負けた同時の
    // 書き込みと、重なりの古い方を消す片づけ（勝つ値が変わらない）は拾わない。
    const boardKeys = this.kind === 'board' ? new Map<string, boolean>() : null
    const boardElements = boardKeys ? boardKv(this.document) : null
    const watchBoard = (changes: Map<string, unknown>) => {
      for (const [key, value] of changes) {
        boardKeys?.set(key, value === undefined || (value as { isDeleted?: unknown } | null)?.isDeleted === true)
      }
    }
    boardElements?.observe(watchBoard)
    // スライドごと・欄ごとの最後の改訂番号（TL-2。SPEC v07 3章「スライド＝スライドごと・欄ごと」）。当てたときに、勝つ値が
    // 変わったスライドのキーと、中身が変わった欄を拾い、追記と同じ取引で書く。
    const slidesWatch = this.kind === 'slides' ? new SlidesRevWatch(this.document) : null
    // ページの改訂番号（TP-2。ページの単位はソース全体）。ソースか形が変わったら、追記と同じ取引で書く。
    const pageWatch = this.kind === 'page' ? new PageRevWatch(this.document) : null
    // シートの単位ごとの最後の改訂番号（TS-2。v07 3章「シート＝セルごとと、行・列の並び」）。勝つ値が変わったセル（値と数の形を
    // 別に）、行・列の並び、シートの並びを拾い、ボードと同じ番号の表（block_ver）に書く。
    const sheetWatch = this.kind === 'sheet' ? new SheetRevWatch(this.document) : null
    try {
      this.#applying = true
      saved = this.persist(update, (tx) => {
        if (verdict.verdict === 'hold') {
          tx.kvSet(
            `${KV_HOLD}${tx.seq}`,
            JSON.stringify({ rule: verdict.rule, rev: tx.rev, by: holder, at: this.now() }),
          )
        }
        verdict.writes?.(tx)
        // 持ち主は、まとめて書く（たくさんの番号を持つ1通でも、番号ごとに SQL を呼ばない。workerd の 6 万の鎖の試し）。
        if (ids.claims.length > 0)
          store.kvSetMany(ids.claims.map((c) => [`${KV_CLIENT_OWNER}${c}`, ids.owner] as const))
        if (source.by === 'person' && source.conn.state?.userId) {
          tx.kvDelete(KV_APPLY_FAILURE + source.conn.state.userId)
        }
        applyStarted = true
        this.applyToDocument(update, source.by === 'person' ? source.conn : ROOM_ORIGIN)
        // 当てても文書が変わらなかった（先の編集を待つだけの更新）。保存はするが、番号は進めない（T2a-3）。
        if (applied.length === 0) tx.keepRev()
        // ボードの要素ごとの番号（T3a-2）。
        if (boardKeys) for (const [key, deleted] of boardKeys) tx.setBlockVersion(key, { deleted })
        // スライドごと・欄ごとの番号（TL-2）。番号の表 block_ver は、文書の追跡（ブロックの ID）が読み込みで照らし直すので、
        // 部屋の保存の kv に置く。
        if (slidesWatch && applied.length > 0) {
          for (const id of slidesWatch.changed) tx.kvSet(`${KV_SLIDES_REV}${id}`, String(tx.rev))
          if (slidesWatch.deck) tx.kvSet(KV_SLIDES_DECK_REV, String(tx.rev))
        }
        if (pageWatch && applied.length > 0 && pageWatch.changed) {
          tx.kvSet(KV_PAGE_REV, String(tx.rev))
          if (pageWatch.source) tx.kvSet(KV_PAGE_SOURCE_REV, String(tx.rev))
          if (pageWatch.format) tx.kvSet(KV_PAGE_FORMAT_REV, String(tx.rev))
        }
        if (sheetWatch && applied.length > 0) {
          for (const [unit, deleted] of sheetWatch.changed) tx.setBlockVersion(unit, { deleted })
        }
        // ブロックごとの番号（照合に使う）。追記と同じ取引で書く。
        if (session) {
          for (const row of session.stamp(tx.rev)) {
            tx.setBlockVersion(row.id, { hash: row.hash, deleted: row.deleted, rev: row.ver })
          }
        }
        writes?.(tx)
      })
    } catch {
      // 写しには当たったが、本物には当たっていない。写しを捨てる（次の書き込みで作り直す）。
      this.#dropProbe()
      // 追跡と文字を救う表は、メモリーの中が取引とずれたかもしれない。作り直す（保存から読む）。
      this.#dropSession()
      if (!applyStarted) {
        console.error('room: saving an update failed; it was not applied')
        return { ok: false, kind: 'save-failed' }
      }
      // The transaction rolled back. Reload before serving another read or write, since Yjs may
      // have applied part of the update in memory before throwing.
      console.error('room: applying an update failed; the transaction was rolled back')
      try {
        if (source.by === 'person') {
          const user = source.conn.state?.userId
          this.#close(source.conn, CLOSE_CODES.roleChanged, 'invalid-update')
          if (user) this.#recordApplyFailure(user)
        }
      } finally {
        this.#resetFromStorage()
      }
      return { ok: false, kind: 'resetting' }
    } finally {
      this.#applying = false
      this.document.off('update', collect)
      boardElements?.unobserve(watchBoard)
      slidesWatch?.stop()
      pageWatch?.stop()
      sheetWatch?.stop()
    }

    // ---- 4. 当てた後の手当て（差し込み口の2）。部屋が作る更新は、同じ道を通る（差し込み口の3） ----
    // 手当てが作った更新の差分は、ここに集め、下の「配る」で、この更新の差分と1通にまとめる。
    const extras: Uint8Array[] = []
    // 片づけだけの手当て（`AfterApplyResult.tidy`）が足した差分の数。中身の変更として数えない（R16 の 3）。
    let tidyExtras = 0
    if (rules.afterApply) {
      try {
        const result = rules.afterApply({
          update,
          doc: this.document,
          source: by,
          rev: saved.rev,
          seq: saved.seq,
          held: this.#holds(),
        })
        let repaired = true
        for (const extra of result?.updates ?? []) {
          if (depth >= MAX_HOOK_DEPTH) {
            console.error('room: the after-apply hook nested too deep; the rest was dropped')
            repaired = false
            break
          }
          const nested = this.#commit(extra, { by: 'room' }, depth + 1, extras)
          if (!nested.ok) {
            if (nested.kind === 'resetting') return nested
            // 打ち消しが入らなかった（大きさの上限など。まれ）。保留の印は残すので、次の書き込みでやり直す。その間、
            // 当たった中身は配られる（記録に残す。中身は出さない）。
            console.error(`room: an after-apply update was not applied (${nested.kind}); it will be tried again`)
            repaired = false
            break
          }
        }
        if (repaired) {
          for (const seq of result?.resolved ?? []) store.kvDelete(`${KV_HOLD}${seq}`)
        }
        if (result?.tidy) tidyExtras = extras.length
      } catch {
        // 手当ての失敗で、受け入れた更新を取り消さない（保存は済んでいる。配るのは下で）。
        console.error('room: the after-apply hook failed')
      }
    }
    // 人の更新の後の、文書の手当て（T2a-3）: 入れ直しの行き違いで消えるはずだった文字を救う、ID を付け直す。
    if (session && source.by === 'person' && depth < MAX_HOOK_DEPTH) {
      const stop = this.#docAftercare(session, update, depth, extras)
      if (stop) return stop
    }

    // ---- 5. 配る（取引の成功後。手当ての差分があれば、1通にまとめる） ----
    if (deferred) {
      deferred.push(...applied, ...extras)
    } else if (extras.length > 0) {
      this.#broadcastUpdate(mergeUpdates([...applied, ...extras]))
    } else {
      for (const bytes of applied) this.#broadcastUpdate(bytes)
    }

    // ---- 6. 版を写すきっかけ（差し込み口の4）と、まとめ ----
    if (depth === 0) {
      if (session) this.#settleDocSession(session)
      // 文書が変わったときだけ（変わらない更新で、同じ中身の自動の版を作らない。T2a-3）。ボードの重なりの片づけだけの差分は
      // 数えない（見える中身が変わらない。R16 の 3）。
      if (saved.advanced || extras.length > tidyExtras) this.#noteContentChanged(source.by === 'person')
      // 最後に直した人（T2a-11）: 人の更新で、文書が実際に変わったときだけ（サーバーの手当ては数えない）。
      const editorId = source.by === 'person' ? source.conn.state?.userId : undefined
      if (saved.advanced && editorId) {
        this.#noteLastEdit({ actorVia: 'session', actorUserId: editorId, actorCredentialId: null, requestedBy: null })
      }
      if (this.#eventsMaybe) this.ctx.waitUntil(this.#sendDocEvents())
      // 構造の数の段が上がった（下がった）ら、画面に知らせる（T3a-6）。
      this.#noteCapacity()
      // 「軽くする」（TC-2）: 人の書き込みの時刻を覚え、構造が 8 割を越えていたら、人が打っていない時に軽くする予定を置く。
      if (source.by === 'person' && saved.advanced) this.#lastPersonWrite = this.now()
      this.#considerCompact()
    }
    try {
      if (store.shouldCompact()) store.compact(this.document)
    } catch {
      // まとめに失敗しても、追記は済んでいる。次の機会にまとめ直す。
      console.error('room: compaction failed')
    }
    return { ok: true, rev: store.rev }
  }

  /**
   * 差し込み口の3: **部屋が作った更新を入れる入口**（エージェントの書き込み、手当て、復元）。
   * 人の更新と同じ「確かめる → 保存する → 当てる → 配る」を通る。文書（`this.document`）を直接書き換えない。
   */
  protected commitRoomUpdate(update: Uint8Array): RoomUpdateResult {
    if (this.#recheck) return { ok: false, reason: 'save-failed' }
    const outcome = this.#commit(update, { by: 'room' })
    if (outcome.ok) return { ok: true, rev: outcome.rev }
    if (outcome.kind === 'rejected') {
      return outcome.detail === undefined
        ? { ok: false, reason: outcome.reason }
        : { ok: false, reason: outcome.reason, detail: outcome.detail }
    }
    if (outcome.kind === 'invalid') return { ok: false, reason: 'malformed', detail: 'not-applicable' }
    if (outcome.kind === 'holds-full') return { ok: false, reason: 'save-failed' }
    return { ok: false, reason: outcome.kind }
  }

  // ---- エージェントの書き込み（T2a-3） -------------------------------------------------------------

  /**
   * エディターの形の文書の、エージェントの書き込みの土台。読み込んだ後、最初に要るときに作る（保存してある
   * ブロックごとの番号を読み、文書と合わせる）。段1の形の文書・ボードには作らない。
   */
  #docSession(): DocSession | null {
    if (this.#session) return this.#session
    // スライド（TL-2）: 欄は文書のタブなので、同じ土台（文字を救う、ID の付け直し、ブロックごとの番号）を使う（3b 章 V6）。
    if (!this.#loaded) return null
    if (this.kind !== 'slides' && (this.kind !== 'doc' || this.#docRules() !== DOC_RULES.editor)) return null
    const t = this.tuning()
    try {
      this.#rescueStore ??= new RescueStore(this.ctx.storage.sql as unknown as SyncSql)
      const session = new DocSession(this.document, this.document.awareness, {
        now: () => this.now(),
        busyWindowMs: t.busyWindowMs,
        rescueTtlMs: t.rescueTtlMs,
        rescueStore: this.#rescueStore,
        isRoomOrigin: (origin) => origin === ROOM_ORIGIN || origin === LOAD_ORIGIN,
      })
      session.load(this.store.blockVersions(), this.store.rev)
      this.#session = session
      return session
    } catch {
      console.error('room: the document tracker could not be built')
      return null
    }
  }

  #dropSession(): void {
    this.#session?.destroy()
    this.#session = null
  }

  /**
   * 人の更新の後の手当て。文字を救う更新は、**表の変化と同じ取引で**保存する（入れた文字と「救った」印がずれない）。
   * 入れられなかったら、救ったはずの文字を「消えた」として出来事に残し、表を保存から読み直す。部屋の立て直しが
   * 始まったら、その結果を返す（呼ぶ側は、そこでやめる）。
   */
  #docAftercare(session: DocSession, update: Uint8Array, depth: number, extras: Uint8Array[]): CommitOutcome | null {
    let cares: ReturnType<DocSession['afterPerson']>
    try {
      cares = session.afterPerson(update)
    } catch {
      console.error('room: rescuing text after an update failed')
      // 救えたはずの文字が黙って救われないままにならないよう、出来事に残す（中身なし。T2a-3 のレビュー2回目の軽い指摘）。
      this.#queueDocEvents([{ type: 'text.lost', block: null, reason: 'rescue-error' }])
      this.#dropSession()
      return null
    }
    for (const care of cares) {
      const nested = this.#commit(care.update, { by: 'room' }, depth + 1, extras, () => session.flushRescue())
      if (!nested.ok) {
        console.error(`room: the rescued text could not be saved (${nested.kind})`)
        session.rescueFailed()
        this.#settleDocSession(session)
        this.#dropSession()
        return nested.kind === 'resetting' ? nested : null
      }
    }
    if (!session.tracker.needsRepair) return null
    const fix = session.repairUpdate()
    if (!fix) return null
    const nested = this.#commit(fix, { by: 'room' }, depth + 1, extras)
    if (nested.ok && !nested.unchanged) session.noteRepaired()
    if (!nested.ok && nested.kind === 'resetting') return nested
    return null
  }

  /** 文字を救う表の残りの変化と、出来事を、送り口に書く（1つの取引）。 */
  #settleDocSession(session: DocSession): void {
    const events = session.takeEvents()
    if (!session.rescueDirty && events.length === 0) return
    const store = this.store
    try {
      store.write(() => {
        session.flushRescue()
        this.#writeDocEvents(events.map((e) => ({ ...e })))
      })
    } catch {
      // 表と出来事を書けなかった。表は保存から読み直す（出来事は失う。記録に残す）。
      console.error('room: saving the rescue table or document events failed')
      this.#dropSession()
    }
  }

  /** 出来事を送り口に書く（呼ぶ側の取引の中）。 */
  #writeDocEvents(events: readonly Record<string, unknown>[]): void {
    if (events.length === 0) return
    const store = this.store
    let seq = Number(store.kvGet(KV_DOC_EVENT_SEQ) ?? '0') || 0
    for (const e of events) {
      seq++
      const record = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined && v !== ''))
      store.kvSet(`${KV_DOC_EVENT}${String(seq).padStart(12, '0')}`, JSON.stringify({ ...record, rev: store.rev }))
    }
    store.kvSet(KV_DOC_EVENT_SEQ, String(seq))
    this.#eventsMaybe = true
  }

  /** 出来事を、1つの取引で送り口に書く。書けなければ記録だけ残す。 */
  #queueDocEvents(events: readonly Record<string, unknown>[]): void {
    try {
      this.store.write(() => this.#writeDocEvents(events))
    } catch {
      console.error('room: saving document events failed')
    }
  }

  /** 送り口の出来事を、D1 の出来事の表へ送る。送れたら消す。送れなければ、次の書き込みかアラームで、もう一度。 */
  async #sendDocEvents(): Promise<void> {
    if (this.#eventsSending || this.#resetting) return
    this.#eventsSending = true
    try {
      for (;;) {
        const rows = this.store.kvList(KV_DOC_EVENT).slice(0, 50)
        if (rows.length === 0) {
          this.#eventsMaybe = false
          return
        }
        for (const { key, value } of rows) {
          let parsed: {
            type?: unknown
            block?: unknown
            text?: unknown
            rev?: unknown
            reason?: unknown
            by?: unknown
            units?: unknown
            summary?: unknown
            elements?: unknown
            slides?: unknown
            sheets?: unknown
            more?: unknown
            format?: unknown
            actor?: unknown
          }
          try {
            parsed = JSON.parse(value)
          } catch {
            this.store.kvDelete(key)
            continue
          }
          await appendEvent(this.adminDb(), {
            artifactId: this.artifactId,
            type: String(parsed.type),
            payload: {
              block: typeof parsed.block === 'string' ? parsed.block : null,
              ...(typeof parsed.text === 'string' ? { text: parsed.text } : {}),
              ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
              ...(typeof parsed.by === 'string' ? { by: parsed.by } : {}),
              ...(typeof parsed.units === 'number' ? { units: parsed.units } : {}),
              ...(parsed.type === SLIDES_CHANGED
                ? slidesEventPayload(parsed)
                : parsed.type === SHEET_CHANGED
                  ? sheetEventPayload(parsed)
                  : parsed.type === PAGE_CHANGED
                    ? pageEventPayload(parsed)
                    : boardEventPayload(parsed)),
              rev: typeof parsed.rev === 'number' ? parsed.rev : null,
            },
            // ボードとスライドとシートとページの書き込み（T3a-3・TL-6a・TS-3・TP-3）は、頼んだエージェントが主体。ほかの部屋の出来事は、サーバー自身。
            actor: (parsed.actor !== undefined ? asEditor(parsed.actor) : null) ?? SYSTEM_ACTOR,
          })
          if (this.#resetting) return
          this.store.kvDelete(key)
        }
      }
    } catch {
      console.error('room: sending document events failed; they will be sent again')
    } finally {
      this.#eventsSending = false
    }
  }

  /**
   * 解けないまま古くなった保留を片づける（T2a-3。T2a-2 からの持ち越し）。片づけた数が1つ以上なら true。
   * 片づけるのは、保留を作った人がつながっていなくて `holdStaleMs` を過ぎたもの、つながっていても `holdMaxAgeMs` を
   * 過ぎたもの。**待たされている項目を消す印**（その番号の範囲の削除）を、部屋の更新として入れてから、保留の印を消す。
   * 項目は、後で先の編集が届いて当たっても、その場で消える（確かめずに見える形で当たることは無い）。
   */
  #sweepHolds(depth: number): boolean {
    if (depth >= MAX_HOOK_DEPTH) return false
    const t = this.tuning()
    const now = this.now()
    const live = new Set<string>()
    for (const c of this.getConnections<ConnState>()) if (c.state?.userId) live.add(c.state.userId)
    let swept = 0
    for (const { key, value } of this.store.kvList(KV_HOLD)) {
      let hold: { rule?: unknown; by?: unknown; at?: unknown }
      try {
        hold = JSON.parse(value)
      } catch {
        continue
      }
      const by = typeof hold.by === 'string' ? hold.by : ''
      if (by === 'room') continue
      const at = typeof hold.at === 'number' ? hold.at : 0
      const age = now - at
      if (!(age >= t.holdMaxAgeMs || (!live.has(by) && age >= t.holdStaleMs))) continue
      const ranges = typeof hold.rule === 'string' ? (decodeHold(hold.rule) ?? decodeBoardHold(hold.rule)) : null
      if (ranges && ranges.size > 0) {
        const undo = deleteRangesUpdate(ranges)
        const nested = this.#commit(undo, { by: 'room' }, depth + 1, null)
        if (!nested.ok) {
          console.error(`room: clearing a stale hold failed (${nested.kind})`)
          if (nested.kind === 'resetting') return false
          continue
        }
      }
      this.store.kvDelete(key)
      swept++
      // 正しい人の切れていた間の編集だったかもしれないので、黙って消さない: だれの、いくつの項目かを出来事に残す
      // （中身は出さない。T2a-3 のレビュー1回目の軽い指摘）。
      const units = [...(ranges?.values() ?? [])].reduce((n, r) => n + Math.max(1, r.to - r.from + 1), 0)
      if (this.kind === 'doc' || this.kind === 'slides')
        this.#queueDocEvents([{ type: 'text.lost', block: null, reason: 'hold-cleared', by, units }])
      else console.error(`room: a stale held board update was cleared (${units} item(s))`)
    }
    if (swept > 0) console.error(`room: cleared ${swept} stale held update(s)`)
    return swept > 0
  }

  /**
   * エージェントの書き込み（`POST /internal/edit`。T2a-4 の doc_edit と HTTP の経路が呼ぶ。SPEC v04 6.1、8.2）。
   * 本体は、だれの依頼かを確かめ、券の範囲（`artifacts:write`）を確かめてから呼ぶ。部屋は、その人の今の権限を、
   * つなぐときと同じ関数で聞き直す（編集・持ち主だけが書ける）。
   * 中身: `{ base_version, tab?, ops, stream?, agent?: { name } }`。答え: 200 `{ ok, version, tab, results, streamed }`、
   * 409（ぶつかった・人が触っている）・413・422 は `{ ok: false, error, message, fix, version, problems }`。
   * **全部成功か全部失敗**: 写しの上で全部を当ててから、1つの更新として「確かめる → 保存する → 当てる → 配る」。
   * 流すとき（stream）は、保存と当てるのは1度で、配るのだけを少しずつにする（`#streamOut`）。
   */
  async #edit(request: Request): Promise<Response> {
    const unavailable = (code: string, message: string) => json(apiError(code, message, 'Try again in a moment.'), 503)
    if (this.#resetting) return unavailable('room_resetting', 'The room is restarting.')
    const userId = request.headers.get(ROOM_HEADER.user)
    const kind = request.headers.get(ROOM_HEADER.kind)
    if (!userId || !isArtifactKind(kind))
      return json(apiError('bad_request', 'The room request is not well formed.'), 400)
    let body: DocEditRequest & {
      agent?: { name?: unknown }
      idem?: { mark?: unknown; hash?: unknown }
      actor?: unknown
      preview?: unknown
      expect_meta_rev?: unknown
      expect_blocks?: unknown
      expect_elements?: unknown
      expect_slides?: unknown
      expect_sheet?: unknown
      expect_page_rev?: unknown
      expect_anchors?: unknown
    }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return json(apiError('bad_request', 'The edit request is not JSON.'), 400)
    }
    // 承認の仕組み（T2a-13）が使う3つ（どれも任意。形が違えば断る）:
    //   preview          書かずに、当てた後の前と後（触るブロック）と、触るブロックの番号を返す（承認の画面に出す）。
    //   expect_meta_rev  本体が判定した時の `meta_rev`。書く直前に D1 から聞き直し、違えば 409 `sharing_changed`
    //                    （判定の後に共有が変わった。本体は判定からやり直す）。
    //   expect_blocks    承認に結びつけた、触るブロックごとの番号。1つでも違えば 409 `approval_stale`。
    const preview = body.preview === true
    if (body.preview !== undefined && typeof body.preview !== 'boolean') {
      return json(apiError('bad_request', 'The edit request is not well formed.'), 400)
    }
    const expectMetaRev = body.expect_meta_rev
    if (expectMetaRev !== undefined && !(Number.isSafeInteger(expectMetaRev) && (expectMetaRev as number) >= 0)) {
      return json(apiError('bad_request', 'The edit request is not well formed.'), 400)
    }
    // 承認に結びつけた番号の表（文書はブロックごと `expect_blocks`、ボードは要素ごと `expect_elements`。T3a-3）。
    const expectTable = (raw: unknown): [string, number][] | null | 'bad' => {
      if (raw === undefined) return null
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'bad'
      const rows = Object.entries(raw as Record<string, unknown>).map(
        ([id, ver]) => [id, ver as number] as [string, number],
      )
      if (rows.length > 1000 || rows.some(([, ver]) => !Number.isSafeInteger(ver) || ver < 0)) return 'bad'
      return rows
    }
    const expectBlocks = expectTable(body.expect_blocks)
    const expectElements = expectTable(body.expect_elements)
    // スライド（TL-3）: スライドごと・欄ごとの番号（キーはスライドの ID か欄のタブの ID）。
    const expectSlides = expectTable(body.expect_slides)
    // シート（TS-3）: 単位ごとの番号（キーは単位の名前 `cell:…`・`fmt:…`・`rows:…`・`cols:…`・`sheets`）。
    const expectSheet = expectTable(body.expect_sheet)
    if (expectBlocks === 'bad' || expectElements === 'bad' || expectSlides === 'bad' || expectSheet === 'bad') {
      return json(apiError('bad_request', 'The edit request is not well formed.'), 400)
    }
    // ページ（TP-3）: 承認に結びつけたページの番号（rewrite・set_format があるときだけ）。
    const expectPageRev = body.expect_page_rev
    if (expectPageRev !== undefined && !(Number.isSafeInteger(expectPageRev) && (expectPageRev as number) >= 0)) {
      return json(apiError('bad_request', 'The edit request is not well formed.'), 400)
    }
    // ページ（TP-3 のレビュー1）: 承認に結びつけた、replace の1か所の前後の字。
    const expectAnchors = body.expect_anchors === undefined ? null : readPageAnchors(body.expect_anchors)
    if (body.expect_anchors !== undefined && expectAnchors === null) {
      return json(apiError('bad_request', 'The edit request is not well formed.'), 400)
    }
    // 冪等の印（T2a-4。任意）。形が違えば断る（黙って印なしで書かない）。
    let idem: { mark: string; hash: string } | null = null
    if (body.idem !== undefined) {
      const { mark, hash } = body.idem ?? {}
      if (typeof mark !== 'string' || !HEX64.test(mark) || typeof hash !== 'string' || !HEX64.test(hash)) {
        return json(apiError('bad_request', 'The edit request is not well formed.'), 400)
      }
      idem = { mark, hash }
    }
    // 直した主体（T2a-11。本体が「誰か」の列を添える）。頼んだ人（ヘッダー）と違う・形が違えば断る。無ければ記録しない。
    let editor: EditorActor | null = null
    if (body.actor !== undefined) {
      editor = asEditor(body.actor)
      // エージェントの頼んだ人も、頼んだ人（ヘッダー）と同じであること（「エージェントに送る」の T2a-9 までは、
      // 本体の actorOf がいつも同じ人を入れる。コードレビュー1回目の気づいた点 3）。
      if (!editor || editor.actorUserId !== userId || (editor.requestedBy !== null && editor.requestedBy !== userId)) {
        return json(apiError('bad_request', 'The edit request is not well formed.'), 400)
      }
    }
    // 頼んだ人の権限を聞く。聞いている間に権限の知らせ（共有の取り消し・役割の変更）が届いたら、聞き直す（#connect の
    // ask と同じ形）。下の await（読み込み、接続の聞き直し）の後でも、知らせが届いていたら聞き直してから書く
    // （SPEC v05 6章「実行のときに権限を確かめ直す」。T2a-3 のレビュー1回目の指摘）。
    let access: RoomAccess | null = null
    let version = this.#accessVersion
    const ask = async (): Promise<Response | null> => {
      try {
        do {
          version = this.#accessVersion
          this.#accessQueries++
          access = (await this.queryAccess([userId])).get(userId) ?? null
        } while (version !== this.#accessVersion && !this.#resetting)
      } catch {
        console.error('room: the access check failed on edit')
        return json(apiError('authz_unavailable', 'We could not check your access.', 'Try again in a moment.'), 503)
      }
      const a = access as RoomAccess | null
      if (!a || (a.expiresAt !== null && a.expiresAt <= this.now())) {
        return json(apiError('not_found', 'There is nothing at this address.'), 404)
      }
      if (a.role !== 'editor' && a.role !== 'owner') {
        return json(
          apiError('forbidden', 'You can read this document but not edit it.', 'Ask the owner for edit access.'),
          403,
        )
      }
      if (expectMetaRev !== undefined && a.metaRev !== expectMetaRev) {
        return json(
          {
            ok: false,
            ...apiError(
              'sharing_changed',
              'The sharing of this document changed while the request was being checked. Nothing was written.',
              'Send the request again.',
            ),
          },
          409,
        )
      }
      return null
    }
    const denied = await ask()
    if (denied) return denied
    if (this.#resetting) return unavailable('room_resetting', 'The room is restarting.')
    if (this.kind === null) this.store.kvSet(KV_KIND, kind)
    // 文書とボード（T3a-3）とスライド（TL-3）とシート（TS-3）とページ（TP-3）だけが書ける。頼んだ種類（本体が D1 から読んだもの）と部屋の種類が
    // 違えば、書かない。
    if (
      this.kind === 'board' || this.kind === 'slides' || this.kind === 'sheet' || this.kind === 'page'
        ? kind !== this.kind
        : this.kind !== 'doc'
    ) {
      return json(apiError('not_a_document', 'Only documents can be edited this way.'), 409)
    }
    if (this.kind === 'doc' && kind === 'board') {
      return json(apiError('not_a_board', 'Only boards can be edited this way.'), 409)
    }
    if (this.kind === 'doc' && kind === 'slides') {
      return json(apiError('not_slides', 'Only slide decks can be edited this way.'), 409)
    }
    if (this.kind === 'doc' && kind === 'page') {
      return json(apiError('not_a_page', 'Only pages can be edited this way.'), 409)
    }
    if (this.kind === 'doc' && kind === 'sheet') {
      return json(apiError('not_a_sheet', 'Only sheets can be edited this way.'), 409)
    }
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      console.error('room: loading the stored content failed')
      return unavailable('room_unavailable', 'The room could not be opened.')
    }
    if (this.#resetting) return unavailable('room_resetting', 'The room is restarting.')
    if (this.frozen) return unavailable('room_frozen', 'Editing this document is paused.')
    if (this.kind === 'doc' && this.#docRules() !== DOC_RULES.editor) {
      return json(
        apiError(
          'not_editor_form',
          'This document is still in the stage 1 plain text form, so agents cannot edit it yet.',
          'Wait until the editor is switched on for this deployment.',
        ),
        409,
      )
    }
    // 配る前の確かめ（人の更新と同じ）: 確かめが古い接続があれば、先に全員の権限を聞き直す。古いままだと、配る相手から
    // 外れて、その画面だけが、この書き込みを受け取れない。
    try {
      await this.#ensureFresh()
    } catch {
      console.error('room: the access check failed before an agent edit')
      return json(apiError('authz_unavailable', 'We could not check access.', 'Try again in a moment.'), 503)
    }
    // タブを消す前に、まだ版になっていない変更を版にする（T2b-9。消したタブを、文書の版から戻せるように）。写せなければ
    // 消さない。権限の聞き直しより前に置く（ここから保存までは await をはさまない、を保つ）。写した後に人が打った分は、消すタブでは戻らない（同時に打っていた人の文字。分かっている動き）。
    if (!preview && Array.isArray(body.ops) && body.ops.some((op) => op?.op === 'delete_tab')) {
      const mark = await sha256Hex(`tab-delete:${this.artifactId}:${this.store.rev}`)
      const saved = await takeSnapshot(this.#snapshotContext(), {
        trigger: 'manual',
        actor: SYSTEM_ACTOR,
        onlyIfChanged: true,
        mark,
      })
      if (!saved.ok) return unavailable('version_unsaved', 'A version could not be saved before deleting the tab.')
      // 写す間（R2 と D1 の書き込み）に共有を外されたかもしれない。知らせが届いていなくても、D1 から聞き直す
      // （コードレビュー T2b-9 の1往復め、指摘1）。この後の聞き直し（知らせの番号・meta_rev）も、そのまま通る。
      const again = await ask()
      if (again) return again
    }
    // 読み込みと聞き直しを待つ間に、権限の知らせが届いた。頼んだ人の権限を聞き直してから書く。
    while (version !== this.#accessVersion && !this.#resetting) {
      const again = await ask()
      if (again) return again
    }
    // 判定の後に共有が変わっていないかを、書く直前に、もう1度 D1 から聞く（T2a-13。上の聞き直しは、読み込みの待ちの
    // 前のことがある）。ここから保存までは await をはさまないので、残るすき間は、この問い合わせの往復の間だけ
    // （分かっている動き）。
    if (expectMetaRev !== undefined && !preview) {
      const again = await ask()
      if (again) return again
    }
    if (this.#resetting) return unavailable('room_resetting', 'The room is restarting.')
    if (this.frozen) return unavailable('room_frozen', 'Editing this document is paused.')
    // ボード（T3a-3）。ここから答えまで await をはさまない。
    if (this.kind === 'board') {
      // 書いている印（T3a-6）を出すのは、エージェント（鍵か OAuth の券）の書き込みだけ。人が HTTP で書いたときは出さない。
      const agent =
        editor && editor.actorVia !== 'session'
          ? {
              key: `${editor.actorVia}:${editor.actorCredentialId ?? ''}:${userId}`,
              userId,
              name: cursorName(typeof body.agent?.name === 'string' ? body.agent.name : null) ?? 'Agent',
            }
          : null
      return this.#editBoard(body as unknown as Record<string, unknown>, {
        preview,
        idem,
        editor,
        expectElements,
        agent,
      })
    }
    // スライド（TL-3）。ここから答えまで await をはさまない。
    if (this.kind === 'slides') {
      return this.#editSlides(body as unknown as Record<string, unknown>, { preview, idem, editor, expectSlides })
    }
    // ページ（TP-3）。ここから答えまで await をはさまない。
    if (this.kind === 'page') {
      return this.#editPage(body as unknown as Record<string, unknown>, {
        preview,
        idem,
        editor,
        expectPageRev: expectPageRev === undefined ? null : (expectPageRev as number),
        expectAnchors,
      })
    }
    // シート（TS-3）。ここから答えまで await をはさまない。
    if (this.kind === 'sheet') {
      return this.#editSheet(body as unknown as Record<string, unknown>, { preview, idem, editor, expectSheet })
    }
    // ここから下は、流す所まで await をはさまない（照合 → 保存する → 当てる の間に、人の編集が割り込めない）。
    const session = this.#docSession()
    if (!session) return unavailable('room_unavailable', 'The room could not be opened.')
    if (preview) return this.#previewEdit(session, body, idem)
    // ID が無い・重なったブロックが残っていれば、先に直す（書く操作なので、書いてよい）。
    const fix = session.repairUpdate()
    if (fix) {
      const fixed = this.#commit(fix, { by: 'room' })
      if (fixed.ok && !fixed.unchanged) session.noteRepaired()
      if (!fixed.ok && fixed.kind === 'resetting') return unavailable('room_resetting', 'The room is restarting.')
    }
    const live = this.#session
    if (!live) return unavailable('room_unavailable', 'The room could not be opened.')
    // 同じキーの2回目（T2a-4）: 書かずに1回目の結果を返す。中身が違えば 422。ここから保存まで await をはさまないので、
    // 同時に届いた同じキーの2つも、後の方はここで1回目の印を見る。権限は、上で聞き直してある（失った人には返さない）。
    if (idem) {
      const known = this.#recallEdit(idem)
      if (known) return known
    }
    // 承認に結びつけたブロックの番号（T2a-13）。承認の後で、触るブロックが1つでも変わっていたら、書かない。
    if (expectBlocks) {
      const stale = expectBlocks
        .filter(([id, ver]) => {
          const st = live.tracker.state(id)
          return !st || st.deleted || st.ver !== ver
        })
        .map(([id]) => ({ block: id, changed_at_version: live.tracker.state(id)?.ver ?? null }))
      if (stale.length > 0) {
        return json(
          {
            ok: false,
            ...apiError(
              'approval_stale',
              'A block that the approved change touches was changed after the approval was asked for. Nothing was written.',
              'Read the document again and ask for a new approval.',
            ),
            version: this.store.rev,
            problems: stale,
          },
          409,
        )
      }
    }
    const plan = live.plan(body, this.store.rev)
    if (!plan.ok) {
      this.#settleDocSession(live)
      return json(
        {
          ok: false,
          error: plan.error,
          message: plan.message,
          fix: plan.fix,
          version: plan.version,
          problems: plan.problems,
        },
        plan.status,
      )
    }
    const answerAt = (version: number, streamed: number) => ({
      ok: true as const,
      version,
      tab: plan.tab,
      results: plan.results,
      streamed,
    })
    const keepMark = (result: ReturnType<typeof answerAt>) => (tx: Pick<RoomTx, 'kvSet'>) => {
      if (!idem) return
      const exp = this.now() + EDIT_MARK_TTL_MS
      tx.kvSet(`${KV_EDIT_MARK}${idem.mark}`, JSON.stringify({ hash: idem.hash, exp, result }))
      tx.kvSet(`${KV_EDIT_EXP}${String(exp).padStart(16, '0')}:${idem.mark}`, '')
    }
    if (plan.steps.length === 0) {
      const result = answerAt(this.store.rev, 0)
      if (idem) this.#keepEditMark(keepMark(result))
      return json(result)
    }
    const merged =
      plan.steps.length === 1 ? (plan.steps[0] as Step).update : mergeUpdates(plan.steps.map((s) => s.update))
    const stream = body.stream === true && plan.steps.length > 1
    const streamed = stream ? plan.steps.length : 0
    const held: Uint8Array[] | null = stream ? [] : null
    // 印は、この書き込みの保存と同じ取引で覚える（結果の改訂番号は、その取引の番号）。
    const outcome = this.#agentCommit(editor, () =>
      this.#commit(merged, { by: 'room' }, 0, held, (tx) => keepMark(answerAt(tx.rev, streamed))(tx)),
    )
    if (!outcome.ok) return this.#editFailure(outcome)
    if (editor && !outcome.unchanged) this.#noteLastEdit(editor, true)
    // 当てても文書が変わらなかった（保存もしていない）ときは、取引が無いので、ここで覚える。
    if (outcome.unchanged && idem) this.#keepEditMark(keepMark(answerAt(this.store.rev, streamed)))
    if (idem) this.#sweepEditMarks()
    const revAfter = this.store.rev
    let stopped: string | null = null
    if (stream && held) {
      const name = cursorName(typeof body.agent?.name === 'string' ? body.agent.name : null) ?? 'Agent'
      stopped = await this.#streamOut(plan.steps, held, { userId, name })
    }
    return json({
      ok: true,
      version: revAfter,
      tab: plan.tab,
      results: plan.results,
      streamed: stream ? plan.steps.length : 0,
      ...(stopped ? { stream_stopped: stopped } : {}),
    })
  }

  /**
   * 承認の下見（T2a-13。`preview: true`）: 書かずに、写しの上で当てて、触るブロックの前と後（ID の印なしの Markdown）と、
   * 触るブロック（差し替え・消す・文字の置き換え・動かす）の今の番号を返す。人が今触っているかは見ない（実行の時に見る）。
   * 同じ冪等の印の1回目がもう済んでいれば、その結果を返す（`replayed`。本体は、承認を作らずに、それを返す）。
   */
  #previewEdit(session: DocSession, body: DocEditRequest, idem: { mark: string; hash: string } | null): Response {
    if (idem) {
      const known = this.#recallEdit(idem)
      if (known) return known
    }
    const rev = this.store.rev
    const plan = session.plan(body, rev, { ignoreBusy: true })
    if (!plan.ok) {
      this.#settleDocSession(session)
      return json(
        {
          ok: false,
          error: plan.error,
          message: plan.message,
          fix: plan.fix,
          version: plan.version,
          problems: plan.problems,
        },
        plan.status,
      )
    }
    const touched = new Set<string>()
    const moved: string[] = []
    const blockRevs: Record<string, number> = {}
    const bind = (id: string) => {
      const st = session.tracker.state(id)
      if (st) blockRevs[id] = st.ver
    }
    for (const op of body.ops) {
      // タブの操作（T2b-9）は、ブロックの番号に結びつけない。足した・消したブロックは、下の results から入る。
      if (op.op === 'add_tab' || op.op === 'rename_tab' || op.op === 'move_tab' || op.op === 'delete_tab') continue
      // 入れる・動かす先の目印のブロックも結びつける（承認の後に人が目印を書き換えたり動かしたりすると、入る位置が
      // 見せたものと変わるため。コードレビュー1回目の指摘 1）。
      if ((op.op === 'insert_after' || op.op === 'move_block') && op.after !== null) bind(op.after)
      if (op.op === 'insert_after') continue
      touched.add(op.id)
      if (op.op === 'move_block') moved.push(op.id)
      bind(op.id)
    }
    for (const r of plan.results) {
      for (const id of [...(r.changed ?? []), ...(r.created ?? []), ...(r.deleted ?? []), ...(r.recreated ?? [])]) {
        touched.add(id)
      }
    }
    // タブの操作があれば、全部のタブを見比べ、タブの名前・並び・足す・消すも行に出す（T2b-9）。
    const tabOps = body.ops.some((op) => TAB_OPS.has(op.op))
    const pick = (tabs: ReturnType<typeof readDocContent>['tabs']) =>
      tabOps ? tabs : tabs.filter((t) => t.id === plan.tab)
    const allBefore = readDocContent(this.document).tabs
    const before = pick(allBefore)
    const scratch = makeScratch(this.document)
    let after: ReturnType<typeof readDocContent>['tabs']
    let allAfter: ReturnType<typeof readDocContent>['tabs']
    try {
      for (const step of plan.steps) applyUpdate(scratch, step.update)
      allAfter = readDocContent(scratch).tabs
      after = pick(allAfter)
    } finally {
      scratch.destroy()
    }
    const shown = previewOf(before, after, touched, moved)
    if (tabOps) {
      const rows = tabPreview(allBefore, allAfter)
      shown.blocks = [...rows, ...shown.blocks]
      shown.chars += rows.reduce((n, r) => n + (r.before?.length ?? 0) + (r.after?.length ?? 0), 0)
    }
    return json({
      ok: true,
      preview: true,
      version: rev,
      tab: plan.tab,
      results: plan.results,
      blocks: shown.blocks,
      chars: shown.chars,
      block_revs: blockRevs,
    })
  }

  /** 冪等の印を、保存の取引の外で覚える（書かなかった依頼の結果）。失敗しても答えは変えない（次は、もう1度動かす）。 */
  #keepEditMark(write: (tx: Pick<RoomTx, 'kvSet'>) => void): void {
    try {
      this.store.write(() => write({ kvSet: (key, value) => this.store.kvSet(key, value) }))
    } catch {
      console.error('room: keeping an idempotency mark failed')
    }
  }

  /** 同じ印の1回目の結果（あれば）。中身が違えば 422。期限の切れた印は無いのと同じ。 */
  #recallEdit(idem: { mark: string; hash: string }): Response | null {
    const raw = this.store.kvGet(`${KV_EDIT_MARK}${idem.mark}`)
    if (raw === null) return null
    let stored: { hash?: unknown; exp?: unknown; result?: unknown }
    try {
      stored = JSON.parse(raw) as typeof stored
    } catch {
      return null
    }
    if (!(typeof stored.exp === 'number' && stored.exp > this.now())) return null
    if (stored.hash !== idem.hash) {
      return json(
        apiError(
          'idempotency_key_reused',
          'This idempotency key was already used for a different change to this document.',
          'Use a new key for a new change.',
        ),
        422,
      )
    }
    return json({ ...(stored.result as Record<string, unknown>), replayed: true })
  }

  /**
   * 期限の切れた冪等の印を消す（冪等キーつきの書き込みのたびに、期限の順の索引の頭から、最大 `EDIT_SWEEP_BATCH` 個）。
   * 索引が指す印が、同じ印の後の書き込みで期限を延ばしていたら、印は残して索引だけを消す。
   */
  #sweepEditMarks(): void {
    try {
      const now = this.now()
      const store = this.store
      store.write(() => {
        for (const { key } of store.kvList(KV_EDIT_EXP, EDIT_SWEEP_BATCH)) {
          const rest = key.slice(KV_EDIT_EXP.length)
          const exp = Number(rest.slice(0, 16))
          if (exp > now) break // ここから後は、まだ生きている（期限の順）。
          const markKey = `${KV_EDIT_MARK}${rest.slice(17)}`
          const raw = store.kvGet(markKey)
          let markExp = 0
          try {
            markExp = raw === null ? 0 : Number((JSON.parse(raw) as { exp?: unknown }).exp)
          } catch {
            markExp = 0
          }
          if (!(markExp > now)) store.kvDelete(markKey)
          store.kvDelete(key)
        }
      })
    } catch {
      console.error('room: sweeping old idempotency marks failed')
    }
  }

  #editFailure(outcome: Exclude<CommitOutcome, { ok: true }>): Response {
    switch (outcome.kind) {
      case 'rejected':
        if (outcome.reason === 'too-large' || outcome.reason === 'too-many-parts') {
          return json(
            apiError(
              'too_large',
              'The document would be over its size limit. Nothing was written.',
              'Write less, or duplicate the document and continue in the copy (the copy starts from the current content only, so it has room again; comments, version history and sharing are not copied).',
            ),
            413,
          )
        }
        if (outcome.reason === 'frozen') {
          return json(apiError('room_frozen', 'Editing this document is paused.', 'Try again later.'), 503)
        }
        return json(
          {
            ...apiError(
              'invalid',
              'The room refused the change (it is outside the document rules). Nothing was written.',
              'Remove the part named in detail and send it again.',
            ),
            detail: outcome.detail ?? outcome.reason,
          },
          422,
        )
      case 'invalid':
        return json(
          apiError('invalid', 'The change could not be applied. Nothing was written.', 'Read the document again.'),
          422,
        )
      default:
        return json(
          apiError('save_failed', 'The change could not be saved. Nothing was written.', 'Try again in a moment.'),
          503,
        )
    }
  }

  /**
   * ボードへのエージェントの書き込み（T3a-3。SPEC v06 2.3）。`#edit` が、権限・読み込み・書き込み止めを確かめた後で呼ぶ。
   * **ここから答えまで await をはさまない**（照合 → 書く要素を決める → 保存する → 当てる の間に、人の書き込みが割り込めない）。
   * 計算は `board/ops/plan.ts`（照合、置き場、中身の変わらない要素を落とす）。当てるのは、部屋が作った更新として `#commit`
   * （人の更新と同じ検査・上限・保存・配る）。全部成功か全部失敗（1つの更新、1つの取引）。
   * 冪等の印・承認の結びつけ（`expect_elements`）・下見（`preview`）は、文書と同じ形。記録するのは、文書が実際に変わった
   * ときだけ: 最後に直した人（すぐ送る）と、出来事 `board.changed`（主体は頼んだエージェント）。部屋の片づけ（重なりの古い方を
   * 消す入れ子の書き込み）は、ここを通らないので、どちらも動かさない（R16）。
   */
  #editBoard(
    body: Record<string, unknown>,
    o: {
      preview: boolean
      idem: { mark: string; hash: string } | null
      editor: EditorActor | null
      expectElements: [string, number][] | null
      /** エージェントの書き込みなら、書いている印に使う名前と鍵（T3a-6）。人の書き込みは null。 */
      agent: { key: string; userId: string; name: string } | null
    },
  ): Response {
    const revOf = (id: string) => this.store.blockVersion(id)?.rev ?? null
    const refuse = (plan: Extract<BoardPlan, { ok: false }>) =>
      json(
        {
          ok: false,
          error: plan.error,
          message: plan.message,
          fix: plan.fix,
          version: this.store.rev,
          problems: plan.problems,
        },
        plan.status,
      )
    // 同じキーの2回目: 書かずに1回目の結果を返す（中身が違えば 422）。下見でも、済んでいれば済んだ結果を返す。
    if (o.idem) {
      const known = this.#recallEdit(o.idem)
      if (known) return known
    }
    if (o.preview) {
      const plan = planBoardEdit(this.document, revOf, body, { now: this.now(), rev: this.store.rev })
      if (!plan.ok) return refuse(plan)
      return json({
        ok: true,
        preview: true,
        version: this.store.rev,
        results: plan.results,
        changes: plan.changes,
        summary: plan.summary,
        element_revs: boundRevs(plan.bound, revOf),
      })
    }
    // 承認に結びつけた要素（T3a-4。R3）。承認の後で1つでも変わっていたら、書かない。
    if (o.expectElements) {
      const stale = staleBound(this.document, o.expectElements, revOf)
      if (stale.length > 0) {
        return json(
          {
            ok: false,
            ...apiError(
              'approval_stale',
              'An element that the approved change touches was changed after the approval was asked for. Nothing was written.',
              'Read the board again and ask for a new approval.',
            ),
            version: this.store.rev,
            problems: stale,
          },
          409,
        )
      }
    }
    const plan = planBoardEdit(this.document, revOf, body, { now: this.now(), rev: this.store.rev })
    if (!plan.ok) return refuse(plan)
    const answerAt = (version: number) => ({
      ok: true as const,
      version,
      results: plan.results,
      changes: plan.changes,
      summary: plan.summary,
    })
    const keepMark = (result: ReturnType<typeof answerAt>) => (tx: Pick<RoomTx, 'kvSet'>) => {
      if (!o.idem) return
      const exp = this.now() + EDIT_MARK_TTL_MS
      tx.kvSet(`${KV_EDIT_MARK}${o.idem.mark}`, JSON.stringify({ hash: o.idem.hash, exp, result }))
      tx.kvSet(`${KV_EDIT_EXP}${String(exp).padStart(16, '0')}:${o.idem.mark}`, '')
    }
    // 中身の変わらない依頼（同じ文への set_text、同じ位置への move など）: 書かない。番号も進めない。
    if (plan.puts.length === 0) {
      const result = answerAt(this.store.rev)
      if (o.idem) this.#keepEditMark(keepMark(result))
      return json(result)
    }
    let update: Uint8Array
    try {
      update = boardWriteUpdate(this.document, plan.puts)
    } catch {
      console.error('room: building a board write failed')
      return this.#boardEditFailure({ ok: false, kind: 'invalid' })
    }
    // 印は、この書き込みの保存と同じ取引で覚える（結果の改訂番号は、その取引の番号）。
    const outcome = this.#agentCommit(o.editor, () =>
      this.#commit(update, { by: 'room' }, 0, null, (tx) => keepMark(answerAt(tx.rev))(tx)),
    )
    if (!outcome.ok) return this.#boardEditFailure(outcome)
    if (outcome.unchanged) {
      if (o.idem) this.#keepEditMark(keepMark(answerAt(this.store.rev)))
    } else {
      if (o.editor) this.#noteLastEdit(o.editor, true)
      // 出来事（ボードが変わった）。中身（文字）は入れない: 数と、変わった要素の ID（英数字と `_` `-` だけ）。
      const ids = plan.changes.map((c) => c.id)
      this.#queueDocEvents([
        {
          type: BOARD_CHANGED,
          block: null,
          summary: plan.summary,
          elements: ids.slice(0, BOARD_EVENT_MAX_IDS),
          ...(ids.length > BOARD_EVENT_MAX_IDS ? { more: ids.length - BOARD_EVENT_MAX_IDS } : {}),
          ...(o.editor ? { actor: o.editor } : {}),
        },
      ])
      if (this.#eventsMaybe) this.ctx.waitUntil(this.#sendDocEvents())
      if (o.agent) this.#showBoardAgent(o.agent, plan.puts)
    }
    if (o.idem) this.#sweepEditMarks()
    return json(answerAt(this.store.rev))
  }

  /**
   * エージェントがボードに書いた印（T3a-6。SPEC v06 W18「作業が終わると Done」）。部屋の awareness に、エージェントの
   * カーソル（`user.kind === 'agent'`、名前は部屋が整えたもの、位置は書いた要素のまとまりの真ん中）を置き、最後の書き込みから
   * `boardAgentLingerMs` たったら消す。続けて書けば、同じカーソルが動き、消すのが延びる。画面は、カーソルが出ている間
   * 「書いています」、消えたら「Done」を出す。中身（文字）は入れない。書き込みそのもの（保存・配る）は済んでいる（見せ方だけ）。
   */
  #showBoardAgent(agent: { key: string; userId: string; name: string }, puts: readonly BoardElement[]): void {
    const live = puts.filter((e) => e.isDeleted !== true)
    const shown = live.length > 0 ? live : puts
    let pointer: { x: number; y: number } | null = null
    if (shown.length > 0) {
      let minX = Number.POSITIVE_INFINITY
      let minY = Number.POSITIVE_INFINITY
      let maxX = Number.NEGATIVE_INFINITY
      let maxY = Number.NEGATIVE_INFINITY
      for (const e of shown) {
        const x = Number(e.x) || 0
        const y = Number(e.y) || 0
        const w = Math.abs(Number(e.width) || 0)
        const h = Math.abs(Number(e.height) || 0)
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x + w)
        maxY = Math.max(maxY, y + h)
      }
      pointer = { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) }
    }
    const awareness = this.document.awareness
    let entry = this.#boardAgents.get(agent.key)
    if (!entry) {
      entry = { clientID: (crypto.getRandomValues(new Uint32Array(1))[0] as number) >>> 1 || 1, clock: 0, seq: 0 }
      this.#boardAgents.set(agent.key, entry)
      this.#roomCursorIds.add(entry.clientID)
    }
    const seq = ++this.#boardAgentSeq
    entry.seq = seq
    const mine = entry
    const user = { id: agent.userId, name: agent.name, color: '#7c3aed', kind: 'agent' as const }
    try {
      const inner = encoding.createEncoder()
      encoding.writeVarUint(inner, 1)
      encoding.writeVarUint(inner, mine.clientID)
      encoding.writeVarUint(inner, ++mine.clock)
      encoding.writeVarString(inner, JSON.stringify({ user, pointer }))
      // origin が null の更新は、y-partyserver が、生きている接続の全員に配る（#streamOut と同じ）。
      awarenessProtocol.applyAwarenessUpdate(awareness, encoding.toUint8Array(inner), null)
    } catch {
      // 印を出せなくても、書き込みは済んでいる。
      return
    }
    // 消す待ちは、答えを待たせない（`waitUntil` に入れない。答えはすぐ返し、部屋が起きている間に消す）。部屋が眠って待ちが
    // 消えても、画面の awareness は、更新の無い相手を 30 秒で消す（y-protocols の outdatedTimeout）。
    void (async () => {
      await this.pause(this.tuning().boardAgentLingerMs)
      // 待つ間に、同じエージェントが続けて書いた（新しい順番がある）: 消すのは、その書き込みの後に任せる。
      if (this.#boardAgents.get(agent.key) !== mine || mine.seq !== seq) return
      this.#boardAgents.delete(agent.key)
      try {
        awarenessProtocol.removeAwarenessStates(awareness, [mine.clientID], null)
      } catch {
        // 消せなくても、接続が切れれば画面から消える。
      }
    })().catch(() => {})
  }

  /**
   * スライドへのエージェントの書き込み（TL-3。SPEC v07 5.3）。`#edit` が、権限・読み込み・書き込み止めを確かめた後で呼ぶ。
   * **ここから答えまで await をはさまない**。計算は `slides/ops/plan.ts`（名指ししたスライド・欄だけを照らす、欄はブロックの
   * 違う所だけを文書のエンジンで書く）。当てるのは部屋が作った更新として `#commit`（人の更新と同じスライドの検査・上限・
   * 保存・配る）。全部成功か全部失敗。冪等の印・承認の結びつけ（`expect_slides`）・下見（`preview`）はボードと同じ形。
   * 最後に直した人と出来事 `slides.changed`（TL-6a）は、文書が実際に変わったときだけ動かす（部屋の片づけはここを通らない。R16）。
   */
  #editSlides(
    body: Record<string, unknown>,
    o: {
      preview: boolean
      idem: { mark: string; hash: string } | null
      editor: EditorActor | null
      expectSlides: [string, number][] | null
    },
  ): Response {
    // デッキ（テーマ・共通の CSS）の番号は `DECK_BOUND_ID` で引く（TG-3。set_css の照らしと、承認の結びつけ）。
    const revOf = (id: string) => {
      const v = Number(this.store.kvGet(id === DECK_BOUND_ID ? KV_SLIDES_DECK_REV : `${KV_SLIDES_REV}${id}`))
      return Number.isSafeInteger(v) && v > 0 ? v : null
    }
    const refuse = (plan: Extract<SlidesPlan, { ok: false }>) =>
      json(
        {
          ok: false,
          error: plan.error,
          message: plan.message,
          fix: plan.fix,
          version: this.store.rev,
          problems: plan.problems,
        },
        plan.status,
      )
    if (o.idem) {
      const known = this.#recallEdit(o.idem)
      if (known) return known
    }
    let session = this.#docSession()
    if (!session)
      return json(apiError('room_unavailable', 'The room could not be opened.', 'Try again in a moment.'), 503)
    if (o.preview) {
      const plan = planSlidesEdit(this.document, body, {
        version: this.store.rev,
        revOf,
        session,
        ignoreBusy: true,
        html: htmlSlidesEnabled(this.tuning().slidesRules),
      })
      if (!plan.ok) return refuse(plan)
      return json({
        ok: true,
        preview: true,
        version: this.store.rev,
        results: plan.results,
        changes: plan.changes,
        summary: plan.summary,
        warnings: plan.warnings,
        ...(plan.deck ? { deck: plan.deck } : {}),
        slide_revs: boundSlideRevs(plan.bound, revOf),
      })
    }
    // ID が無い・重なったブロックが残っていれば、先に直す（文書と同じ。書く操作なので、書いてよい）。
    const fix = session.repairUpdate()
    if (fix) {
      const fixed = this.#commit(fix, { by: 'room' })
      if (fixed.ok && !fixed.unchanged) session.noteRepaired()
      if (!fixed.ok && fixed.kind === 'resetting')
        return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
      session = this.#session
      if (!session)
        return json(apiError('room_unavailable', 'The room could not be opened.', 'Try again in a moment.'), 503)
    }
    // 承認に結びつけたスライド・欄（TL-3）。承認の後で1つでも変わっていた・消えていたら、書かない。
    if (o.expectSlides) {
      const stale = staleSlides(this.document, o.expectSlides, revOf)
      if (stale.length > 0) {
        return json(
          {
            ok: false,
            ...apiError(
              'approval_stale',
              'A slide or slot that the approved change touches was changed after the approval was asked for. Nothing was written.',
              'Read the deck again and ask for a new approval.',
            ),
            version: this.store.rev,
            problems: stale,
          },
          409,
        )
      }
    }
    const plan = planSlidesEdit(this.document, body, {
      version: this.store.rev,
      revOf,
      session,
      html: htmlSlidesEnabled(this.tuning().slidesRules),
    })
    if (!plan.ok) {
      this.#settleDocSession(session)
      return refuse(plan)
    }
    const answerAt = (version: number) => ({
      ok: true as const,
      version,
      results: plan.results,
      summary: plan.summary,
      ...(plan.warnings.length ? { warnings: plan.warnings } : {}),
    })
    const keepMark = (result: ReturnType<typeof answerAt>) => (tx: Pick<RoomTx, 'kvSet'>) => {
      if (!o.idem) return
      const exp = this.now() + EDIT_MARK_TTL_MS
      tx.kvSet(`${KV_EDIT_MARK}${o.idem.mark}`, JSON.stringify({ hash: o.idem.hash, exp, result }))
      tx.kvSet(`${KV_EDIT_EXP}${String(exp).padStart(16, '0')}:${o.idem.mark}`, '')
    }
    if (plan.update === null) {
      const result = answerAt(this.store.rev)
      if (o.idem) this.#keepEditMark(keepMark(result))
      return json(result)
    }
    const planned = plan.update
    const outcome = this.#agentCommit(o.editor, () =>
      this.#commit(planned, { by: 'room' }, 0, null, (tx) => keepMark(answerAt(tx.rev))(tx)),
    )
    if (!outcome.ok) return this.#slidesEditFailure(outcome)
    if (outcome.unchanged) {
      if (o.idem) this.#keepEditMark(keepMark(answerAt(this.store.rev)))
    } else {
      if (o.editor) this.#noteLastEdit(o.editor, true)
      // 出来事（デッキが変わった。TL-6a）。ボードと同じ形: 数と、変わったスライドの ID。中身（文字）は入れない。
      const ids = [...new Set(plan.changes.map((c) => c.slide))]
      this.#queueDocEvents([
        {
          type: SLIDES_CHANGED,
          block: null,
          summary: plan.summary,
          slides: ids.slice(0, SLIDES_EVENT_MAX_IDS),
          ...(ids.length > SLIDES_EVENT_MAX_IDS ? { more: ids.length - SLIDES_EVENT_MAX_IDS } : {}),
          // テーマ・共通の CSS が変わった印（中身は入れない。数が全部 0 でも、何が変わったか読めるように。TG-3 の勧め）。
          ...(plan.deck ? { deck: true } : {}),
          ...(o.editor ? { actor: o.editor } : {}),
        },
      ])
      if (this.#eventsMaybe) this.ctx.waitUntil(this.#sendDocEvents())
    }
    if (o.idem) this.#sweepEditMarks()
    return json(answerAt(this.store.rev))
  }

  /**
   * シートへのエージェントの書き込み（TS-3。SPEC v07 6.3）。`#edit` が、権限・読み込み・書き込み止めを確かめた後で呼ぶ。
   * **ここから答えまで await をはさまない**。計算は `sheet/ops/plan.ts`（名指ししたセル・並びだけを照らす。写しの上で操作を
   * 順に当て、1つの更新にする）。当てるのは部屋が作った更新として `#commit`（人の更新と同じシートの検査・上限・保存・配る）。
   * 全部成功か全部失敗。冪等の印・承認の結びつけ（`expect_sheet`）・下見（`preview`）はスライドと同じ形。
   * 最後に直した人と出来事 `sheet.changed` は、文書が実際に変わったときだけ動かす（部屋の片づけはここを通らない。R16）。
   */
  #editSheet(
    body: Record<string, unknown>,
    o: {
      preview: boolean
      idem: { mark: string; hash: string } | null
      editor: EditorActor | null
      expectSheet: [string, number][] | null
    },
  ): Response {
    const revOf = (unit: string) => this.store.blockVersion(unit)?.rev ?? null
    const refuse = (plan: Extract<SheetPlan, { ok: false }>) =>
      json(
        {
          ok: false,
          error: plan.error,
          message: plan.message,
          fix: plan.fix,
          version: this.store.rev,
          problems: plan.problems,
        },
        plan.status,
      )
    if (o.idem) {
      const known = this.#recallEdit(o.idem)
      if (known) return known
    }
    if (o.preview) {
      const plan = planSheetEdit(this.document, body, { version: this.store.rev, revOf })
      if (!plan.ok) return refuse(plan)
      return json({
        ok: true,
        preview: true,
        version: this.store.rev,
        results: plan.results,
        changes: plan.changes,
        summary: plan.summary,
        warnings: plan.warnings,
        sheet_revs: boundSheetRevs(plan.bound, revOf),
      })
    }
    // 承認に結びつけた単位（TS-3）。承認の後で1つでも変わっていたら、書かない。
    if (o.expectSheet) {
      const stale = staleSheetUnits(o.expectSheet, revOf)
      if (stale.length > 0) {
        return json(
          {
            ok: false,
            ...apiError(
              'approval_stale',
              'A cell, row, column or sheet that the approved change touches was changed after the approval was asked for. Nothing was written.',
              'Read the sheet again and ask for a new approval.',
            ),
            version: this.store.rev,
            problems: stale.slice(0, 50).map((unit) => ({ unit })),
          },
          409,
        )
      }
    }
    const plan = planSheetEdit(this.document, body, { version: this.store.rev, revOf })
    if (!plan.ok) return refuse(plan)
    const answerAt = (version: number) => ({
      ok: true as const,
      version,
      results: plan.results,
      summary: plan.summary,
      ...(plan.warnings.length ? { warnings: plan.warnings } : {}),
    })
    const keepMark = (result: ReturnType<typeof answerAt>) => (tx: Pick<RoomTx, 'kvSet'>) => {
      if (!o.idem) return
      const exp = this.now() + EDIT_MARK_TTL_MS
      tx.kvSet(`${KV_EDIT_MARK}${o.idem.mark}`, JSON.stringify({ hash: o.idem.hash, exp, result }))
      tx.kvSet(`${KV_EDIT_EXP}${String(exp).padStart(16, '0')}:${o.idem.mark}`, '')
    }
    if (plan.update === null) {
      const result = answerAt(this.store.rev)
      if (o.idem) this.#keepEditMark(keepMark(result))
      return json(result)
    }
    const planned = plan.update
    const outcome = this.#agentCommit(o.editor, () =>
      this.#commit(planned, { by: 'room' }, 0, null, (tx) => keepMark(answerAt(tx.rev))(tx)),
    )
    if (!outcome.ok) return this.#sheetEditFailure(outcome)
    if (outcome.unchanged) {
      if (o.idem) this.#keepEditMark(keepMark(answerAt(this.store.rev)))
    } else {
      if (o.editor) this.#noteLastEdit(o.editor, true)
      // 出来事（シートが変わった）。スライドと同じ形: 数と、変わったシートの ID。中身（文字）は入れない。
      const ids = plan.sheets
      this.#queueDocEvents([
        {
          type: SHEET_CHANGED,
          block: null,
          summary: plan.summary,
          sheets: ids.slice(0, SHEET_EVENT_MAX_IDS),
          ...(ids.length > SHEET_EVENT_MAX_IDS ? { more: ids.length - SHEET_EVENT_MAX_IDS } : {}),
          ...(o.editor ? { actor: o.editor } : {}),
        },
      ])
      if (this.#eventsMaybe) this.ctx.waitUntil(this.#sendDocEvents())
    }
    if (o.idem) this.#sweepEditMarks()
    return json(answerAt(this.store.rev))
  }

  /** シートの書き込みが部屋に断られたとき。セル・行・列・シートの数、構造、大きさの上限は「満杯」（直し方つき）。 */
  #sheetEditFailure(outcome: Exclude<CommitOutcome, { ok: true }>): Response {
    if (outcome.kind === 'rejected') {
      const d = outcome.detail
      if (outcome.reason === 'too-large' || outcome.reason === 'too-many-parts' || d?.startsWith('sheet.too-many')) {
        return json(
          {
            ...apiError(
              'sheet_full',
              'The sheet is full (too many cells, rows, columns or sheets, or too much history). Nothing was written.',
              'Clear cells or delete sheets you no longer need, or ask a person to duplicate the sheet and continue on the copy.',
            ),
            ...(d ? { detail: d } : {}),
          },
          413,
        )
      }
      if (outcome.reason === 'content' && d?.startsWith('sheet.')) {
        return json(
          {
            ...apiError(
              'invalid',
              'The room refused what the server built for this request (it broke a sheet rule). Nothing was written.',
              'Read the sheet again and send the request again.',
            ),
            detail: d,
          },
          422,
        )
      }
    }
    return this.#editFailure(outcome)
  }

  /**
   * 「計算できない式」の印を書く（TS-3。S22・S24）。本体の sheet_read が、計算の Worker で、そのセルだけで続けて2回止まると
   * 確かめた式（TS-2b の `newMarks`）。今の式と指紋が同じセルにだけ、サーバーの印を付ける。最後に直した人・出来事・冪等の印は
   * 動かさない（片づけと同じ。R16）。書けなくても失敗にしない（次の読み取りで、もう一度探す）。
   * 中身: `{ marks: [{ cell, mark }] }`（200 まで）。答え: `{ ok, written }`。
   */
  async #sheetMarks(request: Request): Promise<Response> {
    if (this.#resetting) return json({ ok: true, written: 0 })
    let body: { marks?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return json(apiError('bad_request', 'The request is not JSON.'), 400)
    }
    const raw = body.marks
    if (!Array.isArray(raw) || raw.length > MAX_CRASH_MARKS)
      return json(apiError('bad_request', 'The request is not well formed.'), 400)
    const marks: MarkCandidate[] = []
    for (const m of raw as unknown[]) {
      const x = m as { cell?: unknown; mark?: unknown } | null
      if (!x || typeof x.cell !== 'string' || typeof x.mark !== 'string' || !/^[0-9a-f]{8}$/.test(x.mark))
        return json(apiError('bad_request', 'The request is not well formed.'), 400)
      marks.push({ cell: x.cell, mark: x.mark })
    }
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      return json(apiError('room_unavailable', 'The room could not be opened.', 'Try again in a moment.'), 503)
    }
    if (this.#resetting || this.frozen || this.kind !== 'sheet') return json({ ok: true, written: 0 })
    const state = readSheetState(this.document, () => null)
    const update = sheetMarksUpdate(this.document, state.book, marks, this.now(), this.tuning().sheetLimits.marks)
    if (!update) return json({ ok: true, written: 0 })
    const outcome = this.#commit(update, { by: 'room' })
    if (!outcome.ok) return json({ ok: true, written: 0 })
    return json({ ok: true, written: outcome.unchanged ? 0 : marks.length })
  }

  /**
   * 読むだけの読み取りが見つけた止まる式の控えを置く（TS-8。SPEC v07 4.9 の P10 の (4)）。本体（`writeSheetReadHintsRoom`）
   * だけが呼ぶ。文書には書かない（改訂番号・版・出来事・ほかの人の見え方は変わらない）。中身の改訂番号が今と違えば置かない。
   * 中身: `{ rev, marks: [{ cell, mark }] }`（200 まで）。答え: `{ ok, kept }`。
   */
  async #sheetReadHintsPut(request: Request): Promise<Response> {
    let body: { rev?: unknown; marks?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return json(apiError('bad_request', 'The request is not JSON.'), 400)
    }
    const raw = body.marks
    if (typeof body.rev !== 'number' || !Array.isArray(raw) || raw.length > MAX_CRASH_MARKS)
      return json(apiError('bad_request', 'The request is not well formed.'), 400)
    const marks: MarkCandidate[] = []
    for (const m of raw as unknown[]) {
      const x = m as { cell?: unknown; mark?: unknown } | null
      if (
        !x ||
        typeof x.cell !== 'string' ||
        x.cell.length > 200 ||
        typeof x.mark !== 'string' ||
        !/^[0-9a-f]{8}$/.test(x.mark)
      )
        return json(apiError('bad_request', 'The request is not well formed.'), 400)
      marks.push({ cell: x.cell, mark: x.mark })
    }
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      return json(apiError('room_unavailable', 'The room could not be opened.', 'Try again in a moment.'), 503)
    }
    if (this.#resetting || this.kind !== 'sheet' || body.rev !== this.store.rev) return json({ ok: true, kept: 0 })
    // 同じ改訂番号の控えには足す（別の範囲の読み取りが見つけた式も残す）。200 まで。
    const prev = this.#sheetReadHints?.rev === body.rev ? this.#sheetReadHints.marks : []
    const byCell = new Map(prev.map((m) => [m.cell, m]))
    for (const m of marks) byCell.set(m.cell, m)
    this.#sheetReadHints = { rev: body.rev, marks: [...byCell.values()].slice(0, MAX_CRASH_MARKS) }
    return json({ ok: true, kept: marks.length })
  }

  /**
   * ページへのエージェントの書き込み（TP-3。SPEC v07 4.6、3b 章の V7）。`#edit` が、権限・読み込み・書き込み止めを確かめた
   * 後で呼ぶ。**ここから答えまで await をはさまない**。計算は `page/ops/plan.ts`（replace は「今、ちょうど1か所」、rewrite・
   * set_format はページの番号を照らす。ソースは変わった所だけを書く）。当てるのは部屋が作った更新として `#commit`（人の更新と
   * 同じページの検査・上限・保存・配る）。全部成功か全部失敗。冪等の印・承認の結びつけ（`expect_page_rev`）・下見（`preview`）
   * はスライドと同じ形。最後に直した人と出来事 `page.changed` は、ページが実際に変わったときだけ。
   */
  #editPage(
    body: Record<string, unknown>,
    o: {
      preview: boolean
      idem: { mark: string; hash: string } | null
      editor: EditorActor | null
      expectPageRev: number | null
      expectAnchors: PageAnchor[] | null
    },
  ): Response {
    const pageRev = (() => {
      const v = Number(this.store.kvGet(KV_PAGE_REV))
      return Number.isSafeInteger(v) && v > 0 ? v : 0
    })()
    const refuse = (plan: Extract<PagePlan, { ok: false }>) =>
      json(
        {
          ok: false,
          error: plan.error,
          message: plan.message,
          fix: plan.fix,
          version: this.store.rev,
          problems: plan.problems,
        },
        plan.status,
      )
    if (o.idem) {
      const known = this.#recallEdit(o.idem)
      if (known) return known
    }
    const context = { version: this.store.rev, pageRev, maxBytes: this.tuning().maxPageSourceBytes }
    if (o.preview) {
      const plan = planPageEdit(this.document, body, { ...context, preview: true })
      if (!plan.ok) return refuse(plan)
      return json({
        ok: true,
        preview: true,
        version: this.store.rev,
        results: plan.results,
        summary: plan.summary,
        changes: plan.preview,
        unchanged: plan.update === null,
        page_rev: plan.bindRev ? pageRev : null,
        anchors: plan.anchors,
      })
    }
    // 承認に結びつけたページの番号（TP-3）。承認の後で、ソースか形が1字でも変わっていたら、書かない。
    if (o.expectPageRev !== null && o.expectPageRev !== pageRev) {
      return json(
        {
          ok: false,
          ...apiError(
            'approval_stale',
            'The page was changed after the approval was asked for. Nothing was written.',
            'Read the page again and ask for a new approval.',
          ),
          version: this.store.rev,
          problems: [{ op: -1, reason: 'page_changed', changed_at_version: pageRev }],
        },
        409,
      )
    }
    const plan = planPageEdit(this.document, body, { ...context, anchors: o.expectAnchors })
    if (!plan.ok) return refuse(plan)
    const answerAt = (version: number) => ({
      ok: true as const,
      version,
      results: plan.results,
      summary: plan.summary,
    })
    const keepMark = (result: ReturnType<typeof answerAt>) => (tx: Pick<RoomTx, 'kvSet'>) => {
      if (!o.idem) return
      const exp = this.now() + EDIT_MARK_TTL_MS
      tx.kvSet(`${KV_EDIT_MARK}${o.idem.mark}`, JSON.stringify({ hash: o.idem.hash, exp, result }))
      tx.kvSet(`${KV_EDIT_EXP}${String(exp).padStart(16, '0')}:${o.idem.mark}`, '')
    }
    if (plan.update === null) {
      const result = answerAt(this.store.rev)
      if (o.idem) this.#keepEditMark(keepMark(result))
      return json(result)
    }
    const planned = plan.update
    const outcome = this.#agentCommit(o.editor, () =>
      this.#commit(planned, { by: 'room' }, 0, null, (tx) => keepMark(answerAt(tx.rev))(tx)),
    )
    if (!outcome.ok) return this.#pageEditFailure(outcome)
    if (outcome.unchanged) {
      if (o.idem) this.#keepEditMark(keepMark(answerAt(this.store.rev)))
    } else {
      if (o.editor) this.#noteLastEdit(o.editor, true)
      // 出来事（ページが変わった）。スライドと同じ形: 数（と、変わったなら新しい形）。ソースの文字は入れない。
      this.#queueDocEvents([
        {
          type: PAGE_CHANGED,
          block: null,
          summary: plan.summary,
          ...(plan.formatWritten ? { format: plan.formatWritten } : {}),
          ...(o.editor ? { actor: o.editor } : {}),
        },
      ])
      if (this.#eventsMaybe) this.ctx.waitUntil(this.#sendDocEvents())
    }
    if (o.idem) this.#sweepEditMarks()
    return json(answerAt(this.store.rev))
  }

  /** ページの書き込みが部屋に断られたとき。大きさ・構造の上限は「満杯」（直し方つき）。 */
  #pageEditFailure(outcome: Exclude<CommitOutcome, { ok: true }>): Response {
    if (outcome.kind === 'rejected') {
      const d = outcome.detail
      if (outcome.reason === 'too-large' || outcome.reason === 'too-many-parts' || d === 'page.too-large') {
        return json(
          apiError(
            'page_full',
            'The page is full (the source is too large or there is too much history). Nothing was written.',
            'Make the source smaller, or ask a person to duplicate the page and continue on the copy.',
          ),
          413,
        )
      }
      if (outcome.reason === 'content' && d?.startsWith('page.')) {
        return json(
          {
            ...apiError(
              'invalid',
              'The room refused what the server built for this request (it broke a page rule). Nothing was written.',
              'Read the page again and send the request again.',
            ),
            detail: d,
          },
          422,
        )
      }
    }
    return this.#editFailure(outcome)
  }

  /** スライドの書き込みが部屋に断られたとき。枚数・字数・構造・大きさの上限は「満杯」（直し方つき）。 */
  #slidesEditFailure(outcome: Exclude<CommitOutcome, { ok: true }>): Response {
    if (outcome.kind === 'rejected') {
      const d = outcome.detail
      if (outcome.reason === 'too-large' || outcome.reason === 'too-many-parts' || d === 'slides.too-many-slides') {
        return json(
          apiError(
            'deck_full',
            'The deck is full (too many slides or too much history). Nothing was written.',
            'Delete slides you no longer need, or ask a person to duplicate the deck and continue on the copy.',
          ),
          413,
        )
      }
      if (d === 'slides.slot-too-long') {
        return json(
          apiError(
            'too_large',
            'A slot would be over its length limit. Nothing was written.',
            'Write less in the slot.',
          ),
          413,
        )
      }
      if (outcome.reason === 'content' && (d?.startsWith('slides.') || d?.startsWith('doc.'))) {
        return json(
          {
            ...apiError(
              'invalid',
              'The room refused what the server built for this request (it broke a slide rule). Nothing was written.',
              'Read the deck again and send the request again.',
            ),
            detail: d,
          },
          422,
        )
      }
    }
    return this.#editFailure(outcome)
  }

  /** ボードの書き込みが部屋に断られたとき。構造・要素の数・大きさの上限は「満杯」（R14: 複製して続ける）。 */
  #boardEditFailure(outcome: Exclude<CommitOutcome, { ok: true }>): Response {
    const full =
      outcome.kind === 'rejected' &&
      (outcome.reason === 'too-large' ||
        outcome.reason === 'too-many-parts' ||
        outcome.detail === 'board.too-many-elements')
    if (full) {
      return json(
        apiError(
          'board_full',
          'The board is full (too many elements or too much history). Nothing was written.',
          'Delete elements you no longer need, or duplicate the board and continue there.',
        ),
        413,
      )
    }
    // 部屋のボードの決まり（`board.*`）に断られた: エージェントの依頼の誤りではなく、サーバーが作った要素が決まりに合わなかった
    // （T3a-3 レビュー1回目: 重なり順の印が長くなりすぎた `board.bad-index` など）。直し方を付ける（読み直し、続けば複製）。
    if (outcome.kind === 'rejected' && outcome.reason === 'content' && outcome.detail?.startsWith('board.')) {
      return json(
        {
          ...apiError(
            'invalid',
            'The room refused the elements the server built for this request (they broke a board rule). Nothing was written.',
            'Read the board again and send the request again. If it is refused again, duplicate the board and continue there.',
          ),
          detail: outcome.detail,
        },
        422,
      )
    }
    return this.#editFailure(outcome)
  }

  /**
   * 書き込みを、小さな更新に分けて、少しずつ配る。エージェントの名前つきカーソルを、書いている場所に出す。
   * 部屋の文書には、もう全部が入っている（保存も済み）。ここは「見せ方」だけ。配る回数は `streamMaxBatches` までに
   * まとめる。**途中で権限の知らせが届いたら、頼んだ人の権限を聞き直し、編集できなくなっていたら、流すのをやめる**
   * （SPEC v05 6章「流す書き込み」。部屋の権限の聞き直し＝`#accessVersion` につなぐ）。どこで終わっても、最後に、
   * まとめた更新を1通配る（つながっている人の画面が欠けたままにならない。もう受け取っている人には、何も起きない）。
   * やめた理由を返す（最後まで流したら null）。
   */
  async #streamOut(
    steps: readonly Step[],
    all: readonly Uint8Array[],
    agent: { userId: string; name: string },
  ): Promise<string | null> {
    const t = this.tuning()
    const awareness = this.document.awareness
    const clientID = (crypto.getRandomValues(new Uint32Array(1))[0] as number) >>> 1 || 1
    this.#roomCursorIds.add(clientID)
    let clock = 0
    const setCursor = (state: Record<string, unknown>) => {
      const inner = encoding.createEncoder()
      encoding.writeVarUint(inner, 1)
      encoding.writeVarUint(inner, clientID)
      encoding.writeVarUint(inner, ++clock)
      encoding.writeVarString(inner, JSON.stringify(state))
      // origin が null の更新は、y-partyserver が、生きている接続の全員に配る。
      awarenessProtocol.applyAwarenessUpdate(awareness, encoding.toUint8Array(inner), null)
    }
    // 配る回数を抑える: 続いた手順をまとめる（カーソルは、まとめた最後の手順の位置）。
    const size = Math.max(1, Math.ceil(steps.length / Math.max(1, t.streamMaxBatches)))
    const batches: { update: Uint8Array; cursor: RelativePosition | null }[] = []
    for (let i = 0; i < steps.length; i += size) {
      const group = steps.slice(i, i + size)
      batches.push({
        update: group.length === 1 ? (group[0] as Step).update : mergeUpdates(group.map((s) => s.update)),
        cursor: (group[group.length - 1] as Step).cursor,
      })
    }
    const user = { id: agent.userId, name: agent.name, color: '#7c3aed', kind: 'agent' as const }
    let version = this.#accessVersion
    let stopped: string | null = null
    try {
      setCursor(docModel.awarenessState(user, null, null))
      for (const batch of batches) {
        if (this.#resetting) {
          stopped = 'room-resetting'
          break
        }
        if (this.#accessVersion !== version) {
          version = this.#accessVersion
          let access: RoomAccess | null = null
          try {
            this.#accessQueries++
            access = (await this.queryAccess([agent.userId])).get(agent.userId) ?? null
          } catch {
            access = null
          }
          if (!access || (access.role !== 'editor' && access.role !== 'owner')) {
            stopped = 'access-changed'
            break
          }
        }
        this.#broadcastUpdate(batch.update)
        if (batch.cursor) setCursor(docModel.awarenessState(user, batch.cursor, batch.cursor))
        await this.pause(t.streamStepMs)
      }
    } catch {
      console.error('room: streaming an agent edit stopped early; the full update is sent instead')
      stopped = 'error'
    } finally {
      // 流している間に確かめが古くなった接続も、最後の1通を受け取れるように、先に聞き直す。聞けなければ、その接続を
      // 閉じる（4503。画面は手元を持ったままつなぎ直し、同期で全部を受け取る）。
      try {
        await this.#ensureFresh()
      } catch {
        const cutoff = this.now() - t.recheckMs
        for (const conn of this.getConnections<ConnState>()) {
          if ((conn.state?.checkedAt ?? 0) < cutoff)
            this.#close(conn, CLOSE_CODES.authzUnavailable, 'authz-unavailable')
        }
      }
      if (!this.#resetting && all.length > 0)
        this.#broadcastUpdate(all.length === 1 ? (all[0] as Uint8Array) : mergeUpdates([...all]))
      try {
        awarenessProtocol.removeAwarenessStates(awareness, [clientID], null)
      } catch {
        // カーソルを消せなくても、書き込みは済んでいる。
      }
    }
    return stopped
  }

  /** まだ確かめが済んでいない保留。 */
  #holds(): HeldUpdate[] {
    const out: HeldUpdate[] = []
    for (const { key, value } of this.store.kvList(KV_HOLD)) {
      try {
        const parsed = JSON.parse(value) as { rule?: unknown; rev?: unknown; by?: unknown }
        out.push({
          seq: Number(key.slice(KV_HOLD.length)),
          rule: typeof parsed.rule === 'string' ? parsed.rule : '',
          rev: typeof parsed.rev === 'number' ? parsed.rev : 0,
          ...(typeof parsed.by === 'string' ? { by: parsed.by } : {}),
        })
      } catch {
        // 読めない印は飛ばす。
      }
    }
    return out.sort((a, b) => a.seq - b.seq)
  }

  #applyFailures(userId: string): { count: number; blockedUntil: number } {
    const value = this.store.kvGet(KV_APPLY_FAILURE + userId)
    if (!value) return { count: 0, blockedUntil: 0 }
    const [count, blockedUntil] = value.split(':').map(Number)
    return { count: count || 0, blockedUntil: blockedUntil || 0 }
  }

  #recordApplyFailure(userId: string): void {
    const count = this.#applyFailures(userId).count + 1
    const blockedUntil = count >= APPLY_FAILURE_LIMIT ? this.now() + APPLY_BLOCK_MS : 0
    this.store.kvSet(KV_APPLY_FAILURE + userId, `${count}:${blockedUntil}`)
  }

  /**
   * 部屋を落として、保存してある所から立て直させる。
   * 追記した直後にそのまま落とすと、その追記が保存に届く前に捨てられることがある（試作A で確かめた）。
   * だから、書き込みが確かになるのを待ってから落とす。待つ間に来たメッセージと、新しい接続は受けない。
   */
  #resetFromStorage(): void {
    if (this.#resetting) return
    this.#resetting = true
    this.#dropProbe()
    this.#dropSession()
    // アラームは、落とした後にやり直させる（新しい実体の onAlarm が、期限と版の写しの予定をかけ直す）。
    this.#dropAfterReply('room reset: a transaction could not be applied', { afterSync: true, retryAlarm: true })
  }

  /**
   * 部屋をメモリーから落とす（T1-11 で見つけた不具合の直し）。**今の答え（HTTP の答え、WebSocket の閉じる知らせ）を
   * 相手に届けてから落とす。**
   *
   * `ctx.abort()` は、部屋をその場で落とす（https://developers.cloudflare.com/durable-objects/api/state/ 「Calling
   * `abort` immediately resets a Durable Object」）。同じ出来事の中で呼ぶと、本物の workerd では、まだ出ていない答えと
   * 閉じる知らせが捨てられる（呼んだ側には例外、開いている人には 1006）。`ctx.waitUntil()` は答えの時期を変えない
   * （同じページ「It does not affect when a request or RPC completes」）ので、waitUntil の中で落としても同じ。
   * だから、**アラーム（別の出来事）の中で落とす**（`alarm()`）。ただし、アラームは今の要求と同時に走りうる
   * （同じページ「A Durable Object can run an alarm concurrently with another request」）。今の時刻にかけると、
   * 答えが部屋を出る前に鳴り、答えが捨てられる（TF-10。本物の Cloudflare で、完全削除の知らせの1回めが例外になった）。
   * だから、完全削除（`#purge`）では `DROP_AFTER_REPLY_MS` 後にかけ（`waitMs`）、それより早く鳴ったアラームは、その時刻に
   * かけ直す（`alarm()`）。軽くする・立て直しでは待たない（前と同じ、今の時刻）: 閉じた画面がすぐつなぎ直すので、待つ間の
   * 503 が画面に出る（TF-10 の全体の回のブラウザーの段で見た）。その答えが本物で捨てられうることは、確かめていない。
   *
   * 落とすと決めた時から落ちるまでの間は、`#resetting` で、新しい接続・メッセージ・知らせ・版の写し・修復・
   * アラームの仕事を受けない（落とす目的: 当てかけの文書や、消した後の古い文書を、だれにも見せない・書かせない）。
   * アラームをかけられなければ（保存が壊れている）、答えを捨ててでも、その場で落とす（前と同じ）。
   */
  #dropAfterReply(reason: string, options: { afterSync?: boolean; retryAlarm: boolean; waitMs?: number }): void {
    this.#resetting = true
    const arm = async () => {
      const at = this.now() + (options.waitMs ?? 0)
      await this.ctx.storage.setAlarm(at)
      // かけ終えてから「落とす」にする。その前に別のアラームが鳴っても、`#resetting` なので何もしない。
      this.#drop = { reason, retryAlarm: options.retryAlarm, at }
    }
    // 追記の直後に落とすと、その追記が保存に届く前に捨てられることがある（試作A）。確かめてから、かける。
    const armed = options.afterSync ? this.ctx.storage.sync().then(arm, arm) : arm()
    this.ctx.waitUntil(
      armed.catch(() => {
        console.error('room: the drop alarm could not be set; dropping the room now')
        this.ctx.abort(reason, { retryAlarm: options.retryAlarm })
      }),
    )
  }

  #reject(conn: Connection<ConnState>, reason: WriteRejectReason, detail?: string): void {
    this.#rejectedWrites++
    this.#tell(
      conn,
      detail === undefined ? { type: 'write-rejected', reason } : { type: 'write-rejected', reason, detail },
    )
  }

  /** カーソル（awareness）。接続の本人のものだけを通す（protocol.ts の `guardAwareness`）。 */
  /**
   * 番号の持ち主を引く口（TC-9）。番号の多い更新は、先にまとめて読む（番号ごとに SQL を呼ばない）。部屋が作る更新は
   * 持ち主を見ないので、読まない。
   */
  #ownerLookup(decoded: ReturnType<typeof decodeUpdate>): (client: number) => string | null {
    // 持ち主の記録がありうるのは、文書にある番号（書いた人）と、カーソルで覚えた番号だけ。どちらでもない番号（新しい番号）は、
    // SQL を引かずに「持ち主なし」と答える（たくさんの新しい番号を持つ1通を、番号ごとに引かない。workerd の 6 万の鎖）。
    const has = roomHas(this.document)
    const cursors = this.#cursorClaimSet()
    const maybe = (client: number) => has(client) || cursors.has(client)
    const clients = new Set<number>()
    for (const s of decoded.structs as { id?: { client: number } }[])
      if (s.id && maybe(s.id.client)) clients.add(s.id.client)
    for (const c of decoded.ds.clients.keys()) if (maybe(c)) clients.add(c)
    const store = this.store
    const found =
      clients.size > OWNER_PREFETCH_MIN ? store.kvGetMany([...clients].map((c) => `${KV_CLIENT_OWNER}${c}`)) : null
    return (client) => {
      if (!maybe(client)) return null
      if (found && clients.has(client)) return found.get(`${KV_CLIENT_OWNER}${client}`) ?? null
      return store.kvGet(`${KV_CLIENT_OWNER}${client}`)
    }
  }

  /** カーソルで覚えた番号の全部（メモリーに持つ。最初に要るときに、保存から1度読む）。 */
  #cursorClaimSet(): Set<number> {
    if (this.#cursorClaims) return this.#cursorClaims
    const out = new Set<number>()
    for (const row of this.store.kvList(KV_CURSOR_CLAIMS)) for (const c of parseClaims(row.value)) out.add(c.id)
    this.#cursorClaims = out
    return out
  }

  /**
   * 通したカーソルの番号のうち、まだ持ち主の無いものを、その人の番号として保存する（TC-9）。持ち主のある番号は変えない。
   * **役割によらず**覚える（閲覧の間に見せた番号を、後で編集の人になった本人のものにする。レビュー 1往復めの重い1）。
   * サーバー用の番号（1）と、部屋が置いたカーソルの番号は覚えない。保存に失敗しても、カーソルはそのまま通す。
   * 表を育てないため、利用者ごとに覚えた番号と最後に見えた時刻を並べ（`client-cursors:<利用者>`）、`MAX_CURSOR_CLAIMS` を
   * 越えたら、**今どの接続も使っていない・文書に無い・最後に見えてから `CURSOR_CLAIM_KEEP_MS` を過ぎた**番号だけを外す
   * （切れて、まだ送っていない編集を持つ画面の番号を外さない）。それでも `MAX_CURSOR_CLAIMS_HARD` を越えたら、古い順に外す。
   */
  #claimCursorClients(userId: string, guarded: Uint8Array): void {
    try {
      const decoder = decoding.createDecoder(guarded)
      const count = decoding.readVarUint(decoder)
      const listKey = `${KV_CURSOR_CLAIMS}${userId}`
      let list: CursorClaim[] | null = null
      let changed = false
      const now = this.now()
      for (let i = 0; i < count; i++) {
        const clientID = decoding.readVarUint(decoder)
        decoding.readVarUint(decoder)
        const json = decoding.readVarString(decoder)
        if (json === 'null' || clientID === RESERVED_ROOM_CLIENT || this.#roomCursorIds.has(clientID)) continue
        const key = `${KV_CLIENT_OWNER}${clientID}`
        const owner = this.store.kvGet(key)
        if (owner !== null && owner !== userId) continue
        list ??= parseClaims(this.store.kvGet(listKey))
        const entry = list.find((c) => c.id === clientID)
        if (owner === null) {
          this.store.kvSet(key, userId)
          if (entry) entry.at = now
          else list.push({ id: clientID, at: now })
          changed = true
        } else if (entry && now - entry.at > CURSOR_CLAIM_TOUCH_MS) {
          entry.at = now // 最後に見えた時刻（書き込みを減らすため、1日に1度だけ書く）
          changed = true
        }
      }
      if (!list || !changed) return
      const claims = list
      this.store.write(() => {
        if (claims.length > MAX_CURSOR_CLAIMS) {
          const live = new Set<number>()
          for (const c of this.getConnections<ConnState>())
            for (const id of c.state?.__ypsAwarenessIds ?? []) live.add(id)
          const drop = (c: CursorClaim) => {
            if (!clientInRoom(this.document, c.id) && this.store.kvGet(`${KV_CLIENT_OWNER}${c.id}`) === userId) {
              this.store.kvDelete(`${KV_CLIENT_OWNER}${c.id}`)
            }
          }
          claims.sort((a, b) => a.at - b.at)
          let excess = claims.length - MAX_CURSOR_CLAIMS
          const kept: CursorClaim[] = []
          for (const c of claims) {
            const stale = !live.has(c.id) && now - c.at > CURSOR_CLAIM_KEEP_MS
            if (excess > 0 && stale) {
              drop(c)
              excess--
            } else kept.push(c)
          }
          while (kept.length > MAX_CURSOR_CLAIMS_HARD) {
            const i = kept.findIndex((c) => !live.has(c.id))
            if (i < 0) break
            drop(kept.splice(i, 1)[0]!)
          }
          claims.splice(0, claims.length, ...kept)
        }
        this.store.kvSet(listKey, JSON.stringify(claims))
      })
      // メモリーの集まりは、保存した後に読み直す（取引が落ちたときに、ずれないため）。
      this.#cursorClaims = null
    } catch {
      this.#cursorClaims = null
      console.error('room: a cursor number could not be remembered')
    }
  }

  #handleAwareness(conn: Connection<ConnState>, state: Readonly<ConnState>, payload: Uint8Array): void {
    if (!state.userId) return
    // 部屋が置いたカーソル（エージェント）の番号も「他人の番号」（送り返されても、受け取らない。T3a-6）。
    const others = new Set<number>(this.#roomCursorIds)
    for (const c of this.getConnections<ConnState>()) {
      if (c.id === conn.id) continue
      for (const id of c.state?.__ypsAwarenessIds ?? []) others.add(id)
    }
    const guarded = guardAwareness(payload, {
      mine: new Set(state.__ypsAwarenessIds ?? []),
      others,
      userId: state.userId,
      userName: state.userName ?? null,
      max: this.tuning().maxCursors,
      maxStateBytes: this.tuning().maxCursorBytes,
      // 名前の出し直し（`#restampCursors`）と行き違った送信を捨てない（直しの一覧の 53）。
      knownClock: (id) => this.document.awareness.meta.get(id)?.clock,
    })
    if (!guarded) return
    awarenessProtocol.applyAwarenessUpdate(this.document.awareness, guarded, conn)
    // カーソルの番号は、画面の文書のクライアント番号と同じ。カーソルは最初の書き込みより先に全員に見えるので、カーソルの
    // 番号を、その人の番号として先に覚える（TC-9。見た番号で先に書いて、その人の最初の編集を落とさせない）。
    this.#claimCursorClients(state.userId, guarded)
    const frame = encoding.createEncoder()
    encoding.writeVarUint(frame, MESSAGE_AWARENESS)
    encoding.writeVarUint8Array(frame, guarded)
    const bytes = encoding.toUint8Array(frame)
    for (const peer of this.getConnections<ConnState>()) {
      if (peer.id !== conn.id) this.#send(peer, bytes)
    }
  }

  // ---- 権限の聞き直し、取り消し、期限 ------------------------------------------------------------

  /** 確かめが古い接続が1つでもあれば、全部の接続の権限を聞き直す。 */
  async #ensureFresh(): Promise<void> {
    let pending = this.#recheck
    if (pending) {
      do {
        await pending
        pending = this.#recheck
      } while (pending)
      return
    }
    const ttl = this.tuning().recheckMs
    const now = this.now()
    let stale = false
    for (const c of this.getConnections<ConnState>()) {
      if (now - (c.state?.checkedAt ?? 0) >= ttl) {
        stale = true
        break
      }
    }
    if (!stale) return
    await this.#queueRecheck()
  }

  #queueRecheck() {
    // A notice arriving after a D1 read started needs a new read, after the first completes.
    const previous = this.#recheck
    const current = (
      previous ? previous.catch(() => {}).then(() => this.#recheckConnections()) : this.#recheckConnections()
    ).finally(() => {
      if (this.#recheck === current) this.#recheck = null
    })
    this.#recheck = current
    return current
  }

  /** 全部の接続を、今の権限に合わせる。全員ぶんを、まとめて1回で聞く。聞けなかったら例外。 */
  async #recheckConnections(): Promise<{ closed: number; roleChanged: number }> {
    const byUser = new Map<string, Connection<ConnState>[]>()
    for (const conn of this.getConnections<ConnState>()) {
      const userId = conn.state?.userId
      if (!userId) {
        this.#close(conn, CLOSE_CODES.forbidden, 'revoked')
        continue
      }
      const list = byUser.get(userId) ?? []
      list.push(conn)
      byUser.set(userId, list)
    }
    let closed = 0
    let roleChanged = 0
    if (byUser.size > 0) {
      this.#accessQueries++
      const accesses = await this.queryAccess([...byUser.keys()])
      for (const [userId, conns] of byUser) {
        const access = accesses.get(userId) ?? null
        for (const conn of conns) {
          const result = this.#applyAccess(conn, access)
          if (result === 'closed') closed++
          if (result === 'role-changed') roleChanged++
        }
      }
    }
    await this.#scheduleAlarm()
    return { closed, roleChanged }
  }

  /**
   * 1つの接続を、今の権限に合わせる（SPEC 6.2「役割が変わったとき」）。
   *   - 権限が無い: 4403 で閉じる（つなぎ直さない）。
   *   - 役割が変わった（上げても下げても）: 4401 で閉じる。権限が残っていれば、つなぎ直して新しい役割で続ける。
   *   - 同じ: 期限と、確かめた時刻を書き直す。
   */
  #applyAccess(conn: Connection<ConnState>, access: RoomAccess | null): 'ok' | 'closed' | 'role-changed' | 'skip' {
    const state = conn.state
    if (this.#resetting || !state?.role || state.closing) return 'skip'
    if (!access) {
      this.#close(conn, CLOSE_CODES.forbidden, 'revoked')
      return 'closed'
    }
    if (access.role !== state.role) {
      this.#close(conn, CLOSE_CODES.roleChanged, 'role-changed')
      return 'role-changed'
    }
    const userName = cursorName(access.name)
    const renamed = userName !== (state.userName ?? null)
    conn.setState((prev) => ({ ...prev, expiresAt: access.expiresAt, checkedAt: this.now(), userName }))
    if (renamed) this.#restampCursors(conn, userName)
    return 'ok'
  }

  /**
   * 表示名が変わった人のカーソルを、部屋が新しい名前で出し直す（画面がカーソルを送り直すのを待たない）。
   * 画面は名前を `user.name` から読むので、聞き直し（30秒）の後に、開いている全員の札が変わる。T1-9。
   */
  #restampCursors(conn: Connection<ConnState>, userName: string | null): void {
    const userId = conn.state?.userId
    const ids = conn.state?.__ypsAwarenessIds ?? []
    if (!userId || ids.length === 0) return
    const awareness = this.document.awareness
    const entries: { clientID: number; clock: number; json: string }[] = []
    for (const clientID of ids) {
      const current = awareness.getStates().get(clientID)
      if (!current) continue
      const next = { ...current, user: userName ? { id: userId, name: userName } : { id: userId } }
      const clock = (awareness.meta.get(clientID)?.clock ?? 0) + 1
      entries.push({ clientID, clock, json: JSON.stringify(next) })
    }
    if (entries.length === 0) return
    const inner = encoding.createEncoder()
    encoding.writeVarUint(inner, entries.length)
    for (const e of entries) {
      encoding.writeVarUint(inner, e.clientID)
      encoding.writeVarUint(inner, e.clock)
      encoding.writeVarString(inner, e.json)
    }
    const update = encoding.toUint8Array(inner)
    awarenessProtocol.applyAwarenessUpdate(awareness, update, 'room')
    const frame = encoding.createEncoder()
    encoding.writeVarUint(frame, MESSAGE_AWARENESS)
    encoding.writeVarUint8Array(frame, update)
    const bytes = encoding.toUint8Array(frame)
    for (const peer of this.getConnections<ConnState>()) this.#send(peer, bytes)
  }

  /** 配信と更新を止めて、接続を閉じる。 */
  #close(conn: Connection<ConnState>, code: number, reason: ByeReason): void {
    const ids = conn.state?.__ypsAwarenessIds
    // 先に「閉じると決めた」にする。これで getConnections から外れ、閉じる途中に届いた分も捨てられる。
    conn.setState((prev) => ({ ...prev, role: null, closing: true }))
    if (ids && ids.length > 0) {
      awarenessProtocol.removeAwarenessStates(this.document.awareness, [...ids], null)
    }
    this.#tell(conn, { type: 'bye', reason, code })
    try {
      conn.close(code, reason)
    } catch {
      // もう閉じている。
    }
  }

  // ---- 本体からの知らせ（notify.ts） -------------------------------------------------------------

  /** 文書を読み込まずに処理する（休眠中の接続も対象。部屋を起こすが、保存の読み込みはしない）。 */
  async #notice(request: Request): Promise<Response> {
    let notice: RoomNotice
    try {
      const body: unknown = await request.json()
      if (!isRoomNotice(body)) return json(apiError('bad_request', 'Unknown room notice.'), 400)
      notice = body
    } catch {
      return json(apiError('bad_request', 'The room notice is not JSON.'), 400)
    }
    if (this.#resetting) return json(apiError('room_resetting', 'The room is restarting.'), 503)
    if (notice.kind === 'purged') return this.#purge()
    try {
      if (notice.kind === 'title-changed') {
        // 題は D1 が正（SPEC 5.3）。配る前に、古くなった権限を聞き直す。
        await this.#ensureFresh()
        let sent = 0
        for (const conn of this.getConnections<ConnState>()) {
          if (this.#tell(conn, { type: 'title', title: notice.title, metaRev: notice.metaRev })) sent++
        }
        return json({ ok: true, sent })
      }
      if (notice.kind === 'comments-changed') {
        // コメントの合図（T2a-8。SPEC v05 6章「コメントの配信」）: 題と同じく、配る前に古くなった権限を聞き直す
        // （役割が変わった接続は閉じて、新しい役割でつなぎ直す）。送るのは、今の役割がコメントを読める接続だけ。
        // 中身は入れない（画面は、権限を確かめる一覧の経路で読み直す）。
        await this.#ensureFresh()
        let sent = 0
        for (const conn of this.getConnections<ConnState>()) {
          const role = conn.state?.role
          if (role && canRole(role, 'comment.read') && this.#tell(conn, { type: 'comments' })) sent++
        }
        return json({ ok: true, sent })
      }
      if (notice.kind === 'questions-changed') {
        // 質問のカードの合図（T2a-10。SPEC v05 6章「質問のカード」）: コメントの合図と同じ形。送るのは、今の役割が
        // 文書を編集できる接続だけ（閲覧・コメントの人には、カードがあることも知らせない）。中身は入れない。
        await this.#ensureFresh()
        let sent = 0
        for (const conn of this.getConnections<ConnState>()) {
          const role = conn.state?.role
          if (role && canRole(role, 'content.edit') && this.#tell(conn, { type: 'questions' })) sent++
        }
        return json({ ok: true, sent })
      }
      // ごみ箱から戻った: ごみ箱の中では写さずに印を消したので、写していない変更があれば印を付け直す。
      if (notice.kind === 'restored' && this.#rearmSnapshot()) await this.#scheduleAlarm()
      // 共有・役割・所属・ごみ箱の変更は、その場で権限を聞き直す。
      this.#accessVersion++
      return json({ ok: true, ...(await this.#queueRecheck()) })
    } catch {
      // 聞けなかった。本体は、この知らせをやり直す（T1-4b）。
      console.error('room: the access check failed while handling a notice')
      return json(apiError('authz_unavailable', 'The room could not check access.', 'Send the notice again.'), 503)
    }
  }

  /**
   * 完全に消す（T1-4b）。先に部屋を止め（メッセージも新しい接続も受けない）、全部の接続を閉じ（4403: つなぎ直さない）、
   * アラームと部屋の保存を全部消す。最後に部屋を落として、メモリーの文書も捨てる。消せなかったら 503（呼ぶ側が
   * やり直す。部屋は落として、次は保存から開き直す）。
   * `deleteAll()` は SQLite の部屋の SQL と値を全部消す。アラームを消すのは互換日 2026-02-24 以降だけなので、
   * `deleteAlarm()` も呼ぶ（https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ 2026-11-25 に確かめた）。
   */
  async #purge(): Promise<Response> {
    this.#resetting = true
    this.#dropProbe()
    for (const conn of super.getConnections<ConnState>()) {
      if (!conn.state?.closing) this.#close(conn, CLOSE_CODES.forbidden, 'revoked')
    }
    let ok = true
    try {
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
    } catch {
      ok = false
      console.error('room: erasing the room storage failed')
    }
    this.#store = null
    this.#loaded = false
    // 答え（届いた）と、閉じる知らせ（4403）を届けてから落とす。消した部屋のアラームは、やり直させない
    // （やり直すと、新しい実体が空の表を作る）。
    this.#dropAfterReply(ok ? 'room purged' : 'room purge failed', { retryAlarm: false, waitMs: DROP_AFTER_REPLY_MS })
    if (!ok) return json(apiError('room_purge_failed', 'The room storage could not be erased.', 'Send it again.'), 503)
    return json({ ok: true, purged: true })
  }

  // ---- 最後に直した人（T2a-11。room/last-edit.ts） ------------------------------------------------

  #lastEdit(): LastEditRecorder {
    this.#lastEditRecorder ??= new LastEditRecorder({
      now: () => this.now(),
      sameMs: () => this.tuning().lastEditSameMs,
      switchMs: () => this.tuning().lastEditSwitchMs,
      send: async (actor, at) => {
        const statement = lastEditStatement(this.lastEditDb(), this.artifactId, actor, at)
        if (statement) await statement
      },
      kv: {
        get: (key) => this.store.kvGet(key),
        set: (key, value) => this.store.kvSet(key, value),
        delete: (key) => this.store.kvDelete(key),
      },
      waitUntil: (work) => this.ctx.waitUntil(work),
      rearm: () => this.ctx.waitUntil(this.#scheduleAlarm().catch(() => undefined)),
      writable: () => !this.#resetting && this.#drop === null,
    })
    return this.#lastEditRecorder
  }

  /** 本文を変えた主体を記録する。記録の失敗で、書き込みを止めない。 */
  #noteLastEdit(actor: EditorActor, urgent = false): void {
    if (this.#resetting) return
    try {
      this.#lastEdit().note(actor, this.now(), urgent)
    } catch {
      console.error('room: noting the last editor failed')
    }
  }

  // ---- 一覧のカードの下見（TH-2。room/preview-wake.ts） -----------------------------------------------

  #preview(): PreviewWake {
    this.#previewWake ??= new PreviewWake({
      now: () => this.now(),
      build: () => {
        const kind = this.kind
        return { rev: this.store.rev, json: kind ? previewJson(buildPreview(kind, this.document)) : null }
      },
      write: async (w) => {
        await previewUpsert(this.previewDb(), { artifactId: this.artifactId, ...w, from: 'room' })
      },
      kv: {
        get: (key) => this.store.kvGet(key),
        set: (key, value) => this.store.kvSet(key, value),
        delete: (key) => this.store.kvDelete(key),
      },
      rearm: () => this.ctx.waitUntil(this.#scheduleAlarm().catch(() => undefined)),
      writable: () => !this.#resetting && this.#drop === null,
      frozen: () => this.frozen,
    })
    return this.#previewWake
  }

  // ---- 版を写すきっかけ（差し込み口の4。中身は snapshot.ts ＝ T1-7a） -----------------------------

  #snapshotContext(): SnapshotContext {
    const store = this.store
    return {
      env: this.env,
      artifactId: this.artifactId,
      kind: this.kind,
      now: this.now(),
      rev: store.rev,
      currentRev: () => store.rev,
      damaged: store.damaged,
      rulesVersion: this.#roomRulesVersion(),
      agentQuietMs: this.tuning().agentDoneQuietMs,
      doc: this.document,
      // 版には、当たらない待ちを入れない（TC-10）。
      encodeState: () => encodeWithoutPending(this.document),
      applyRoomUpdate: (update) => this.commitRoomUpdate(update),
      kv: {
        get: (key) => store.kvGet(`${KV_SNAPSHOT_PREFIX}${key}`),
        set: (key, value) => store.kvSet(`${KV_SNAPSHOT_PREFIX}${key}`, value),
        delete: (key) => store.kvDelete(`${KV_SNAPSHOT_PREFIX}${key}`),
      },
    }
  }

  /**
   * エージェントの書き込みを当てる（TV-1）。当てる前に R1・R4 の中身を取り、本文が変わったら作業を開く・進める。
   * 版の写しの都合で、書き込みを止めない（失敗は記録だけ）。人の書き込み（主体がセッション）では何もしない。
   */
  #agentCommit(editor: EditorActor | null, commit: () => CommitOutcome): CommitOutcome {
    let prep: ReturnType<typeof beforeAgentWrite> = null
    try {
      if (editor && !this.#resetting) prep = beforeAgentWrite(this.#snapshotContext(), editor)
    } catch {
      console.error('room: preparing the agent version failed')
    }
    const outcome = commit()
    if (!editor || !outcome.ok || outcome.unchanged || this.#resetting) return outcome
    try {
      const after = afterAgentWrite(this.#snapshotContext(), editor, prep)
      if (after) {
        if (after.work) this.ctx.waitUntil(after.work)
        if (after.snapshotWake !== null) this.store.kvSet(KV_SNAPSHOT_WAKE, String(Math.floor(after.snapshotWake)))
        this.store.kvSet(KV_AGENT_WAKE, String(Math.floor(after.wake)))
        this.ctx.waitUntil(this.#scheduleAlarm().catch(() => undefined))
      }
    } catch {
      console.error('room: noting the agent work failed')
    }
    return outcome
  }

  /** 本文が変わった。版の写しに、次に起こしてほしい時刻を聞く。一覧の下見の予定も置く（TH-2）。 */
  #noteContentChanged(byPerson = false): void {
    try {
      this.#setSnapshotWake(onContentChanged(this.#snapshotContext(), byPerson), { lazy: true })
    } catch {
      // 版の写しの都合で、編集を止めない（SPEC 9.4）。
      console.error('room: the snapshot trigger failed')
    }
    if (!this.#resetting && this.tuning().previewWake) this.#preview().noteChanged()
  }

  /**
   * 修復の後・ごみ箱から戻った後（直しの一覧の 2）。写していない変更があれば、写しの予定を付け直す。
   * 付け直したら true（呼ぶ側がアラームをかける）。
   */
  #rearmSnapshot(): boolean {
    try {
      const at = onRoomReopened(this.#snapshotContext())
      if (at === null) return false
      this.store.kvSet(KV_SNAPSHOT_WAKE, String(Math.floor(at)))
      return true
    } catch {
      console.error('room: re-arming the snapshot failed')
      return false
    }
  }

  /**
   * 写しの予定を書く。`lazy`（本文の変更のたび）では、予定が `SNAPSHOT_WAKE_SLACK_MS`（30秒）以上遅くなる
   * ときだけ書き直す（打鍵ごとに部屋の SQLite とアラームを書かない。直しの一覧の 30）。早くなるとき・消すときは
   * いつも書く。書き直さなかった分、写しは最大30秒早く起きる（最後の変更から4分30秒〜5分）。
   */
  #setSnapshotWake(at: number | null, options: { lazy?: boolean } = {}): void {
    const store = this.store
    const before = store.kvGet(KV_SNAPSHOT_WAKE)
    const after = at === null ? null : String(Math.floor(at))
    if (before === after) return
    if (options.lazy && before !== null && after !== null) {
      const delay = Number(after) - Number(before)
      if (delay > 0 && delay < SNAPSHOT_WAKE_SLACK_MS) return
    }
    if (after === null) store.kvDelete(KV_SNAPSHOT_WAKE)
    else store.kvSet(KV_SNAPSHOT_WAKE, after)
    this.ctx.waitUntil(this.#scheduleAlarm())
  }

  async #snapshotRequest(request: Request): Promise<Response> {
    let body: SnapshotRequest
    try {
      body = (await request.json()) as SnapshotRequest
    } catch {
      return json({ ok: false, reason: 'bad_request' })
    }
    if (this.#resetting) return json(apiError('room_resetting', 'The room is restarting.'), 503)
    // 版を写すには、今の中身が要る。先に、保存してある中身を読み込む。
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      console.error('room: loading the stored content failed')
      return json(apiError('room_unavailable', 'The room could not be opened.'), 503)
    }
    // 読み込みを待つ間に、立て直しが始まったかもしれない（汚れた文書を写さない）。
    if (this.#resetting) return json(apiError('room_resetting', 'The room is restarting.'), 503)
    const revBefore = this.store.rev
    const result = await takeSnapshot(this.#snapshotContext(), body)
    // 復元で本文が変わった（送り直しの答えでは変わらない）: 頼んだ人を、最後に直した人にする（T2a-11）。
    if (result.ok && body.trigger === 'restore' && !this.#resetting && this.store.rev > revBefore) {
      const editor = asEditor(body.actor)
      if (editor) this.#noteLastEdit(editor, true)
    }
    this.#sweepSnapshotMarks()
    return json(result)
  }

  /** 期限の切れた頼みの印（snapshot.ts が覚えた「印 → 版の番号」）を消す。 */
  #sweepSnapshotMarks(): void {
    try {
      const store = this.store
      const now = this.now()
      const prefix = `${KV_SNAPSHOT_PREFIX}${SNAPSHOT_MARK_PREFIX}`
      for (const { key, value } of store.kvList(prefix)) {
        if (!(Number(value.split(':')[2]) > now)) store.kvDelete(key)
      }
    } catch {
      console.error('room: sweeping old snapshot marks failed')
    }
  }

  // ---- 壊れた記録: 管理者への知らせと、修復（repair.ts） ----------------------------------------------

  /** 「復元が不完全」を、組織の管理者に知らせ、監査に残す。同じ壊れ方は1度だけ。失敗したら、次に起きたときにもう一度。 */
  async #reportDamage(): Promise<void> {
    const store = this.store
    const mark = store.badSeqs.join(',')
    if (store.kvGet(KV_DAMAGE_REPORTED) === mark) return
    try {
      const stats = store.stats()
      await reportDamage(
        this.adminDb(),
        this.artifactId,
        { skipped: stats.skippedOnLoad, rows: stats.rows },
        this.now(),
      )
      store.kvSet(KV_DAMAGE_REPORTED, mark)
    } catch {
      console.error('room: reporting the damaged log to the administrators failed; it will be retried on the next load')
    }
  }

  /**
   * 点検と修復（本体の `POST /api/admin/artifacts/:id/room/repair` だけが呼ぶ。管理者の確かめは本体）。
   * **部屋の文書を読み込まない**（ふつうの起動に頼らない）。書き換えたら、部屋を保存から立て直す。
   */
  async #repair(request: Request): Promise<Response> {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json(apiError('bad_request', 'The repair request is not JSON.'), 400)
    }
    if (!isRepairRequest(body)) return json(apiError('bad_request', 'Unknown repair request.'), 400)
    if (this.#resetting) return json(apiError('room_resetting', 'The room is restarting.'), 503)
    // 書き換えを始める直前（点検と同意の確かめが通った後）に、部屋を止める（書き込みも新しい接続も受けない）。
    // 止めたら、結果にかかわらず、保存から立て直す。
    let begun = false
    try {
      const outcome = await repairRoomLog(
        {
          storage: this.ctx.storage as RoomStorage,
          quarantine: this.quarantineBucket(),
          artifactId: this.artifactId,
          now: this.now(),
          chunkBytes: this.tuning().chunkBytes,
          begin: () => {
            begun = true
            this.#resetting = true
            this.#dropProbe()
          },
        },
        body,
      )
      // 修復した: 壊れていた間は写さなかったので、写していない変更があれば印を付け直す（立て直した後に写す）。
      if (outcome.ok && outcome.mode !== 'check' && this.#rearmSnapshot()) await this.#scheduleAlarm()
      return json(outcome, outcome.ok ? 200 : outcome.status)
    } catch {
      console.error('room: the repair failed')
      return json(apiError('repair_failed', 'The room could not be checked.', 'Try again in a moment.'), 503)
    } finally {
      if (begun) {
        this.#resetting = false
        this.#resetFromStorage()
      }
    }
  }

  // ---- 「軽くする」（世代替え。TC-2。SPEC v07 6.5、v06 R14。種類ごとの所は compact.ts） ---------------------------

  /**
   * 構造が 8 割を越えていたら、自動で軽くする予定を置く（`#commit` の終わりで呼ぶ）。人が打っている最中は避ける（最後の人の
   * 書き込みから `compactQuietMs`）。前に軽くした後、構造が十分に増えていなければ置かない（中身そのものが大きい部屋で、軽くし
   * 続けない）。写した中身が合わずにやめた後は、しばらく置かない。
   */
  #considerCompact(): void {
    try {
      if (!isCompactKind(this.kind) || this.#resetting || this.frozen || this.#compacting) return
      const store = this.store
      if (store.kvGet(KV_COMPACT_WAKE) !== null) return
      if (!this.#compactWanted()) return
      const now = this.now()
      if (store.kvGet(KV_COMPACT_DUE) === null) store.kvSet(KV_COMPACT_DUE, String(now))
      store.kvSet(KV_COMPACT_WAKE, String(Math.max(now, this.#lastPersonWrite) + this.tuning().compactQuietMs))
      this.ctx.waitUntil(this.#scheduleAlarm().catch(() => undefined))
    } catch {
      console.error('room: planning the compaction failed')
    }
  }

  /** 自動で軽くしてよい構造の数か（8 割以上・前に軽くした後から十分に増えた・やめた後の待ちが過ぎた）。 */
  #compactWanted(): boolean {
    const t = this.tuning()
    const structs = countStructs(this.document)
    if (structs < t.maxStructs * CAPACITY_NEAR_SHARE) return false
    const last = this.#lastCompact()
    if (last && structs < last.structsAfter + t.maxStructs * t.compactRegrowShare) return false
    const failed = Number(this.store.kvGet(KV_COMPACT_FAILED))
    if (failed > 0 && this.now() - failed < t.compactRetryMs) return false
    return true
  }

  #lastCompact(): CompactRecord | null {
    const raw = this.store.kvGet(KV_COMPACT_LAST)
    if (raw === null) return null
    try {
      return JSON.parse(raw) as CompactRecord
    } catch {
      return null
    }
  }

  /** 自動で軽くするアラーム。人が打ち続けていれば、待つ（`compactMaxWaitMs` まで。いっぱいなら待たない）。 */
  async #compactAlarm(): Promise<void> {
    const store = this.store
    store.kvDelete(KV_COMPACT_WAKE)
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      return
    }
    if (this.#resetting || !isCompactKind(this.kind) || this.frozen) return
    if (!this.#compactWanted()) {
      store.kvDelete(KV_COMPACT_DUE)
      return
    }
    const t = this.tuning()
    const now = this.now()
    const due = Number(store.kvGet(KV_COMPACT_DUE)) || now
    const quietAt = this.#lastPersonWrite + t.compactQuietMs
    const full = countStructs(this.document) >= t.maxStructs
    if (now < quietAt && now - due < t.compactMaxWaitMs && !full) {
      store.kvSet(KV_COMPACT_WAKE, String(Math.min(quietAt, due + t.compactMaxWaitMs)))
      return
    }
    const result = await this.#compactNow('auto', SYSTEM_ACTOR)
    if (!result.ok && result.reason !== 'resetting' && !this.#resetting) {
      console.error(`room: the automatic compaction did not run (${result.reason})`)
    }
  }

  /**
   * 軽くする（共通の芯）。順番は「版を1つ写す → 今の中身だけの文書を作り、同じ中身かを確かめる → 1つの取引で記録を入れ替え、
   * 世代を進める → つながっている画面を 4409 で閉じる → 答えの後に部屋を落とす（保存から開き直す）」。
   * 写した後から入れ替えまでは、待ちをはさまない（その間に届いた書き込みは無い）。入れ替えを決めた後に届いた書き込みは、
   * `#resetting` で捨てる（画面が、新しい世代に当て直す）。改訂番号・単位ごとの番号・冪等の印は、部屋の保存に残す。
   */
  async #compactNow(
    by: CompactRecord['by'],
    actor: ActorColumns,
  ): Promise<
    | { ok: true; record: CompactRecord }
    | {
        ok: false
        reason: 'kind' | 'resetting' | 'frozen' | 'busy' | 'snapshot-failed' | 'empty' | 'mismatch' | 'save-failed'
      }
  > {
    const kind = this.kind
    if (!isCompactKind(kind)) return { ok: false, reason: 'kind' }
    if (this.#resetting) return { ok: false, reason: 'resetting' }
    if (this.frozen) return { ok: false, reason: 'frozen' }
    if (this.#compacting) return { ok: false, reason: 'busy' }
    this.#compacting = true
    try {
      // 1. 入れ替えの前の版（まだ版になっていない変更があるときだけ写す。無ければ、今の最新の版が同じ中身）。
      const saved = await takeSnapshot(this.#snapshotContext(), { trigger: 'manual', actor, onlyIfChanged: true })
      if (this.#resetting) return { ok: false, reason: 'resetting' }
      if (!saved.ok) return { ok: false, reason: 'snapshot-failed' }
      const versionNo = 'versionNo' in saved ? saved.versionNo : this.#latestVersionNo()
      if (this.frozen) return { ok: false, reason: 'frozen' }
      // 2. 今の中身だけの文書（ここから下は await をはさまない）。
      const store = this.store
      const structsBefore = countStructs(this.document)
      const built = compactedUpdate(kind, this.document)
      if (!built.ok) {
        if (built.reason === 'mismatch') {
          console.error('room: the compacted copy did not match the current content; nothing was changed')
          store.kvSet(KV_COMPACT_FAILED, String(this.now()))
        }
        store.kvDelete(KV_COMPACT_DUE)
        return { ok: false, reason: built.reason }
      }
      // 部屋の検査を、空の文書に当てる形で通す（複製の始まりと同じ。通らなければ入れ替えない）。
      if (!this.#freshPassesRules(built.update)) {
        console.error('room: the compacted copy did not pass the content rules; nothing was changed')
        store.kvSet(KV_COMPACT_FAILED, String(this.now()))
        store.kvDelete(KV_COMPACT_DUE)
        return { ok: false, reason: 'mismatch' }
      }
      // 3. 入れ替え（1つの取引）。
      const generation = this.generation + 1
      const sv = encodeSv(this.document)
      const oldSv = Y.decodeStateVector(Y.encodeStateVector(this.document))
      const record: CompactRecord = {
        generation,
        at: this.now(),
        by,
        structsBefore,
        structsAfter: built.structsAfter,
        rev: store.rev,
        versionNo,
      }
      this.#resetting = true
      this.#dropProbe()
      this.#dropSession()
      let replaced = false
      try {
        replaced = store.replaceLog(built.update, () => {
          store.kvSet(KV_GENERATION, String(generation))
          store.kvSet(KV_GENERATION_SV, JSON.stringify({ from: generation - 1, sv }))
          store.kvSet(KV_COMPACT_LAST, JSON.stringify(record))
          // ここまでの版は、前の世代の文書の版（版に戻すとき、取り消しではなく中身で戻す。slides/content.ts）。
          if (versionNo !== null) store.kvSet(`${KV_SNAPSHOT_PREFIX}${KV_COMPACT_BOUNDARY}`, String(versionNo))
          store.kvDelete(KV_COMPACT_WAKE)
          store.kvDelete(KV_COMPACT_DUE)
          store.kvDelete(KV_COMPACT_FAILED)
          // 前の世代の記録の位置を指す印は、新しい世代では意味が無い（保留の印、文字を救う表）。
          for (const { key } of store.kvList(KV_HOLD)) store.kvDelete(key)
          for (const table of ['rescue_char', 'rescue_text', 'rescue_done', 'rescue_noted', 'rescue_meta'])
            store.clearTableIfExists(table)
        })
      } catch {
        console.error('room: replacing the log for the compaction failed; nothing was changed')
      }
      if (!replaced) {
        this.#resetting = false
        return { ok: false, reason: 'save-failed' }
      }
      // 読むだけの読み取りの控え（TS-8）は、前の世代の文書のもの。改訂番号は続くが、持ち越さない（次の読み取りが探し直す）。
      this.#sheetReadHints = null
      // 4. つながっている画面に、新しい世代と「どこまで受け取っていたか」を知らせて閉じる。
      for (const conn of super.getConnections<ConnState>()) {
        if (conn.state?.closing) continue
        const ids = conn.state?.__ypsAwarenessIds ?? []
        const client = ids.length === 1 ? ids[0] : undefined
        conn.setState((prev) => ({ ...prev, role: null, closing: true }))
        if (ids.length > 0) awarenessProtocol.removeAwarenessStates(this.document.awareness, [...ids], null)
        this.#tell(
          conn,
          client === undefined
            ? { type: 'generation', generation }
            : { type: 'generation', generation, client, received: oldSv.get(client) ?? 0 },
        )
        this.#tell(conn, { type: 'bye', reason: 'generation', code: CLOSE_CODES.generation })
        try {
          conn.close(CLOSE_CODES.generation, 'generation')
        } catch {
          // もう閉じている。
        }
      }
      console.log(
        `room: compacted (${by}) to generation ${generation}: structs ${structsBefore} -> ${built.structsAfter}`,
      )
      this.#dropAfterReply('room compacted', { afterSync: true, retryAlarm: true })
      return { ok: true, record }
    } finally {
      this.#compacting = false
    }
  }

  /** 今の最新の版の番号（写す変更が無かったとき、入れ替えの前の版として答える）。読めなければ null。 */
  #latestVersionNo(): number | null {
    try {
      const v = Number(this.store.kvGet(`${KV_SNAPSHOT_PREFIX}version`))
      return Number.isSafeInteger(v) && v > 0 ? v : null
    } catch {
      return null
    }
  }

  /** 新しい世代の文書が、空の文書に部屋の検査を当てて通るか（形・上限・当てた後の確かめ）。 */
  #freshPassesRules(update: Uint8Array): boolean {
    const empty = new Doc({ gc: this.document.gc })
    try {
      const decoded = decodeUpdate(update)
      const verdict = this.contentRules(this.kind).check({ update, decoded, doc: empty, source: 'room' })
      if (verdict.verdict === 'reject') return false
      applyUpdate(empty, update)
      if (countStructs(empty) > this.tuning().maxStructs) return false
      if (verdict.probeCheck && verdict.probeCheck(empty) !== null) return false
      return true
    } catch {
      return false
    } finally {
      empty.destroy()
    }
  }

  /**
   * 編集の人の「軽くする」（本体の `POST /api/artifacts/:id/compact` だけが呼ぶ）。頼んだ人の今の権限を聞き（編集できる役割だけ）、
   * 続けて頼む間（`compactMinIntervalMs`）を見てから軽くする。答えは、新しい世代と、構造の数の前後と、入れ替えの前の版。
   */
  async #compactRequest(request: Request): Promise<Response> {
    if (this.#resetting)
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    const userId = request.headers.get(ROOM_HEADER.user)
    const kind = request.headers.get(ROOM_HEADER.kind)
    if (!userId || !isArtifactKind(kind))
      return json(apiError('bad_request', 'The room request is not well formed.'), 400)
    let access: RoomAccess | null
    try {
      this.#accessQueries++
      access = (await this.queryAccess([userId])).get(userId) ?? null
    } catch {
      return json(apiError('authz_unavailable', 'We could not check your access.', 'Try again in a moment.'), 503)
    }
    if (!access || (access.expiresAt !== null && access.expiresAt <= this.now()))
      return json(apiError('not_found', 'There is nothing at this address.'), 404)
    if (!canRole(access.role, 'content.edit'))
      return json(apiError('forbidden', 'Only people who can edit can do this.'), 403)
    if (this.#resetting)
      return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
    if (this.kind === null) this.store.kvSet(KV_KIND, kind)
    if (!isCompactKind(this.kind))
      return json(apiError('compact_not_supported', 'This kind of artifact cannot be compacted.'), 409)
    try {
      await this.__unsafe_ensureInitialized()
    } catch {
      return json(apiError('room_unavailable', 'The room could not be opened.', 'Try again in a moment.'), 503)
    }
    const last = this.#lastCompact()
    if (last && this.now() - last.at < this.tuning().compactMinIntervalMs) {
      return json(apiError('compact_too_soon', 'This was compacted a moment ago.', 'Try again in a minute.'), 429)
    }
    const result = await this.#compactNow('person', {
      actorVia: 'session',
      actorUserId: userId,
      actorCredentialId: null,
      requestedBy: null,
    })
    if (result.ok) {
      const r = result.record
      return json({
        ok: true,
        generation: r.generation,
        structsBefore: r.structsBefore,
        structsAfter: r.structsAfter,
        rev: r.rev,
        versionNo: r.versionNo,
      })
    }
    switch (result.reason) {
      case 'frozen':
        return json(apiError('frozen', 'Editing is paused for this artifact.'), 409)
      case 'empty':
        return json(apiError('compact_nothing', 'There is nothing to compact yet.'), 409)
      case 'busy':
      case 'resetting':
        return json(apiError('room_resetting', 'The room is restarting.', 'Try again in a moment.'), 503)
      case 'mismatch':
        return json(apiError('compact_failed', 'This could not be compacted. Nothing was changed.'), 500)
      default:
        return json(apiError('compact_failed', 'This could not be compacted. Nothing was changed.', 'Try again.'), 503)
    }
  }

  // ---- アラーム（期限の見張りと、版の写しで、1つを分け合う） ----------------------------------------

  /** いちばん早い用事に、アラームをかける（タイマーではないので、休眠を妨げない）。 */
  async #scheduleAlarm(): Promise<void> {
    // 落とす用意の間は、かけない・消さない（落とすアラームを守る。TF-10 のレビュー）。前から走っていた仕事（権限の聞き直しの
    // 後など）が「予定なし」で消すと、部屋は落ちずに 503 のまま残る。予定は、落ちた後の新しい実体がかけ直す。
    if (this.#resetting || this.#drop) return
    let earliest = Number.POSITIVE_INFINITY
    for (const conn of this.getConnections<ConnState>()) {
      const exp = conn.state?.expiresAt
      if (exp != null && exp < earliest) earliest = exp + ALARM_SLACK_MS
    }
    const wake = Number(this.store.kvGet(KV_SNAPSHOT_WAKE))
    if (Number.isFinite(wake) && wake > 0 && wake < earliest) earliest = wake
    const lastEditWake = Number(this.store.kvGet(KV_LAST_EDIT_WAKE))
    if (Number.isFinite(lastEditWake) && lastEditWake > 0 && lastEditWake < earliest) earliest = lastEditWake
    const compactWake = Number(this.store.kvGet(KV_COMPACT_WAKE))
    if (Number.isFinite(compactWake) && compactWake > 0 && compactWake < earliest) earliest = compactWake
    const previewWake = Number(this.store.kvGet(KV_PREVIEW_WAKE))
    if (Number.isFinite(previewWake) && previewWake > 0 && previewWake < earliest) earliest = previewWake
    const agentWake = Number(this.store.kvGet(KV_AGENT_WAKE))
    if (Number.isFinite(agentWake) && agentWake > 0 && agentWake < earliest) earliest = agentWake
    if (earliest === Number.POSITIVE_INFINITY) {
      await this.ctx.storage.deleteAlarm()
    } else {
      await this.ctx.storage.setAlarm(Math.max(earliest, this.now()))
    }
  }

  /**
   * アラームの入口。落とすと決めていたら、ここで落とす（`#dropAfterReply`。答えは、もう前の出来事で出ている）。
   * 消した部屋に、遅れてアラームが届いたとき（落とす前に実体が入れ替わった）は、何もしない（表を作らない）。
   */
  async alarm(): Promise<void> {
    const drop = this.#drop
    if (drop) {
      // 落とす時刻より早く鳴った（かけ直しのアラームに上書きされた、など）。答えが出きる前に落とさない（TF-10）。
      if (this.now() < drop.at) {
        await this.ctx.storage.setAlarm(drop.at)
        return
      }
      this.ctx.abort(drop.reason, { retryAlarm: drop.retryAlarm })
      return
    }
    // 落とす用意の途中（保存の確定とアラームを待っている）。読み込みも、表を作ることもしない。
    // このアラームを使い切ると、落とす用意が「アラームをかけた」より前で止まっていた場合に、部屋が落ちずに
    // 503（room_resetting）のまま残りうるので、少し後にかけ直してから返す（直し G のレビューの軽い点）。
    if (this.#resetting) {
      const now = this.now()
      this.#rearmSince ??= now
      if (now - this.#rearmSince > DROP_REARM_LIMIT_MS) {
        // 落とす用意が終わらないまま長く続いた。部屋を起こし続けないよう、その場で落とす（やり直しは残す）。
        this.ctx.abort('room reset did not finish', { retryAlarm: true })
        return
      }
      await this.ctx.storage.setAlarm(now + DROP_REARM_MS)
      return
    }
    this.#rearmSince = null
    if (!this.#hasRoomTables()) return
    await super.alarm()
  }

  /** 部屋の表があるか（表を作らずに見る）。無ければ、接続も予定も無い（どちらも表に書いてから始まる）。 */
  #hasRoomTables(): boolean {
    const rows = this.ctx.storage.sql
      .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_kv'")
      .toArray()
    return rows.length > 0
  }

  async onAlarm(): Promise<void> {
    if (this.#resetting) return
    // 1. 期限: 期限の来た接続の人を聞き直して、今の権限に合わせる（弱い役割が残っていれば 4401、何も無ければ
    //    4403）。聞けなかったら、期限どおりに閉じる（4401。つなぎ直しで、今の権限が分かる）。
    const now = this.now()
    const due: Connection<ConnState>[] = []
    for (const conn of super.getConnections<ConnState>()) {
      const state = conn.state
      if (!state?.closing && state?.expiresAt != null && state.expiresAt <= now) due.push(conn)
    }
    if (due.length > 0) {
      const userIds = [...new Set(due.map((c) => c.state?.userId).filter((id): id is string => !!id))]
      try {
        this.#accessQueries++
        const accesses = await this.queryAccess(userIds)
        for (const conn of due) this.#applyAccess(conn, accesses.get(conn.state?.userId ?? '') ?? null)
      } catch {
        console.error('room: the access check failed in the alarm; closing expired connections')
        for (const conn of due) this.#closeExpired(conn)
      }
    }
    if (this.#resetting) return
    // 出来事の送り口に残っている分を、もう一度送る（T2a-3）。
    if (this.#eventsMaybe) await this.#sendDocEvents()
    if (this.#resetting) return
    // 最後に直した人の、後追い・送れなかった記録（T2a-11）。時刻が来ていれば送る。
    await this.#lastEdit().onAlarm()
    if (this.#resetting) return
    // 一覧のカードの下見（TH-2）。時刻が来ていれば作って書く。下見の都合で、ほかの用事を止めない。
    try {
      await this.#preview().onAlarm()
    } catch {
      console.error('room: the list preview alarm failed')
    }
    if (this.#resetting) return
    // 自動の「軽くする」（TC-2）。軽くしたら、部屋は落ちる（次の予定は、開き直した部屋が決め直す）。
    const compactWake = Number(this.store.kvGet(KV_COMPACT_WAKE))
    if (Number.isFinite(compactWake) && compactWake > 0 && compactWake <= this.now()) {
      await this.#compactAlarm()
      if (this.#resetting) return
    }
    // 2. エージェントの作業の版（TV-1）。自動の写しより先に（同じ時に来たら、エージェントの札の版にする）。
    const agentWake = Number(this.store.kvGet(KV_AGENT_WAKE))
    if (Number.isFinite(agentWake) && agentWake > 0 && agentWake <= this.now()) {
      let next: number | null
      try {
        next = await onAgentAlarm(this.#snapshotContext())
      } catch {
        console.error('room: the agent version alarm failed; it will run again')
        next = this.now() + SNAPSHOT_RETRY_MS
      }
      if (this.#resetting) return
      if (next === null) this.store.kvDelete(KV_AGENT_WAKE)
      else this.store.kvSet(KV_AGENT_WAKE, String(Math.floor(next)))
    }
    // 3. 版の写し。
    const wake = Number(this.store.kvGet(KV_SNAPSHOT_WAKE))
    if (Number.isFinite(wake) && wake > 0 && wake <= this.now()) {
      let next: number | null
      try {
        next = await onSnapshotAlarm(this.#snapshotContext())
      } catch {
        // 写しの保存に失敗した。あとで、もう一度（SPEC 9.4）。編集は続けられる。
        console.error('room: the snapshot alarm failed; it will run again')
        next = this.now() + SNAPSHOT_RETRY_MS
      }
      // 写している間に、立て直し・完全削除が始まった（直しG）。保存に触らない（消した部屋に表を作らない）。
      // 落とすアラームも上書きしない。次の予定は、落とした後の新しい実体が決め直す。
      if (this.#resetting) return
      if (next === null) this.store.kvDelete(KV_SNAPSHOT_WAKE)
      else this.store.kvSet(KV_SNAPSHOT_WAKE, String(Math.floor(next)))
    }
    await this.#scheduleAlarm()
  }

  // ---- 中を見る（テストと計測。本体の入口からは届かない） -------------------------------------------

  protected async inspect(): Promise<RoomInspection> {
    const store = this.store
    return {
      connections: [...this.getConnections<ConnState>()].map((c) => ({
        userId: c.state?.userId,
        role: c.state?.role,
        rulesOk: c.state?.rulesOk,
      })),
      kind: this.kind,
      rejectedWrites: this.#rejectedWrites,
      accessQueries: this.#accessQueries,
      docBytes: encodeStateAsUpdate(this.document).byteLength,
      hasPending: this.document.store.pendingStructs !== null,
      pendingBytes: pendingBytes(pendingRefs(this.document)),
      alarm: await this.ctx.storage.getAlarm(),
      usedTickets: store.usedTicketCount(),
      holds: this.#holds(),
      frozen: this.frozen,
      loaded: this.#loaded,
      probing: this.#probe !== null,
      store: store.stats(),
      docOps: this.#session
        ? {
            blockVersions: store.blockVersions().length,
            rescueRows: this.#rescueStore?.counts() ?? null,
            rescueRanges: this.#session.rescuer.ranges,
            rescueRowsWritten: this.#rescueStore?.stats.rowsWritten ?? 0,
            rescueUpdates: this.#session.rescueCounts.updates,
            rescueNotInsertOnly: this.#session.rescueCounts.notInsertOnly,
            eventsQueued: store.kvList(KV_DOC_EVENT).length,
          }
        : null,
    }
  }
}
