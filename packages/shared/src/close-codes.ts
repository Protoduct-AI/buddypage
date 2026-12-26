// 部屋（WebSocket）と画面の約束（SPEC 6.2、9.4）。サーバー（packages/api/src/room）と画面
// （packages/web/src/lib/room-provider.ts）が、同じ定義を使う。T1-4a が持つ。
//
// 1. 閉じるコードと、受けた画面の動き
// 2. 部屋から画面への知らせ（文字のメッセージ）
// 3. 決まりの版（中身の形と検査の版）と、段1の文書の欄の名前

import type { ArtifactKind, ArtifactRole } from './roles'

// ---------------------------------------------------------------------------------------------
// 1. 閉じるコード
// ---------------------------------------------------------------------------------------------

export const CLOSE_CODES = {
  /** 役割が変わった。画面は、手元の文書を捨てて、つなぎ直す。 */
  roleChanged: 4401,
  /** 権限が無くなった。つなぎ直さない。 */
  forbidden: 4403,
  /** 保存に失敗。手元の編集を捨てずに、間を空けてつなぎ直す。 */
  saveFailed: 4500,
  /** 権限を聞けなかった。手元の編集を捨てずに、間を空けてつなぎ直す。 */
  authzUnavailable: 4503,
  /** 大きすぎ（WebSocket の標準のコード）。 */
  tooLarge: 1009,
  /**
   * 部屋が「軽くする」（世代替え。TC-2）で文書を入れ替えた。画面が名乗った世代は古い。画面は、手元の文書を新しい世代の
   * 文書に取り替え、まだ部屋が受け取っていない自分の変更を、種類ごとの単位（セル・要素）で当て直す。
   */
  generation: 4409,
} as const

/**
 * 回数の上限（TY-2。SPEC_room_writes_v02 9.1）で、`rate` を知らない接続を閉じるときのコード。古い画面が「手元の編集を捨てずに、
 * 間を空けてつなぎ直す」（`keep-and-retry`）と読む 4503 を使う（理由は `bye` の `rate` で分ける）。
 */
export const RATE_CLOSE_CODE = CLOSE_CODES.authzUnavailable
export type CloseCode = (typeof CLOSE_CODES)[keyof typeof CLOSE_CODES]

/**
 * 閉じるコードを受けた画面の動き（SPEC 6.2「閉じるコードと画面の動き」）。
 * - `discard-and-reconnect`: 手元の文書を捨てて、つなぎ直す（4401）。
 * - `stop`: つなぎ直さない（4403）。
 * - `keep-and-retry`: 手元の編集を**捨てずに**、間を空けてつなぎ直す（4500、4503）。
 * - `too-large`: 送ったものが大きすぎた（1009）。同じものを送り直すと、また閉じられるので、つなぎ直さない。
 * - `retry`: そのほか（回線が切れた、部屋が立て直した）。手元の編集を持ったまま、つなぎ直す。
 * - `rebase`: 部屋の世代が替わった（4409。TC-2）。手元の文書を新しい世代に取り替え、未送信の変更を当て直す。
 */
export type CloseAction = 'discard-and-reconnect' | 'stop' | 'keep-and-retry' | 'too-large' | 'retry' | 'rebase'

export function closeAction(code: number | undefined): CloseAction {
  switch (code) {
    case CLOSE_CODES.roleChanged:
      return 'discard-and-reconnect'
    case CLOSE_CODES.forbidden:
      return 'stop'
    case CLOSE_CODES.saveFailed:
    case CLOSE_CODES.authzUnavailable:
      return 'keep-and-retry'
    case CLOSE_CODES.tooLarge:
      return 'too-large'
    case CLOSE_CODES.generation:
      return 'rebase'
    default:
      return 'retry'
  }
}

// ---------------------------------------------------------------------------------------------
// 2. 部屋から画面への知らせ（y-partyserver の文字のメッセージ。中身は JSON）
// ---------------------------------------------------------------------------------------------

