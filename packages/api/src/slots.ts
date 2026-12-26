import type { CspExtras, Locale } from '@app/shared'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { Context } from 'hono'
import type { Identity } from './db/ensure-user'
import { isLoginProvider } from './login-providers'
import type { AppEnv, LoginProvider } from './types'

// 差し込み口（docs/SLOTS.md の 8章。SPEC v08 の 8.1、2a 章の X2）。
//
// 本体（OSS 版）は、ログインの提供元として Cloudflare Access だけを持つ。ほかのログイン（クラウド版）は、
// **本体の外の入口が、起動のときに1回だけ、ここへ渡す**（`installSlots`）。本体は、渡す側のコードを読まない
// （本体から `packages/cloud` を読むと、scripts/oss-boundary.test.ts が落とす）。
//
// 決まり:
//   1. 渡せるのは、Worker のモジュールを読み込む間だけ。最初の要求で、だれかが差し込み口を読んだ後は渡せない
//      （途中で入れ替えて、ログインの確かめ方を変える道を作らない）。2回渡すのも断る。
//   2. `'access'` は本体のもの。差し込みで置き換えられない。
//   3. 差し込んだログインの人は、いつも人ごとの組織（`personal`）に入る（`db/ensure-user.ts` の `orgModeFor`）。
//      差し込みの側では選べない（選べると、セルフホストの1つの組織に、よそのログインの人が入る道ができる）。
//   4. 何も渡さない（OSS 版の入口）なら、`LOGIN_PROVIDER` が `access` でない配置は、誰も通さない（503）。
//      CSP にも、`/api/config` にも、何も足さない。

/** 設定の確かめの結果（値は入れない。設定名と、決まった理由だけ）。 */
export interface SlotConfigProblem {
  setting: string
  reason: string
  /** 画面と API の答えに出す文（英語。値は入れない）。無ければ、本体の決まった文。 */
  text?: { message: string; fix: string }
}

export type SlotConfigResult<Config> = { ok: true; config: Config } | { ok: false; problem: SlotConfigProblem }

/** 要求の印を確かめた結果。401 は「印が無い・正しくない」、503 は「確かめられない」。 */
export type SlotIdentityResult =
  | { ok: true; identity: Identity }
  | { ok: false; status: 401; reason: string }
  | { ok: false; status: 503; reason: string }

/** ログインの提供元に聞いた、確かめ済みのメール（`readVerifiedEmail`）。`reason` は決まった短い印（値を入れない）。 */
export type SlotEmailResult = { ok: true; email: string | null; profile?: SlotProfile } | { ok: false; reason: string }

/**
 * 同じ問い合わせで読んだ、その人の名前と絵（K12。印に名前・絵の無いログインのため。`readVerifiedEmail` の答えに付けてよい）。
 * 付けたときは、行の名前と絵をこの値に替える（null は「無い」＝空にする）。付けなければ、行の名前と絵は変えない。
 * `avatarUrl` は、差し込む側が受ける先（ホスト）を確かめた https の URL だけを入れる。
 */
export interface SlotProfile {
  name: string | null
  avatarUrl: string | null
}

/** ログインの提供元の側の利用者を消した結果（`deleteUser`）。`reason` は決まった短い印（値を入れない）。 */
export type SlotDeleteResult = { ok: true } | { ok: false; reason: string }