/**
 * 書き込みを断った理由。
 * - `read-only`: 閲覧・コメントの役割。
 * - `rules-mismatch`: 画面の決まりの版が、部屋と違う。
 * - `malformed`: 形が読めない。
 * - `content`: 中身の検査で断った（許していない種類の値、ボードへの書き込み）。
 * - `too-large`: 文書の上限を超える。
 * - `too-many-parts`: 当てると、文書の構造の数の上限を超える。
 * - `frozen`: 部屋が編集を止めている（壊れた記録が見つかった）。
 * - `rate`: 利用者ごとの更新の回数の上限を越えた（TY-2）。手元は捨てない。`retryAfterMs` の後に、受け取られていない分を
 *   まとめて送り直す。
 */
export const WRITE_REJECT_REASONS = [
  'read-only',
  'rules-mismatch',
  'malformed',
  'content',
  'too-large',
  'too-many-parts',
  'frozen',
  'rate',
] as const
export type WriteRejectReason = (typeof WRITE_REJECT_REASONS)[number]

/**
 * `write-rejected` を受けた画面の動き。`frozen` と `rules-mismatch` は、編集を止めるだけ。`rate`（TY-2）は、手元を捨てずに、
 * 言われた時間だけ送るのを止めてから、受け取られていない分をまとめて送り直す。ほかは、手元の文書を捨てて取り直す。
 */
export function rejectAction(reason: WriteRejectReason): 'discard-and-reconnect' | 'stop-editing' | 'wait-and-resend' {
  if (reason === 'rate') return 'wait-and-resend'
  return reason === 'frozen' || reason === 'rules-mismatch' ? 'stop-editing' : 'discard-and-reconnect'
}

/** `rate` の断りで部屋が言える、次に送ってよいまでの上限（ミリ秒。TY-2）。これより長い値・形の合わない値は落とす。 */
export const RATE_RETRY_MAX_MS = 60_000

/** 接続を閉じる前に、部屋が送る理由。 */
export const BYE_REASONS = [
  'role-changed',
  'revoked',
  'expired',
  'save-failed',
  'authz-unavailable',
  'too-large',
  'resetting',
  'invalid-update',
  /** 確かめが済んでいない保留が、部屋の上限に達した（T2a-2）。手元の編集は捨てずに、間を空けてつなぎ直す（4500）。 */
  'holds-full',
  /** 部屋の世代が替わった（TC-2。4409）。 */
  'generation',
  /** 更新の回数の上限を越えた、`rate` を知らない接続（TY-2。4503。手元は捨てずに、間を空けてつなぎ直す）。 */
  'rate',
] as const
export type ByeReason = (typeof BYE_REASONS)[number]

/**
 * 部屋の構造の数の段（SPEC v06 R14 の (5)。T3a-6 で画面に出す）。`ok` は 8 割より下、`near` は 8 割から、`full` は上限に
 * 達した（それ以上の書き込みは `too-many-parts` で断る）。文書にもボードにも同じ上限（`LIMITS.docStructs`）が掛かる。
 */
export const ROOM_CAPACITY_LEVELS = ['ok', 'near', 'full'] as const
export type RoomCapacityLevel = (typeof ROOM_CAPACITY_LEVELS)[number]
/** `near` になる割合。部屋の読む口（`capacity.level`）と、画面への知らせで同じ値を使う。 */
export const CAPACITY_NEAR_SHARE = 0.8

/** 構造の数から段を決める（部屋の読む口と、画面への知らせで同じ計算）。 */
export function capacityLevelOf(structs: number, limit: number): RoomCapacityLevel {
  return structs >= limit ? 'full' : structs >= limit * CAPACITY_NEAR_SHARE ? 'near' : 'ok'
}

/**
 * この書き込みの断りは、「いっぱい」の断りか（それ以上書けない。画面は「複製して続ける」を案内する）。構造の数の上限
 * （`too-many-parts`）、文書の大きさの上限（`too-large`）、ボードの要素の数の上限（`content` の `board.too-many-elements`）。
 */
export function isFullRejection(reason: WriteRejectReason, detail?: string): boolean {
  return reason === 'too-many-parts' || reason === 'too-large' || detail === 'board.too-many-elements'
}