/** 差し込むログイン（クラウド版のログインの提供元）。 */
export interface LoginSlot<Config = unknown> {
  /** `LOGIN_PROVIDER` の値。確かめた人の `users.login_provider` にも、この値が入る。 */
  readonly provider: Exclude<LoginProvider, 'access'>
  /**
   * 設定を読んで確かめる。本体が先に `PUBLIC_ORIGIN` と `SESSION_SECRET` を確かめ、通ったオリジンを渡す。
   * 使えなければ、誰も通さない（呼ぶ側が 503 で断る）。投げない。
   */
  readConfig(env: Readonly<Record<string, unknown>>, publicOrigin: string): Promise<SlotConfigResult<Config>>
  /** 要求の印を確かめる。Access の印（ヘッダー、Cookie）は見ない。 */
  identify(c: Context<AppEnv>, config: Config): Promise<SlotIdentityResult>
  /**
   * 印にメールが無いログインで、その人の**確かめ済みのメール**を、ログインの提供元に聞く（TM-4。auth/verified-email.ts が、
   * 間を空けて、また招待を開く・受ける前に呼ぶ）。確かめ済みでなければ `email: null`（その人のメールは空になる）。
   * 聞けないとき（つながらない、回数の上限）は `ok: false`（メールは変えない）。投げない。メールを記録に出さない。
   * 無ければ、メールは印から来るもの（`identify` の `verifiedEmail`）だけ。
   */
  readVerifiedEmail?(config: Config, externalId: string): Promise<SlotEmailResult>
  /**
   * 退会の完全削除（TK-5。cron/account-purge.ts）で、ログインの提供元の側の利用者を消す。もう居なければ `ok: true`
   * （何回呼んでも同じ結果）。消せないとき（つながらない、回数の上限、断られた）は `ok: false`（本体は次の回にやり直し、
   * 消し終えるまで、本体の側の人の行の値を消さない）。投げない。外の ID・答えの本文を記録に出さない。
   * 無ければ、本体は提供元の側を消さずに進める（報告に「提供元の側は消していない」と残す）。
   */
  deleteUser?(config: Config, externalId: string): Promise<SlotDeleteResult>
  /** 画面と Worker の CSP に足す先（`buildCsp` が、https の出どころだけを受ける）。 */
  cspExtras(env: Readonly<Record<string, unknown>>): CspExtras
  /** `GET /api/config` に足す、画面がログインの部品を読むための値（秘密を入れない）。無ければ null。 */
  publicConfig(env: Readonly<Record<string, unknown>>): Record<string, unknown> | null
  /**
   * エージェントの手引き（`get_guide`）の画像の文: API キーで HTTP の経路から大きい画像を上げられる配置か。
   * セルフホスト（Access）は、`/api/*` が Access の後ろにあるので、上げられない。
   */
  readonly apiKeysOverHttp: boolean
}

/**
 * 差し込む上限（クラウド版のプラン。TC-4 の口、TK-2 が答える）。本体は `lib/limits` の `orgLimits` だけが読む。
 * 答えは本体が形を確かめ直す（読めない値は閉じる側）。投げる・答えないと、作る道は 503 で断る（読む道は呼ばない）。
 * 無ければ（OSS 版）、配置の設定 `LIMIT_*` から決める（置かなければ上限なし）。
 */
export interface LimitsSlot {
  forOrg(input: {
    env: Readonly<Record<string, unknown>>
    db: import('drizzle-orm/d1').DrizzleD1Database
    orgId: string
  }): Promise<unknown>
}

/**
 * 運営の止め（クラウド版の通報と運営。TK-4、SPEC v08 の 7.4）が本体に見せる知らせ。止められた人（持ち主）への答えに入れる。
 * `reason` は決まった短い印（通報の理由の言葉）。`appeal` は申し立ての宛先（`https://` か `mailto:`。無ければ null）。
 */
export interface HoldNotice {
  reason: string
  appeal: string | null
}

/** 通報を受けた結果。`limited` は回数の上限（答えは 429）。 */
export type ReportResult = 'accepted' | 'limited' | 'invalid'

/**
 * 運営あての知らせのメール1通（SPEC_open_abuse_v01 の 9.1。`ModerationSlot.alert`）。宛先は配置の設定（`OPS_ALERT_TO`）だけ。
 * 送り元は本体の `MAIL_FROM`（差し込む側は選べない）。
 */
export interface AlertMail {
  to: string
  subject: string
  text: string
  html: string
}

/** 1通を送った結果。`code` は送る口の断りの印（`E_…`）か、宛先の形が悪い `bad_recipient`。 */
export type AlertSendResult = { ok: true } | { ok: false; code: string }

/**
 * 本体のメールの様子（知らせを送れるか）。`ready` のときだけ `send` が渡る。`off` は `MAIL_PROVIDER=none`、
 * `unavailable` は使えない設定、`paused` はメール全体が止められている間（`mail_state.paused_reason`）。
 * 1日の上限で待っている間（`hold_until`）は `ready`（確かめ済みの宛先への送信は、1日の上限に数えない。13章 B1）。
 */
export type AlertMailState = 'ready' | 'off' | 'unavailable' | 'paused'