export type RoomMessage =
  /** つないだ直後に1通。役割は、部屋が今の権限を聞いた結果（接続券には入っていない）。 */
  | {
      type: 'hello'
      role: ArtifactRole
      /** 本文を書いてよいか（役割・決まりの版・部屋の状態を合わせた答え）。 */
      canEdit: boolean
      kind: ArtifactKind
      /** 部屋の決まりの版。 */
      rulesVersion: number
      /** 画面の決まりの版が、部屋と同じか。違えば、画面は編集を止めて、読み込み直しを促す。 */
      rulesOk: boolean
      /** 部屋が編集を止めているか。 */
      frozen: boolean
      /** 今の改訂番号。 */
      rev: number
      /**
       * 部屋の世代（TC-2。「軽くする」のたびに 1 進む。0 から）。画面は、次につなぐ時に、この世代を名乗る（古い世代の
       * 同期は、部屋が断る）。前の版の部屋は送らない（無ければ 0）。
       */
      generation?: number
      /**
       * 画面が自分の更新をまとめて送る間（ミリ秒。TY-1。SPEC_room_writes_v02 6章）。無い・0 なら、今までどおり1通ずつ送る。
       * 部屋の調整値で、画面を出し直さずに変えられる。形が合わない値は、読むときに落とす（無いのと同じ）。
       */
      sendWindowMs?: number
    }
  /**
   * 本文の更新を断った。当てていない・配っていない・保存していない。`retryAfterMs` は `rate`（TY-2）のときだけ: 次に送って
   * よいまでのミリ秒。
   */
  | { type: 'write-rejected'; reason: WriteRejectReason; detail?: string; retryAfterMs?: number }
  /** 題が変わった（題は D1 が正。SPEC 5.3）。 */
  | { type: 'title'; title: string; metaRev: number }
  /**
   * コメントが変わった（T2a-8）。中身は入れない（画面は、権限を確かめる一覧の経路で読み直す）。部屋は、コメントを
   * 読める役割（コメント以上）の接続にだけ、権限を聞き直してから送る。
   */
  | { type: 'comments' }
  /**
   * エージェントの質問のカードが変わった（T2a-10）。中身は入れない（画面は、権限を確かめる経路で読み直す）。部屋は、
   * 文書を編集できる役割の接続にだけ、権限を聞き直してから送る。
   */
  | { type: 'questions' }
  /**
   * 部屋の構造の数の段（T3a-6。SPEC v06 R14 の (5)）。つないだ直後（hello の後）に、`ok` でなければ1通。その後は、段が
   * 変わったときだけ、全員に送る。画面は、`near` で「もうすぐいっぱい」、`full` で「複製して続ける」を案内する。
   */
  | { type: 'capacity'; level: RoomCapacityLevel }
  /**
   * 部屋の世代が替わった（TC-2）。この後、4409 で閉じる。`client` と `received` は、部屋が分かったときだけ: 前の世代の部屋が
   * 受け取っていた、クライアント番号 `client` の項目の時刻（ここより前は受け取り済み）。画面は、自分の番号のときだけ使う。
   */
  | { type: 'generation'; generation: number; client?: number; received?: number }
  /** この後、接続を閉じる。 */
  | { type: 'bye'; reason: ByeReason; code: number }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isGeneration = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isClock = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

/** 部屋が言える、まとめる間の上限（ミリ秒。TY-1）。これより長い値は、形が合わないとして落とす。 */
export const SEND_WINDOW_MAX_MS = 5000
const isSendWindow = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= SEND_WINDOW_MAX_MS

const isRetryAfter = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= RATE_RETRY_MAX_MS