/**
 * 運営の止めと通報（TK-4。クラウド版が答える）。本体は、公開リンク（routes/public.ts）と、共有を広げる経路
 * （routes/shares.ts・routes/invitations.ts）と、共有の一覧だけが読む（lib/moderation.ts）。**権限の判定（authz）は読まない。**
 * 無ければ（OSS 版）、何も読まない・止めない。通報の口（`POST /s/~/report`）も無い（404）。
 *
 * 決まり:
 * - どれも、要求のたびに D1 を読む（止めたら、次の要求から効く。覚えない）。
 * - 投げたら、本体は「確かめられない」として閉じる側に倒す（公開リンクは 503、広げる変更は 503）。
 * - 通報は、止めない（数がいくつでも、ひとりでに公開を止めない。止めるのは運営の人だけ）。
 */
export interface ModerationSlot {
  /** その公開リンク（共有の行の ID）を、運営が止めているか（リンク・アーティファクト・組織・持ち主のどれかの止め）。 */
  linkHold(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    shareId: string
  }): Promise<HoldNotice | null>
  /** そのアーティファクトで、共有と公開を広げる変更を止めているか（凍らせた・組織や持ち主を止めた）。 */
  sharingHold(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    artifactId: string
  }): Promise<HoldNotice | null>
  /**
   * その組織を運営が止めているか（組織の止めだけ）。組織に人を増やす変更（組織への招待の作成と受け取り、メンバー以上へ上げる）を
   * 断るため（レビュー TK-4 の 3。止めた組織の中身を読む人を増やさない）。
   */
  orgHold(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    orgId: string
  }): Promise<HoldNotice | null>
  /** 通報の理由の言葉（画面が選ばせる。並びの順に出す）。 */
  readonly reportReasons: readonly string[]
  /** 公開の画面からの通報を受ける（判定の通った公開リンクだけが来る）。`client` は接続元（IP）。記録には、そのまま残さない。 */
  receiveReport(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    shareId: string
    artifactId: string
    versionNo: number
    reason: string
    note: string | null
    client: string
    now: number
  }): Promise<ReportResult>
  /**
   * 運営の確認の印（`REVIEW_TOKEN_PREFIX` で始まる、短い期限の署名）を開く。正しければ、その公開リンクの共有の ID。
   * 確認の印で開いた公開リンクは、運営の止めを見ない（止めた中身を、運営が確かめ直せるように）。ほかの判定（取り消し・
   * 期限・ごみ箱・組織の設定）は、いつもどおり効く（持ち主が公開をやめたものは、運営にも見えない）。
   */
  openReviewGrant(env: Readonly<Record<string, unknown>>, grant: string, now: number): Promise<string | null>
  /**
   * 運営に、通報が入ったことをメールで知らせる（SPEC_open_abuse_v01 の 9.1。**無くてもよい**。無い配置では呼ばない）。
   * 本体の定期実行（`cron/moderation-alert.ts`。毎分。書き込み止めの間は呼ばない）が呼ぶ。`send` は1通を送る関数
   * （`mail` が `ready` のときだけ。ほかは null）。知らせる・知らせない、文、二重に送らない決まりは、差し込む側が持つ。
   * 投げても、ほかの定期の処理とメールの送信は止まらない（その処理の失敗として記録に残る）。
   */
  alert?(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    now: number
    mail: AlertMailState
    send: ((mail: AlertMail) => Promise<AlertSendResult>) | null
    /** 過去 24 時間に入れた招待メールの数と、全体の上限（`MAIL_CAPS.invitesPerDay`。無ければ null）。運営の画面に出すため（TU-3）。数えられなかった回は無い。 */
    invites?: { last24h: number; cap: number | null }
  }): Promise<void>
  /**
   * その利用者を、運営が無効にしているか（SPEC_open_abuse_v01 の TU-2・6章。**無くてもよい**。無い配置では呼ばない）。
   * 本体は、無効の人（`is_active = 0`）のセッションの要求でだけ呼ぶ（auth/person.ts。有効な人の要求では呼ばない）。
   * 止めていれば理由の言葉と申し立ての宛先（本体は 403 `account_suspended` で返す）。無ければ null（今までどおり 401、
   * または退会の猶予の答え）。投げたら、本体は「確かめられない」として 503 で断る（入れない側）。
   */
  accountHold?(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    userId: string
  }): Promise<HoldNotice | null>
}