/** 受け取った文字を、知らせとして読む。形が合わなければ null（知らない種類は、無視する）。 */
export function parseRoomMessage(raw: string): RoomMessage | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(value)) return null
  switch (value.type) {
    case 'hello': {
      if (
        !(
          typeof value.role === 'string' &&
          typeof value.canEdit === 'boolean' &&
          typeof value.kind === 'string' &&
          typeof value.rulesVersion === 'number' &&
          typeof value.rulesOk === 'boolean' &&
          typeof value.frozen === 'boolean' &&
          typeof value.rev === 'number' &&
          (value.generation === undefined || isGeneration(value.generation))
        )
      )
        return null
      // まとめる間（TY-1）は、無くても、形が合わなくても、挨拶そのものは受ける（今までどおり1通ずつ送る）。
      if (value.sendWindowMs !== undefined && !isSendWindow(value.sendWindowMs)) {
        const { sendWindowMs: _dropped, ...rest } = value
        return rest as RoomMessage
      }
      return value as RoomMessage
    }
    case 'write-rejected': {
      if (!(WRITE_REJECT_REASONS as readonly unknown[]).includes(value.reason)) return null
      // 待つ時間（TY-2）は、形が合わなければ落とす（断りそのものは受ける。画面は既定の時間を待つ）。
      if (value.retryAfterMs !== undefined && !isRetryAfter(value.retryAfterMs)) {
        const { retryAfterMs: _dropped, ...rest } = value
        return rest as RoomMessage
      }
      return value as RoomMessage
    }
    case 'title':
      return typeof value.title === 'string' && typeof value.metaRev === 'number' ? (value as RoomMessage) : null
    case 'comments':
      return { type: 'comments' }
    case 'questions':
      return { type: 'questions' }
    case 'capacity':
      return (ROOM_CAPACITY_LEVELS as readonly unknown[]).includes(value.level)
        ? { type: 'capacity', level: value.level as RoomCapacityLevel }
        : null
    case 'generation': {
      if (!isGeneration(value.generation)) return null
      const out: Extract<RoomMessage, { type: 'generation' }> = { type: 'generation', generation: value.generation }
      if (isClock(value.client) && isClock(value.received)) {
        out.client = value.client
        out.received = value.received
      }
      return out
    }
    case 'bye':
      return (BYE_REASONS as readonly unknown[]).includes(value.reason) && typeof value.code === 'number'
        ? (value as RoomMessage)
        : null
    default:
      return null
  }
}

// ---------------------------------------------------------------------------------------------
// 3. 決まりの版と、段1の中身の形
// ---------------------------------------------------------------------------------------------

/**
 * 決まりの版（中身の形と、部屋の検査の版）。SPEC 6.2「決まりの版」。
 * 画面は、接続券を取るときに自分の版を名乗る。部屋は、つなぐときに照らす。違えば、その接続からの本文の更新を
 * 受けない（画面は、編集を止めて、読み込み直しを促す）。
 * **中身の形か、部屋の検査（packages/api/src/room/validate.ts）を変えたら、1 進める。**
 */
export const ROOM_RULES_VERSION = 1

/** 段1の文書の中身: この名前の、素の文字の欄（`Y.Text`）1つだけ（SPEC 5.3）。段2a で入れ替える。 */
export const DOC_TEXT_FIELD = 'body'

/**
 * 文書の形と、その決まりの版（T2a-2。SPEC v05 3章「形を変える決まり」）。部屋は、文書ごとに形を見て、画面が名乗った
 * 版と照らす（違えば、その画面は編集できず「読み直してください」）。
 *   plainText  段1の素の文字（`DOC_TEXT_FIELD` の Y.Text）。決まりの版 1。
 *   editor     エディターの形（`@app/editor`。`tabs` の一覧と、タブごとの Y.XmlFragment `body:<タブ>`）。決まりの版 2。
 * ボードの決まりの版は、別に数える（下の `BOARD_RULES`。T3a-2）。
 */
export const DOC_RULES = { plainText: 1, editor: 2 } as const
export type DocRulesVersion = (typeof DOC_RULES)[keyof typeof DOC_RULES]