/**
 * 申し込みの門（クラウド版の招待制。TK-7、SPEC v08 の 7章の頭・7.6）。本体は auth/person.ts だけが読む。
 * **まだ利用者の行が無い人**（差し込んだログインで初めて来た人）を、利用者として入れてよいかを答える。
 * もう行がある人には、呼ばない（門を入れた後も、居る人はそのまま使える）。Access（本体のログイン）では、呼ばない。
 *
 * 決まり:
 * - `email()` は、ログインの提供元が確かめたメール（本体が `readVerifiedEmail` で聞いて、小文字にしたもの）。無ければ null。
 *   要るときだけ呼ぶ（門を外した配置は呼ばない。だから、提供元に聞けなくても、今までどおり申し込める）。聞けなければ投げる。
 * - false なら、本体は利用者の行も組織も作らずに、403 `signup_closed` で断る（答えは、どの理由でも同じ）。
 * - 'limited' なら、同じように何も作らずに、429 `signup_limited` で断る（短い間に登録が多すぎる。待てば入れる。TU-6）。
 * - 投げたら、本体は「確かめられない」として 503 で断る（入れない側）。
 * - `client` は接続元（`CF-Connecting-IP`。無ければ null）、`person` は本人の印（提供元と、その ID）。**そのまま保存・記録しない**。
 * - 同じ人の並んだ要求では、その数だけ呼ぶ。
 * - `sweep` は、毎時の定期の処理（cron/signup-sweep.ts）が呼ぶ。門が自分の表の古い行を消す（無くてもよい）。
 * - **答えに、ほかの利用者の有無を使わない**（その人自身のメールと、配置の設定と、招待だけで決める）。
 * 無ければ（OSS 版）、だれでも入れる（今までどおり）。
 */
export interface SignupGateSlot {
  admit(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    email(): Promise<string | null>
    client: string | null
    person: string
    now: number
  }): Promise<boolean | 'limited'>
  sweep?(input: { env: Readonly<Record<string, unknown>>; db: DrizzleD1Database; now: number }): Promise<void>
}

/** 組織の契約の要約（課金の画面に出す。秘密・外の ID は入れない）。本体は形を確かめ直す。 */
export interface BillingSummary {
  /** 課金の設定が使えるか（使えなければ、申し込み・管理の口を出さない）。 */
  configured: boolean
  /** 契約で決まったプラン（契約が無い・切れたら null）。 */
  plan: string | null
  /** 契約の状態の印（`active`・`past_due` など。無ければ null）。 */
  status: string | null
  /** 期間の終わりに止まる予定か。 */
  cancelAtPeriodEnd: boolean
  /** 今の期間の終わり（ミリ秒。無ければ null）。 */
  periodEnd: number | null
  /** 請求の画面を開けるか（支払いの相手が作ってあるか）。 */
  hasAccount: boolean
  /** 申し込める有料プラン（並びの順）。運営が割り当てた組織（`assigned`）では空。 */
  plans: string[]
  /**
   * プランを運営が割り当てたか（クラウド版の `PLAN_ASSIGNMENTS` に、無料でない読めるプランがある）。true なら、画面は
   * 申し込みのボタンを出さず、申し込み（checkout）は 409 `plan_assigned` で断る。前からの契約の請求の画面（解約など）は
   * そのまま開ける。省いてよい（無ければ false。前からの差し込みは変えなくてよい）。
   */
  assigned?: boolean
}

/** 外の支払いの画面への行き先。`url` は https だけ（本体が確かめる）。`code` は決まった短い印。 */
export type BillingRedirect = { ok: true; url: string } | { ok: false; code: BillingRefusal }

/** 申し込み・請求の画面を断る理由。 */
export type BillingRefusal =
  | 'not_configured' // 課金の設定が無い・使えない（503）
  | 'unavailable' // 支払いの仕組みにつながらない（503）
  | 'invalid_plan' // 申し込めないプラン（400）
  | 'already_subscribed' // もう契約がある（409。変更は請求の画面で）
  | 'plan_assigned' // 運営がプランを割り当てた組織（409。払うものが無い。外の支払いの仕組みを呼ばない）
  | 'no_account' // 請求の画面に出すものが無い（404）