/**
 * ボードの決まりの版（T3a-2。SPEC v06 2.2・3a 章 R5）。文書の版とは別に数える。部屋は、ボードの接続にこの版を名乗らせる
 * （違えば、その画面は編集できず「読み直してください」）。
 *   empty     段1の空のボード。部屋はどの書き込みも断っていた。版 1（今までボードの画面が名乗っていた `ROOM_RULES_VERSION`）。
 *   elements  段3a の要素（T3a-2）。要素のマップ `elements` に、要素1つを1つの値で。版 2。
 *   elementsKv 段3a の要素（T3a-2b。SPEC v06 R15）。要素を、根の配列 `elements` に `{ key: ID, val: 要素 }` の項目で
 *             （`@app/ykv` の配列の形。同じキーが2つ生きていたら並びで後ろが勝つ）。版 3。
 *   icons     アイコン（絵文字の代わり）。要素の印 `customData.sem` に、種類 `icon` と項目 `icon`（決まった名前だけ）を
 *             足した（`@app/board` の icons.ts。アイコンは線の要素の集まりで、画像は今までどおり入れない）。版 3 の中身は、
 *             そのまま版 4 でも正しい（足しただけ）。版 3 の画面は、アイコンの線の印を知らず、つなぎで落とすので、編集させない。版 4。
 * 段1のボードは空のまま（書けなかった）。版 2 のボードに中身を書ける画面・道具は、版 3 の前に無かった（画面は T3a-5、
 * 道具は T3a-3）ので、版 2 から 3 へ移す中身も無い。**ボードの決まり（`@app/board` の `checkElement` と持ち方、
 * `packages/api/src/board/` の部屋の検査）を変えたら、ここに版を足して `BOARD_RULES_TARGET` を進める。** `@app/board` は
 * この数を `BOARD_RULES_TARGET` として出し直す（別の数を持たない）。
 */
export const BOARD_RULES = { empty: 1, elements: 2, elementsKv: 3, icons: 4 } as const
export type BoardRulesVersion = (typeof BOARD_RULES)[keyof typeof BOARD_RULES]
/** 部屋がボードに使う版。ボードの画面（T3a-5）は、この版を名乗る。 */
export const BOARD_RULES_TARGET: BoardRulesVersion = BOARD_RULES.icons

/**
 * スライドの決まりの版（TL-2。SPEC v07 5.2・5.5）。文書・ボードとは別に数える。部屋は、スライドの接続にこの版を名乗らせる
 * （違えば、その画面は編集できず「読み直してください」）。版・復元の写しの形（`yjs-update-v1;rules=<版>`）にも入る。
 *   none  TC-1 の間。部屋はどの書き込みも断っていた（`ROOM_RULES_VERSION` を名乗っていた）。版 1。
 *   deck  TL-2。根の配列 `slides`（`@app/ykv` の形。スライドごとに `:o` 順の印・`:l` 型・`:x` 消した印）と、欄ごとの文書の
 *         タブ `body:<スライドの ID>-<欄>`（`@app/slides`）。版 2。
 *   notes TQ-10。発表者ノートのタブ `body:<スライドの ID>-notes`、本文の欄の表（5列・8行まで）とグラフ（言語 `chart` の
 *         コードの塊を1つ）、章の印 `:s`（`{ title }`）。版 2 の中身は、そのまま版 3 でも正しい（足しただけ）。版 3。
 *   html  TG-2（SPEC_slides_ext_v01 5.5・v03 5.4）。型 `html`（`:l` の値 `{ layout: 'html' }`）、根 `html:<スライドの ID>`
 *         （Y.Text。その1枚のソース）・`deck`（`@app/ykv` の形。テーマ）・`deck:css`（Y.Text。共通の CSS）。版 4。
 *         部屋・道具は、版 4 より前では HTML のスライド・テーマ・共通の CSS の書き込みを1つの関数（`htmlSlidesEnabled`）で断る
 *         （`html_not_enabled`）。M2 は `notes` のまま入れ、**M3 で `SLIDES_RULES_TARGET` を 4 に上げた（HTML のスライドを開けた）。**
 *         版 4 を出した後は、HTML を知らない前の版（M2 より前）のコードへは戻せない（CHANGELOG の「壊す変更」）。
 *   html_only  TJ-10（SPEC_slides_ext_v03 5.5・M4）。型のスライドをやめる版。部屋は開いた時に型のスライドを HTML のスライドへ
 *         移し替え（変える前の版を控える）、型の名前の `:l` と、ノートでない欄への書き込みを断る（`slides.layout-retired`）。
 *         本体の読む口（公開リンク・版の中身・下見）は、型の版をメモリーで HTML にして返す。**名前だけ先に入れた。
 *         `SLIDES_RULES_TARGET` を 5 にするのは M4（本人の了承の後）。** 4 の間は、どれも動かない。
 * **スライドの決まり（`@app/slides` の持ち方・欄の決まり・上限、`packages/api/src/slides/` の部屋の検査）を変えたら、ここに
 * 版を足して `SLIDES_RULES_TARGET` を進める。**
 */