/**
 * 課金（クラウド版。TK-3、SPEC v08 の 7.3）。本体は routes/billing.ts（画面の口と、外からの知らせの口）と、
 * 定期実行（cron/billing-sync.ts）だけが読む。**本体はプランを決めない**（プランは上限の差し込み口が答える）。
 * 無ければ（OSS 版）、口は全部 404 で、定期実行は何もしない。
 *
 * 決まり:
 * - 支払いの画面へ送るのは、組織の **owner の人（セッション）だけ**（本体が確かめてから呼ぶ）。どの組織の相手かは、
 *   差し込みの側が自分の表から決める（要求の値から、外の ID を受け取らない）。
 * - 帰り道の URL は、差し込みの側が配置の `PUBLIC_ORIGIN` から作る（要求から受け取らない）。
 * - 外からの知らせ（`receive`）は、署名を確かめてから、外の今の状態を読み直して写す（同じ知らせが何度来ても、
 *   順が入れ替わっても、結果が同じ）。答えの `status` は 200・400・500・503 のどれか（本体はそのまま返す）。
 * - 投げたら、本体は 503 で答える（知らせは、送り元がやり直す）。
 */
export interface BillingSlot {
  summary(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    orgId: string
  }): Promise<BillingSummary>
  checkout(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    orgId: string
    plan: string
    /** 席の数（チームのプラン。組織のメンバー以上の人の数。本体が数える）。 */
    seats: number
    /**
     * 画面の言語（一覧の 10 個のどれか。本体が確かめる）。外の支払いの画面と、領収書の言語に使う。
     * 無ければ（古い画面・知らない言語）、差し込みの側は言語を決めない（外の画面がブラウザーの言語で出す）。
     */
    locale?: Locale
    now: number
  }): Promise<BillingRedirect>
  portal(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    orgId: string
    /** 画面の言語（checkout と同じ）。 */
    locale?: Locale
    now: number
  }): Promise<BillingRedirect>
  receive(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    /** 生の本文（署名を確かめるため、読み直さない）。 */
    body: string
    /** 署名のヘッダーの値（無ければ null）。 */
    signature: string | null
    now: number
  }): Promise<{ status: 200 | 400 | 500 | 503 }>
  /**
   * その組織を消してよいか（TK-3。申し送り 29 (i)）。`true` なら止める（契約が生きている、または申し込みの画面を開いた
   * ばかり）。本体は `false` のときだけ消す（ほかの値は止める側）。投げたら 503（消さない側）。外の今の状態を読み直して答える。
   */
  blocksOrgDeletion(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    orgId: string
    now: number
  }): Promise<boolean>
  /** 定期の突き合わせ（外の状態を正として、写しを直す）。失敗は投げる（定期実行の記録に残る）。 */
  reconcile(input: { env: Readonly<Record<string, unknown>>; db: DrizzleD1Database; now: number }): Promise<void>
  /** 外からの知らせの、署名のヘッダーの名前（小文字）。 */
  readonly signatureHeader: string
}

/**
 * チームの組織を作れる人（クラウド版。TK-1a、SPEC v08 の 2f 章「TK-1 の決め」7）。本体は routes/orgs.ts だけが読む。
 * 本体は、人ごとの組織の配置（`orgModeFor` が `personal`）で、人（セッション）が `POST /api/orgs` を呼んだときだけ聞く。
 * セルフホスト（Access）では呼ばない（作る道そのものが無い）。
 *
 * 決まり:
 * - **`true` のときだけ作れる。** 本体は答えを確かめ直す（`true` でない値は、作れない）。無い配置は、だれも作れない（閉じる側）。
 * - 投げたら、本体は「確かめられない」として 503 で断る（作らない側）。
 * - `email()` は、ログインの提供元に聞き直した確かめ済みのメール（小文字。無ければ null）。要るときだけ呼ぶ。聞けなければ投げる。
 * - 1人が owner の組織の数の上限は、本体が書く文の中で守る（差し込みでは変えない）。
 */
export interface TeamOrgSlot {
  mayCreate(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    userId: string
    email(): Promise<string | null>
    now: number
  }): Promise<boolean>
}

/**
 * 退会を断る理由（クラウド版。TK-5、SPEC v08 の 7.5「有料の契約が残っていれば、先に止めさせる」）。本体は routes/account.ts
 * だけが読む（申し込みの前と、下見）。課金（TK-3）が、契約の残っている組織の owner の退会を断るために使う。
 *
 * 決まり:
 * - 答えは、断る理由の短い印の並び（例 `subscription_active`）。空なら断らない。**本体が形を確かめ直す**（文字の並びで、
 *   各々が `^[a-z][a-z0-9_]{0,47}$`、10 個まで。ほかの形は「確かめられない」として断る＝閉じる側）。
 * - 投げたら、本体は「確かめられない」として 503 で断る（申し込みを受けない側）。
 * - `orgIds` は、その人が owner の組織（人ごとの組織と、チームの組織）。
 * 無ければ（OSS 版。退会の道そのものが無い）、呼ばない。
 */
export interface AccountDeletionSlot {
  blockers(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    userId: string
    orgIds: readonly string[]
    now: number
  }): Promise<unknown>
}

/** 同意を聞く文の、その人の状態（`first`＝一度も同意していない、`updated`＝前の版にだけ同意した）。 */
export type TermsState = 'first' | 'updated'

/** 同意を聞く文（`TermsSlot.pending` の答えの1つ。本体が形を確かめ直したもの）。 */
export interface TermsDocument {
  /** 文の種類（小文字の短い名前。例 `terms`・`privacy`）。 */
  kind: string
  /** 画面に出す名前（文字だけ。本体は React の文字・textContent として出す）。 */
  title: string
  /** 今の版（日付 `YYYY-MM-DD`）。 */
  version: string
  /** 文を読む道（同じオリジンの `/legal/<名前>` だけ。F15）。 */
  url: string
  /** 前の版から変わった所の短いまとめ（`updated` のときに画面に出す）。無ければ null。 */
  changes: string | null
  /**
   * 英語の参考訳（i18n の仕様 4.2 A10・4.4 G2）。日本語でない画面は、題と「変わった所」をこちらから出し、両方の道へリンクする。
   * 同意を記録する版は、いつも `version`（正本の版）。無ければ、項目ごと無い。
   */
  reference?: TermsReference
  state: TermsState
}

/** 同意を聞く文の英語の参考訳（文字だけ。道は同じオリジンの `/legal/en/<名前>` だけ）。 */
export interface TermsReference {
  title: string
  url: string
  changes: string | null
}

/** 同意を受けた結果。`outdated` は、送られた版が今の版と違う（画面を開いている間に版が上がった）。 */
export type TermsAcceptResult = 'ok' | 'outdated'

/**
 * 規約などへの同意（クラウド版。TK-6、SPEC v08 の 7.5、規約などの下書き v01 の K5〜K8）。本体は app.ts の門
 * （`/api/*` の、ログインの門の後ろ）と routes/terms.ts と oauth/consent.ts だけが読む。
 * **画面のセッションの人だけに聞く**（API キーと OAuth の券では呼ばない。版が上がっても、エージェントを止めない。K7）。
 * Access（本体のログイン）の人には呼ばない。
 *
 * 決まり:
 * - `pending` は、その人がまだ同意していない、今の版の文（同意済みなら空の並び）。**本体が形を確かめ直す**
 *   （読めない形は、確かめられないとして 503）。`first` が1つでもあれば、`/api/*` は `GET /api/terms`・
 *   `POST /api/terms/accept` のほかを 403 `terms_required` で断る（殻も API も使えない）。`updated` だけなら API は止めず、
 *   画面が起動のときに同意の画面を出す（次に画面に入った時に聞く。作業の途中では止めない）。
 * - `accept` は、送られた版が今の版と全部同じときだけ記録して `ok`（記録は足すだけ。IP を残さない）。違えば `outdated`。
 * - 投げたら、本体は「確かめられない」として 503（閉じる側）。
 * 無ければ（OSS 版）、何も聞かない（`/api/terms` は 404）。
 */
export interface TermsSlot {
  pending(input: { env: Readonly<Record<string, unknown>>; db: DrizzleD1Database; userId: string }): Promise<unknown>
  accept(input: {
    env: Readonly<Record<string, unknown>>
    db: DrizzleD1Database
    userId: string
    accepted: readonly { kind: string; version: string }[]
    now: number
  }): Promise<unknown>
}

export interface Slots {
  login?: LoginSlot
  limits?: LimitsSlot
  moderation?: ModerationSlot
  signup?: SignupGateSlot
  billing?: BillingSlot
  teams?: TeamOrgSlot
  accountDeletion?: AccountDeletionSlot
  terms?: TermsSlot
}

let installed: Slots | null = null
let sealed = false