export const SLIDES_RULES = { none: 1, deck: 2, notes: 3, html: 4, html_only: 5 } as const
export type SlidesRulesVersion = (typeof SLIDES_RULES)[keyof typeof SLIDES_RULES]
/** 部屋がスライドに使う版。スライドの画面（TL-4）は、この版を名乗る。 */
export const SLIDES_RULES_TARGET: SlidesRulesVersion = SLIDES_RULES.html

/**
 * HTML のスライド・テーマ・共通の CSS を書いてよいか（M2。SPEC_slides_ext_v03 5.4）。**部屋の検査も道具も、これ1つで判じる。**
 * 版 4（`html`）より前なら断る（断りの名前は `html_not_enabled`。部屋の決まりの名前は `slides.html-not-enabled`）。
 */
export function htmlSlidesEnabled(rules: number): boolean {
  return rules >= SLIDES_RULES.html
}

/**
 * 型のスライドをやめたか（TJ-10。SPEC_slides_ext_v03 5.5）。版 5（`html_only`）からは、部屋が型のスライドを HTML へ移し替え、
 * 型への書き込みを断り、本体の読む口が型の版をメモリーで HTML にする。**部屋も本体も、これ1つで判じる。**
 */
export function slidesHtmlOnly(rules: number): boolean {
  return rules >= SLIDES_RULES.html_only
}

/**
 * 部屋が、新しい文書と、段1の文書を変える行き先に使う形。**T2a-5 で、画面のエディターと一緒にエディターの形にした。**
 * 文書の画面は、この版を名乗る（packages/web/src/doc/use-room.ts）。ボードの画面は `BOARD_RULES_TARGET` を名乗る（T3a-5 から）。
 * 前の束を開いたままの画面（素の文字の欄、版 1 を名乗る）は、変えた後の文書を編集できず「画面が古くなっています」
 * と出る（打った文字は、その画面に残る。読み込み直すと消える）。部屋のテストは、部屋の数字（tuning）で切り替えて確かめる。
 */
export const DOC_RULES_TARGET: DocRulesVersion = DOC_RULES.editor

/**
 * エディターの形の文書の、決まりの版（TE-0。SPEC_doc_rich_v01 6.1「門」）。`@app/editor` の `SCHEMA_VERSION` と同じ数
 * （packages/api のテストが確かめる）。`DOC_RULES.editor`（2）は「エディターの形」という形の印で、この数は、その形の
 * 中の決まり（節・属性）の版。部屋は、エディターの形の文書の版として、この数を画面に言い、文書の画面はこの数を名乗る。
 *
 * **エディターの決まり（節・属性・中身の決まり）を足したら、`SCHEMA_VERSION` と一緒に進める。** 足した部品を知らない
 * 画面（前の束を開いたままのタブ）は、同時編集の部品（`@tiptap/y-tiptap`）が、描けない節を共有の文書から消し、
 * 知らない属性を書き戻すときに外す（packages/editor/test/schema-gate.test.ts）。部屋は、版が部屋より古い画面には
 * 中身を送らずに閉じ（hello の後）、画面は「読み直してください」になる。前の版のコードへは戻せなくなる
 * （`CHANGELOG.md` の `### 壊す変更`）。
 */
export const DOC_EDITOR_RULES: number = 4