/** 差し込み口を渡す。本体の外の入口（クラウド版）が、モジュールを読み込む間に1回だけ呼ぶ。 */
export function installSlots(slots: Slots): void {
  if (sealed) throw new Error('installSlots: the slots were already read; install them while the Worker module loads')
  if (installed) throw new Error('installSlots: already installed')
  const login = slots.login
  if (login) {
    const provider: unknown = login.provider
    // 本体の Access は置き換えさせない。値は、表の CHECK が受ける出どころの値だけ（db/schema.ts）。
    if (provider === 'access' || !isLoginProvider(provider)) {
      throw new Error('installSlots: a login slot must use a known provider value other than the built-in Access')
    }
  }
  if (slots.limits && typeof slots.limits.forOrg !== 'function') {
    throw new Error('installSlots: a limits slot must have forOrg')
  }
  const moderation = slots.moderation
  if (
    moderation &&
    !(['linkHold', 'sharingHold', 'orgHold', 'receiveReport', 'openReviewGrant'] as const).every(
      (name) => typeof moderation[name] === 'function',
    )
  ) {
    throw new Error(
      'installSlots: a moderation slot must have linkHold, sharingHold, orgHold, receiveReport and openReviewGrant',
    )
  }
  if (moderation && moderation.alert !== undefined && typeof moderation.alert !== 'function') {
    throw new Error('installSlots: moderation.alert must be a function')
  }
  if (slots.signup && typeof slots.signup.admit !== 'function') {
    throw new Error('installSlots: a signup gate slot must have admit')
  }
  if (slots.signup && slots.signup.sweep !== undefined && typeof slots.signup.sweep !== 'function') {
    throw new Error('installSlots: signup.sweep must be a function')
  }
  const billing = slots.billing
  if (
    billing &&
    (!(['summary', 'checkout', 'portal', 'receive', 'reconcile', 'blocksOrgDeletion'] as const).every(
      (name) => typeof billing[name] === 'function',
    ) ||
      typeof billing.signatureHeader !== 'string' ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(billing.signatureHeader))
  ) {
    throw new Error(
      'installSlots: a billing slot must have summary, checkout, portal, receive, reconcile, blocksOrgDeletion and a lowercase signatureHeader',
    )
  }
  if (slots.teams && typeof slots.teams.mayCreate !== 'function') {
    throw new Error('installSlots: a team organization slot must have mayCreate')
  }
  if (slots.accountDeletion && typeof slots.accountDeletion.blockers !== 'function') {
    throw new Error('installSlots: an account deletion slot must have blockers')
  }
  if (login && login.deleteUser !== undefined && typeof login.deleteUser !== 'function') {
    throw new Error('installSlots: deleteUser must be a function')
  }
  if (slots.terms && !(typeof slots.terms.pending === 'function' && typeof slots.terms.accept === 'function')) {
    throw new Error('installSlots: a terms slot must have pending and accept')
  }
  installed = Object.freeze({ ...slots })
}

function read(): Slots {
  sealed = true
  return installed ?? {}
}

/** その `LOGIN_PROVIDER` の値に当たる、差し込んだログイン。無ければ null（本体の Access か、知らない値）。 */
export function loginSlotFor(provider: unknown): LoginSlot | null {
  const login = read().login
  return login && typeof provider === 'string' && provider === login.provider ? login : null
}

/** 差し込んだ上限（クラウド版）。無ければ null（OSS 版。配置の設定から決める）。 */
export function limitsSlot(): LimitsSlot | null {
  return read().limits ?? null
}

/** 差し込んだ運営の止めと通報（クラウド版）。無ければ null（OSS 版。何も止めない）。 */
export function moderationSlot(): ModerationSlot | null {
  return read().moderation ?? null
}

/** 差し込んだ申し込みの門（クラウド版の招待制。TK-7）。無ければ null（OSS 版。だれでも入れる）。 */
export function signupGateSlot(): SignupGateSlot | null {
  return read().signup ?? null
}

/** 差し込んだ課金（クラウド版。TK-3）。無ければ null（OSS 版。口は 404、定期実行は何もしない）。 */
export function billingSlot(): BillingSlot | null {
  return read().billing ?? null
}

/** 差し込んだ「チームの組織を作れる人」（クラウド版。TK-1a）。無ければ null（だれも作れない）。 */
export function teamOrgSlot(): TeamOrgSlot | null {
  return read().teams ?? null
}

/** 差し込んだ「退会を断る理由」（クラウド版の課金。TK-5）。無ければ null（断る理由は無い）。 */
export function accountDeletionSlot(): AccountDeletionSlot | null {
  return read().accountDeletion ?? null
}

/** 差し込んだ規約などへの同意（クラウド版。TK-6）。無ければ null（OSS 版。何も聞かない）。 */
export function termsSlot(): TermsSlot | null {
  return read().terms ?? null
}
