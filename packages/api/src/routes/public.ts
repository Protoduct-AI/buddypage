// 公開リンクの表示と添付（T1-6a。SPEC 6.3、9.1、9.2）。
//
// app.ts が、このファイルを **`/s` の下**に付ける（`/api` の外。ログインの門を通らない）。
// ここでは、`/s` を除いた道を書く:
//   GET /s/~/content                  → 新しい形のリンク（T2b-8）。印はヘッダー `X-Link-Token` で受ける。答えは下と同じ
//   GET /s/~/f/:grant                 → 新しい形の添付（T2b-8）。:grant は署名の道（lib/link-secret.ts。印を含まない）
//   GET /s/:token                     → 古い形のリンク。題と中身（JSON。`Accept: application/json` のときだけ）
//   GET /s/:token/attachments/:hash   → 古い形の添付（:hash は中身のハッシュ64字か、文書の画像が指す添付の ID 32字。T2a-7）
//
// **リンクの形（T2b-8。SPEC v08 X12）**: 新しいリンクは `/s#<印>`。`#` の後ろはサーバーに届かず、Referer にも入らない。
// 画面（`/s`。中身の無い殻）が `#` から印を読み、`/s/~/content` にヘッダーで送る。答えの `files` に、添付ごとの署名の道
// （10分。印を含まない。アーティファクト・版・添付に結びつく）を入れ、画面はそれで画像を取る。期限が近づくと、画面が
// 答えを取り直す。**古いリンク（`/s/<印>`）は、そのまま生かす**（同じ答え。`files` も入る）。
// 印が道に残る理由: Workers のログは URL を残し、Cloudflare の伏せ字は推測の決まり（数字の少ない印は伏せない）で、
// 検証の場所で素のまま残るのを確かめた（2026-11-28。T2b-8 の結果の文書）。
//
// 決まり:
// - app.ts は触らない。経路は、このファイルの中で足す。
// - **ここに足した道は、どれも `/s/…` になる。** `/api/…` の道は、ここからは作れない。
// - CSRF の守り・書き込み止め・D1・安全のヘッダーは、app.ts が `/s/*` に付けてある。
// - `GET /s/:token` は、**画面（`shell/public/`）と同じ道**。ブラウザーが開く要求（`Accept` に `text/html`、
//   または `application/json` が無い）には答えず、画面にそのまま渡す（`next()`。app.ts の最後が画面を返す）。
//   画面は、同じ道を `Accept: application/json` で読む。
// - **公開リンクだけで来た人が読めるのは、リンクが指す版と、その版の添付だけ**（SPEC 9.1）。判定は authz の
//   `collectLinkFacts`＋`decideLink`（`authorizeLink` と同じ。中身の行を、同じ1回の問い合わせで読むため）。
//   部屋・コメント・版の履歴・ほかの版の入口は、ここには無い（それらは `/api` の下で、ログインの門の後ろ）。
// - 取り消し・期限切れ・組織の外部共有の停止・ごみ箱は、本文にも添付にも同じように効く（**添付も毎回判定する**）。
//   断る答えは、どの理由でも同じ 404（「このリンクは使えません」。理由は出さない。SPEC 4.1）。
// - **印の比べ方**: 出された印の SHA-256 を計算し、D1 の一意の索引（`shares_link_token_unq`）で引く。印どうしを
//   文字で比べない。比べるのは、256ビットのでたらめな値のハッシュなので、かかる時間の差から印を当てる手がかりに
//   ならない（lib/api-key.ts と同じ考え）。形が合わない印も、同じように引く（形の違いで答えを変えない）。
// - **印を記録（console）に出さない。** 印は URL の道に入るので、答えには `Referrer-Policy`（app.ts の安全の
//   ヘッダー: strict-origin-when-cross-origin。よそのオリジンには道を送らない）が付く。
// - **答えを覚えさせない**（`Cache-Control: no-store`）。取り消し・期限切れが、すぐに効くように（途中の
//   キャッシュや、ブラウザーに古い版を残さない）。検索エンジンにも載せない（`X-Robots-Tag`）。
// - 回数の制限は `RL_PUBLIC`（接続元の IP ごと）。束ねが無ければ、通さない（503。SPEC 6.1、7.3）。
// - **中身は、サーバーで読める形にして返す**（版の写しの Yjs をそのまま渡さない。Yjs の更新には、消した文字や内部の
//   ID が残りうるため、見えている中身だけを出す）。T2a-2: 文書は、新しい形（エディター）も古い形（段1の素の文字）も、
//   決まった要素だけの無害な木（`blocks`。doc/read/public.ts）にして返す。古い形は、部屋が形を変えるときと同じ変換で
//   段落にする（形を変える前の版を固定したリンクも、変えた後のリンクも、中身が出る）。`text` は木の見える文字
//   （今の画面が読む欄。画面が `blocks` を描くようになる T2a-5 まで残す）。
// - **スライドの添付（TL-4a。SPEC v07 5.5 L4・L10）**: 版の添付の行には、隠れた欄の画像も入る（版に戻す・複製で、型を
//   戻すと見えるため。slides/content.ts の `slideImageRefs`）。公開リンクでは、その版の中身を読み、**生きたスライドの、型が
//   見せている画像の欄が指す ID だけ**を返す（隠れた欄・消したスライドの画像は、行があっても 404）。版の中身は変わらない
//   （鍵が中身のハッシュ）ので、見えている ID の組は、中身のハッシュごとに少しだけ覚える。
// - **スライドの中身（TL-5。SPEC v07 5.5 L4・L11 (b)）**: 答えに入れるのは、**生きたスライドの、型が見せている欄だけ**
//   （`publicSlides`。部屋の読む口 `readSlidesState` と同じ選び方。隠れた欄の中身と名前、消したスライド、スライドの ID・順の印・
//   改訂番号は出さない）。欄の中身は文書と同じ無害な木（`publicTree`。ブロックの ID は出さない）。**見えている画像の ID の組
//   （`visibleSlideImageRefs`）も、この同じ答えから数える**ので、中身の答えに出る画像と、添付の経路が出す画像は、同じ版の同じ組になる。
// - 添付は、安全な種類（画像・動画）だけを `inline` で返す。ほかは、`application/octet-stream` と
//   `Content-Disposition: attachment` にする（SVG・HTML・スクリプトを、本体と同じオリジンで開かせない。
//   `X-Content-Type-Options: nosniff` は app.ts の安全のヘッダー）。
// - 答えに、文書・ボードの ID、持ち主、メール、版の番号の並び、R2 の鍵を出さない。

import { API_STATUS, type PageWidth, apiError, htmlAttachmentIds, pageWidthOf } from '@app/shared'
import { and, eq, gte, lt, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { collectLinkFacts, decideLink, denyResponse, reportContactOfOrgSql, reportHrefOf } from '../authz'
import type { LinkFacts } from '../authz'
import { planPausedLinks } from '../lib/limits'
import { type LimitsSlot, limitsSlot } from '../slots'
import { type PublicBoardElement, publicBoard } from '../board/content'
import { nodesToPlainText } from '../doc/convert/plain'
import { withVersionDoc } from '../doc/read/form'
import { type PublicNode, publicTree } from '../doc/read/public'
import { readDocContent } from '../doc/read/tabs'
import { readSlidesState } from '../slides/content'
import { readPage } from '../page/content'
import type { PageFormat } from '@app/shared'
import type { LayoutName, SlotName, Theme } from '@app/slides'
import {
  excludeCells,
  knownCrashPositions,
  type NumFmt,
  parseCellKey,
  readA1Book,
  readBookView,
  readColWidths,
  readCrashMarks,
  readStyles,
  styleCode,
} from '@app/sheet'
import { sha256Hex } from '../db/hash'
import { ATTACHMENT_REF_RE, attachmentIdOf, hashRangeOf } from '../lib/attachments'
import { isAttachmentId } from '@app/editor'
import type * as Y from 'yjs'
import { artifacts, attachments, orgs, shares, versions } from '../db/schema'
import { FILE_URL_TTL_MS, type LinkKeys, openFileGrant, readLinkKeys, signFileGrant } from '../lib/link-secret'
import { contentKey, sha256HexOfBytes } from '../lib/storage'
import { REVIEW_TOKEN_PREFIX, linkHoldOf } from '../lib/moderation'
import { type ModerationSlot, moderationSlot } from '../slots'
import { contentOriginOf } from '../middleware/security-headers'
import type { AppEnv, Bindings } from '../types'
import { convertLayoutSlides, hasLayoutSlides, SlidesReadConvertError } from '../slides/convert'
import { workerHtmlOnly } from '../slides/gate'

// ---------------------------------------------------------------------------------------------
// 印
// ---------------------------------------------------------------------------------------------

/** 印の、でたらめな部分のバイト数（256ビット）。 */
export const LINK_TOKEN_BYTES = 32
/** 調べる前に断る、長すぎる印（ハッシュの手間だけを使わせない）。正しい印は 43 字。 */
const LINK_TOKEN_MAX_CHARS = 128

function base64Url(bytes: Uint8Array): string {
  let text = ''
  for (const b of bytes) text += String.fromCharCode(b)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * 新しい公開リンクの印: 32バイトのでたらめな値（CSPRNG）の base64url（詰め物なし。43字）。
 * **作った人への答えに1回だけ出す。D1 には `sha256Hex(印)` だけを置く。記録に出さない。**
 */
export function generateLinkToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(LINK_TOKEN_BYTES)))
}

/**
 * 公開リンクの URL（本体の URL は設定値。Host ヘッダーから作らない。SPEC 6.1）。T2b-8 から `/s#<印>`（印はサーバーに
 * 届かない）。
 */
export function publicLinkUrl(publicOrigin: string, token: string): string {
  return `${publicOrigin.replace(/\/+$/, '')}/s#${token}`
}

/** 新しい形のリンクで、画面が印を送るヘッダー（T2b-8）。名前に token を含むので、Cloudflare の記録でも伏せられる。 */
export const LINK_TOKEN_HEADER = 'X-Link-Token'

/** 新しい形の道の頭（`~` は印の字（base64url）に無いので、古い `/s/:token` と重ならない）。 */
export const NEW_FORM_PREFIX = '/~'

// ---------------------------------------------------------------------------------------------
// 答えの形
// ---------------------------------------------------------------------------------------------

/** `GET /s/:token` の答え。 */
export interface PublicView {
  /**
   * 題。固定の版はその版を写したときの題、最新は今の題。固定の版で題を覚えていなければ null（画面は決まった
   * 言葉を出す。今の題では代えない）。
   */
  title: string | null
  /** 種類。シートは、公開の画面がまだ無い（TS-4）。中身は `unsupported` で、帯と題だけを出す（A4）。ページは TP-4 から中身を出す。 */
  kind: 'doc' | 'board' | 'slides' | 'sheet' | 'page'
  /**
   * 中身。文書は、決まった要素だけの無害な木（`blocks`。最初のタブ）と、その見える文字（`text`）。
   * T2a-2 で `blocks` を足した（古い形の版も、同じ変換で木にする）。
   * ボード（T3a-2）は、生きた要素だけを重なりの順に、決まった項目だけで（board/content.ts の `publicBoard`。値は
   * `@app/board` の `checkElement` を通ったもの。消した要素とサーバーの印は出さない）。段1の空のボードは空の並び。
   * スライド（TL-5）は、生きたスライドを並びの順に、型と、型が見せている欄の中身だけで（`publicSlides`）。
   * シート（TS-4）は、今の値だけの A1 のブック（`publicSheet`。セルの ID・印・消した値の記録は出さない。計算は画面の
   * Web Worker がする。計算できない式の印が付いた式は、文字として出す）。
   */
  content:
    | {
        type: 'text'
        text: string
        /** 最初のタブ（タブが1つの文書と、前の画面のため）。 */
        blocks: PublicNode[]
        /** タブが2つ以上のときだけ: 全部のタブ（T2b-9）。名前は人が書いた文字。 */
        tabs?: { title: string; blocks: PublicNode[] }[]
      }
    | { type: 'board'; elements: PublicBoardElement[] }
    | { type: 'slides'; slides: PublicSlide[]; theme?: Partial<Theme>; css?: string }
    | { type: 'sheet'; book: PublicSheetBook }
    | { type: 'page'; format: PageFormat; source: string }
    | { type: 'unsupported' }
  /**
   * 添付の ID → 署名の道（`/s/~/f/…`。T2b-8）。中身に出る画像だけ（スライドは見えている画像だけ）。印を含まない。
   * 鍵が無いときは空（画面は、古い形のリンクなら印の道で取る）。
   */
  files: Record<string, string>
  /** 署名の道の期限（無ければ null）。画面は、これより前に答えを取り直す。 */
  filesExpireAt: string | null
  /**
   * 中身のオリジン（ページ・HTML のスライド・図の枠を描く所。無い配置は null）。`/api/config` と同じ値。公開リンクの画面は
   * これを使う（Cloudflare Access で守った配置では、サインインしていない人は `/api/config` を読めないため）。
   */
  contentOrigin: string | null
  /** 見せている版を保存した時刻。 */
  savedAt: string
  /** リンクの期限（無ければ null）。 */
  expiresAt: string | null
  /** 画面が「利用者が作った未検証の内容」と出すための印（SPEC 9.1、C7）。 */
  notice: 'unverified_user_content'
  /** 文書のページの幅（T2b-13。文書だけ。決めていなければ `normal`）。 */
  pageWidth?: PageWidth
  /**
   * ページだけ（TP-4。v07 4.5）: 作った組織の名前（帯に「作った組織」として出す）。人ごとの組織（personal）は、人の名前に
   * なりうるので出さない（null）。
   */
  orgName?: string | null
  /**
   * 通報の宛先（TC-3・A4。組織の管理者が設定したときだけ）。`https://` の URL か `mailto:`。画面は、帯に「通報する」を出す。
   */
  report?: string
  /**
   * サービスの運営への通報（TK-4。クラウド版だけ）。あれば、画面は帯に「通報する」を出し、理由を選んで `POST /s/~/report` に送る。
   * `reasons` は理由の言葉（並びの順）。OSS 版には無い。
   */
  reporting?: { reasons: string[] }
  /** 運営の確認の印で開いた（TK-4）。画面は「運営の確認用」の帯を出し、通報を出さない。 */
  review?: true
}

/** 公開リンクのシート（TS-4）。セルは 0 始まり。`input` は IronCalc に渡す形（文字は `'` 付き、式は A1）。 */
export interface PublicSheetBook {
  timezone: string
  sheets: {
    name: string
    rows: number
    cols: number
    cells: { row: number; col: number; input: string; numFmt?: NumFmt; blocked?: true }[]
    /** 書式（TS-5）: 位置 → 書式の文字（`b;fg=red`）。中身のないセルの塗りも入る。 */
    styles?: { row: number; col: number; style: string }[]
    /** 列の幅（TS-5）: 列の位置 → px（既定と違う列だけ）。 */
    widths?: { col: number; width: number }[]
  }[]
}

/** 公開リンクのスライド1枚（TL-5）。並びの順に並べる。ID・順の印・改訂番号・隠れた欄は持たない（L4）。 */
export type PublicSlide =
  | {
      layout: LayoutName
      /** 型が見せている欄（型の並びの順）。中身は無害な木。 */
      slots: { name: SlotName; nodes: PublicNode[] }[]
    }
  | {
      /** HTML のスライド（TG-2。SPEC_slides_ext 6.1）。**ソースは文字として渡すだけ**（画面が、中身のオリジンの枠へ渡す）。 */
      layout: 'html'
      html: string
      title: string
    }

/** 答えの `kind` に出す種類（ほかは出さない）。 */
const PUBLIC_KINDS: ReadonlySet<string> = new Set(['doc', 'board', 'slides', 'sheet', 'page'])

/** 本文の答えに足すヘッダー（覚えさせない、検索に載せない）。 */
export const PUBLIC_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
} as const

/** `inline` で返してよい添付の種類（中身で確かめた種類だけが `attachments.media_type` に入る。SPEC 9.2）。 */
export const INLINE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'video/mp4',
  'video/webm',
])

const HASH_PATTERN = /^[0-9a-f]{64}$/
const READABLE_FORMAT = /^yjs-update-v1(;|$)/

/** 経路が外に頼るもの。テストが、時計と R2 を差し替えられるように、引数にしてある。 */
export interface PublicRouteDeps {
  now: () => number
  bucket: (env: Bindings) => Pick<R2Bucket, 'get'>
  /** 上限の差し込み口（TK-2。プランを下げた後に越えた公開リンクを止める。テストが替える。無ければ本物の差し込み口）。 */
  limits?: () => LimitsSlot | null
  /** 運営の止めと通報の差し込み口（TK-4。テストが替える。無ければ本物の差し込み口）。 */
  moderation?: () => ModerationSlot | null
}

export const PUBLIC_ROUTE_DEPS: PublicRouteDeps = {
  now: () => Date.now(),
  bucket: (env) => env.FILES,
  limits: () => limitsSlot(),
}

type Ctx = Context<AppEnv>
const iso = (ms: number): string => new Date(ms).toISOString()

// ---------------------------------------------------------------------------------------------
// 文（どれも、印のハッシュから引く。判定の材料と同じ1回の問い合わせに入れる）
// ---------------------------------------------------------------------------------------------

/** リンクが指す版（固定の版、または今の版）の行と、題・種類。 */
function linkedVersionStmt(db: DrizzleD1Database, tokenHash: string) {
  return db
    .select({
      artifactId: versions.artifactId,
      versionNo: versions.versionNo,
      storageKey: versions.storageKey,
      contentHash: versions.contentHash,
      contentFormat: versions.contentFormat,
      savedAt: versions.createdAt,
      // 題（直しの一覧の 11。SPEC 9.1「公開リンクの決まり」）: 固定の版のリンクは、その版を写したときの題
      // （後で変えた題を見せない）。最新のリンクは、今の題。固定の版で題の列が空（移行 0003 の前に写した版、
      // または写すときに入れ損ねた版）なら、**今の題で代えず、題なし（null）で返す**。今の題で埋めると、
      // 入れ損ねたときに、黙って後の題が見えてしまうため（仕様設計の決め）。画面は決まった言葉を出す。
      title: sql<
        string | null
      >`CASE WHEN ${shares.pinnedVersion} IS NULL THEN ${artifacts.title} ELSE ${versions.title} END`,
      kind: artifacts.kind,
      pageWidth: artifacts.pageWidth,
      // ページの帯の「作った組織」（TP-4）。人ごとの組織（持ち主の列がある組織。表の CHECK で personal と同じ）は出さない。
      orgName: sql<
        string | null
      >`(SELECT CASE WHEN ${orgs.personalOwnerId} IS NOT NULL THEN NULL ELSE ${orgs.name} END FROM ${orgs} WHERE ${orgs.id} = ${artifacts.orgId})`.as(
        'page_org_name',
      ),
      // 通報の宛先（TC-3。読むのは authz/org-settings.ts の列だけ。整えるのも、そこの決まりで）。
      reportContact: sql<unknown>`${reportContactOfOrgSql(sql`"artifacts"."org_id"`)}`.as('org_report_to'),
    })
    .from(shares)
    .innerJoin(artifacts, eq(artifacts.id, shares.artifactId))
    .innerJoin(
      versions,
      and(
        eq(versions.artifactId, artifacts.id),
        eq(versions.versionNo, sql`COALESCE(${shares.pinnedVersion}, ${artifacts.currentVersion})`),
      ),
    )
    .where(and(eq(shares.linkTokenHash, tokenHash), eq(shares.subjectType, 'link')))
    .limit(1)
}

/**
 * リンクが指す版に付いた、その中身の添付。`key` は中身のハッシュ（64字）か、添付の ID（ハッシュの頭の32字。
 * 文書の画像が指すもの。lib/attachments.ts）。どちらも、その版の行だけから引く（「その版の添付だけ」）。
 */
function linkedAttachmentStmt(db: DrizzleD1Database, tokenHash: string, key: string) {
  const { lo, hi } = hashRangeOf(key)
  const match =
    key.length === 64
      ? eq(attachments.contentHash, key)
      : and(gte(attachments.contentHash, lo), lt(attachments.contentHash, hi))
  return db
    .select({
      artifactId: attachments.artifactId,
      versionNo: attachments.versionNo,
      contentHash: attachments.contentHash,
      mediaType: attachments.mediaType,
      sizeBytes: attachments.sizeBytes,
      kind: artifacts.kind,
      // スライドは、その版の中身を読んで、見えている画像かを確かめる（TL-4a）。
      // 名前が重ならないように別名をつける（D1 の batch は列を名前で拾う）。
      versionKey: sql<string>`${versions.storageKey}`.as('version_storage_key'),
      versionHash: sql<string>`${versions.contentHash}`.as('version_content_hash'),
      versionFormat: sql<string>`${versions.contentFormat}`.as('version_content_format'),
    })
    .from(shares)
    .innerJoin(artifacts, eq(artifacts.id, shares.artifactId))
    .innerJoin(
      versions,
      and(
        eq(versions.artifactId, artifacts.id),
        eq(versions.versionNo, sql`COALESCE(${shares.pinnedVersion}, ${artifacts.currentVersion})`),
      ),
    )
    .innerJoin(
      attachments,
      and(
        eq(attachments.artifactId, artifacts.id),
        eq(attachments.versionNo, sql`COALESCE(${shares.pinnedVersion}, ${artifacts.currentVersion})`),
        match,
      ),
    )
    .where(and(eq(shares.linkTokenHash, tokenHash), eq(shares.subjectType, 'link')))
    .limit(1)
}

// ---------------------------------------------------------------------------------------------
// 中身を読める形にする
// ---------------------------------------------------------------------------------------------

/**
 * シートの公開の中身（TS-4）: 今の値だけの A1 のブック。部屋の「計算できない式」の印（今の式と指紋が同じもの）が付いた
 * 式は、文字として出す（S22: 公開リンクの画面でも、計算の前に外す）。セルの ID と指紋は出さない。
 */
function publicLooks(
  doc: Y.Doc,
  sv: ReturnType<typeof readBookView>['sheets'][number] | undefined,
): Pick<PublicSheetBook['sheets'][number], 'styles' | 'widths'> {
  if (!sv) return {}
  const styles: NonNullable<PublicSheetBook['sheets'][number]['styles']> = []
  for (const [k, st] of readStyles(doc, sv.id)) {
    const c = parseCellKey(k)!
    const row = sv.rows.index.get(c.rowId)
    const col = sv.cols.index.get(c.colId)
    if (row !== undefined && col !== undefined) styles.push({ row, col, style: styleCode(st) })
  }
  const widths: NonNullable<PublicSheetBook['sheets'][number]['widths']> = []
  for (const [colId, width] of readColWidths(doc, sv.id)) {
    const col = sv.cols.index.get(colId)
    if (col !== undefined) widths.push({ col, width })
  }
  styles.sort((a, b) => a.row - b.row || a.col - b.col)
  widths.sort((a, b) => a.col - b.col)
  return { ...(styles.length ? { styles } : {}), ...(widths.length ? { widths } : {}) }
}

export function publicSheet(doc: Y.Doc): PublicSheetBook {
  const book = readA1Book(doc)
  const marked = excludeCells(book, new Set(knownCrashPositions(book, readCrashMarks(doc))))
  const view = readBookView(doc)
  return {
    timezone: marked.timezone,
    sheets: marked.sheets.map((s, i) => ({
      ...publicLooks(doc, view.sheets[i]),
      name: s.name,
      rows: s.rows,
      cols: s.cols,
      cells: s.cells.map((c) => ({
        row: c.row,
        col: c.col,
        input: c.input,
        ...(c.numFmt ? { numFmt: c.numFmt } : {}),
        ...(c.blocked?.length ? { blocked: true as const } : {}),
      })),
    })),
  }
}

/**
 * 版の写し（Yjs の更新）を、見えている中身だけにする（T2a-2）。文書は、形（エディター・段1の素の文字）を中身で
 * 見分けて節の並びにし（doc/read/tabs.ts）、タブごとに無害な木にする（2つ以上なら `tabs` に全部。T2b-9）。ボードは、決まりに合う生きた要素だけを、
 * 決まった項目だけで返す（T3a-2）。
 */
export function readableContent(kind: string, format: string, bytes: Uint8Array): PublicView['content'] {
  if (!READABLE_FORMAT.test(format)) throw new Error('public: unknown version format')
  if (kind === 'board') return { type: 'board', elements: publicBoard(bytes) }
  if (kind === 'slides') return { type: 'slides', ...withVersionDoc(bytes, publicSlidesContent) }
  if (kind === 'sheet') return { type: 'sheet', book: withVersionDoc(bytes, (doc) => publicSheet(doc)) }
  // ページ（TP-4）: 形とソース（文字のまま。無害にしない。画面は、中身のオリジンの枠にだけ渡す。v07 4.3・4.5）。
  if (kind === 'page') return { type: 'page', ...withVersionDoc(bytes, (doc) => readPage(doc)) }
  if (kind !== 'doc') throw new Error('public: unknown kind')
  const tabs = withVersionDoc(bytes, (doc) =>
    readDocContent(doc).tabs.map((tab) => ({ title: tab.title, blocks: publicTree(tab.nodes) })),
  )
  const blocks = tabs[0]?.blocks ?? []
  const text = tabs.map((tab) => nodesToPlainText(tab.blocks)).join('\n\n')
  return tabs.length > 1 ? { type: 'text', text, blocks, tabs } : { type: 'text', text, blocks }
}

/**
 * 版の写しの文書から、スライドの公開の中身（スライドとデッキの決まり）。型のスライドを閉じた後（版 5。TJ-10）は、型のスライドの
 * 版も、写しのまま HTML へ移し替えてから読む（保存はしない。移し替えられなければ `SlidesReadConvertError` を投げる。呼ぶ側は
 * 今の「読めない」の答えを返す）。`doc` は使い捨ての写し。
 */
export function publicSlidesContent(doc: Y.Doc): { slides: PublicSlide[]; theme: Partial<Theme>; css: string } {
  if (workerHtmlOnly() && hasLayoutSlides(doc)) {
    const plan = convertLayoutSlides(doc)
    // 移せない版は、型のまま出さない（版 5 の画面は型を描かない）。呼ぶ側の「読めない」に流す（5.5-7）。
    if (!plan.ok) throw new SlidesReadConvertError(plan.cause)
  }
  return { slides: publicSlides(doc), ...publicDeck(doc) }
}

/**
 * スライドの文書から、公開リンクに出す中身（TL-5。L4）。生きたスライドの、型が見せている欄だけ（`readSlidesState` が選ぶ）。
 * 欄の中身は `publicTree` を通す（決まった節・書式・属性だけ。ブロックの ID は落とす）。
 */
export function publicSlides(doc: Y.Doc): PublicSlide[] {
  return readSlidesState(doc, () => 0).slides.map(
    (slide): PublicSlide =>
      slide.layout === 'html'
        ? { layout: 'html', html: slide.html ?? '', title: slide.title ?? '' }
        : {
            layout: slide.layout,
            slots: slide.slots.map((slot) => ({ name: slot.name, nodes: publicTree(slot.nodes) })),
          },
  )
}

/** スライドの公開の中身の、デッキの決まり（テーマの既定と違うキーと、共通の CSS。TG-2）。 */
export function publicDeck(doc: Y.Doc): { theme: Partial<Theme>; css: string } {
  const s = readSlidesState(doc, () => 0)
  // 共通の CSS は HTML のスライドにだけ効く。HTML のスライドが無ければ、CSS も、CSS が指す添付も出さない（R2）。
  const css = s.slides.some((x) => x.layout === 'html') ? s.css : ''
  return { theme: s.theme, css }
}

/**
 * スライドの版の中身で、見えている画像の添付の ID（TL-4a）。**公開の中身の答え（`publicSlides`）に出る画像だけ**（TL-5。
 * 中身の答えと添付の経路が、同じ選び方で同じ組を見る。L11 (b)）。ハッシュから作った形（32桁、小文字）だけ。
 */
export function visibleSlideImageRefs(bytes: Uint8Array): Set<string> {
  const content = withVersionDoc(bytes, publicSlidesContent)
  return new Set(contentImageRefs({ type: 'slides', ...content }))
}

/**
 * 公開の中身の答えに出る画像の添付の ID（T2b-8。署名の道を作る組）。文書は木の画像、スライドは見えている欄の画像
 * （`visibleSlideImageRefs` と同じ選び方）。ボード・シート・ページは、まだ無い。
 */
export function contentImageRefs(content: PublicView['content']): string[] {
  const seen = new Set<string>()
  const addRef = (ref: string) => {
    if (isAttachmentId(ref) && ATTACHMENT_REF_RE.test(ref.toLowerCase())) seen.add(ref.toLowerCase())
  }
  const walk = (nodes: readonly PublicNode[]) => {
    for (const n of nodes) {
      if (n.type === 'image') {
        const ref = n.attrs?.attachment
        if (typeof ref === 'string' && isAttachmentId(ref) && ATTACHMENT_REF_RE.test(ref.toLowerCase())) {
          seen.add(ref.toLowerCase())
        }
      }
      if (n.content) walk(n.content)
    }
  }
  if (content.type === 'text')
    for (const nodes of content.tabs?.map((tab) => tab.blocks) ?? [content.blocks]) walk(nodes)
  if (content.type === 'slides') {
    for (const slide of content.slides) {
      if (slide.layout === 'html') {
        for (const id of htmlAttachmentIds(slide.html)) addRef(id)
        continue
      }
      for (const slot of slide.slots) walk(slot.nodes)
    }
    for (const id of htmlAttachmentIds(content.css ?? '')) addRef(id)
  }
  return [...seen]
}

/** 版の中身のハッシュ → 見えている画像の ID（版の中身は変わらないので、覚えてよい）。少しだけ持つ。 */
const VISIBLE_CACHE_MAX = 32
const visibleCache = new Map<string, Set<string>>()

function rememberVisible(hash: string, refs: Set<string>): void {
  visibleCache.delete(hash)
  visibleCache.set(hash, refs)
  while (visibleCache.size > VISIBLE_CACHE_MAX) {
    const oldest = visibleCache.keys().next().value
    if (oldest === undefined) break
    visibleCache.delete(oldest)
  }
}

/** テスト用: 覚えた組を捨てる。 */
export function forgetVisibleSlideImages(): void {
  visibleCache.clear()
}

// ---------------------------------------------------------------------------------------------
// 経路
// ---------------------------------------------------------------------------------------------

/** 公開リンクの答え（どの理由でも同じ）。 */
const linkUnavailable = (c: Ctx) => {
  const { status, body } = denyResponse({ ok: false, status: 404, reason: 'not_found', detail: 'link_unknown' })
  return c.json(body, status)
}

/**
 * 運営が止めた公開リンクの答え（TK-4。SPEC 7.4）。ほかの理由の「このリンクは使えません」と分け、画面が「運営の判断で
 * 止まっています」と出す。理由の言葉と、持ち主・組織は出さない。
 */
const linkHeld = (c: Ctx) =>
  c.json(
    apiError(
      'link_held',
      'This public link was stopped by the service operator.',
      'Ask the person who shared it. The owner can still open it.',
    ),
    API_STATUS.notFound,
  )

/** 通報の本文（理由の言葉と、任意の書き添え）の上限。 */
export const REPORT_NOTE_MAX_CHARS = 1000
/** 通報の要求の本文の上限（書き添え 1000 字を UTF-8 で入れても足りる）。 */
export const REPORT_BODY_MAX_BYTES = 8 * 1024

const reportTooLarge = (c: Ctx) =>
  c.json(
    apiError('too_large', 'The report is too large.', 'Shorten the note, then send it again.'),
    API_STATUS.tooLarge,
  )

const contentUnavailable = (c: Ctx) =>
  c.json(
    apiError('content_unavailable', 'We could not read this right now.', 'Try again in a moment.'),
    API_STATUS.unavailable,
  )

/** 画面ではなく、JSON を求めている要求か。 */
function wantsJson(c: Ctx): boolean {
  const accept = c.req.header('Accept') ?? ''
  return /\bapplication\/json\b/i.test(accept) && !/\btext\/html\b/i.test(accept)
}

/** 回数の制限（接続元の IP ごと）。束ねが無い・確かめられないときは、通さない。 */
const publicLimit = createMiddleware<AppEnv>(async (c, next) => {
  const limiter = c.env.RL_PUBLIC
  const unavailable = (detail: string) => {
    console.warn('public link refused:', detail)
    return c.json(
      apiError('rate_limit_unavailable', 'We could not check the request rate.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
  if (!limiter) return unavailable('rate_limit_binding_missing')
  let success: boolean
  try {
    ;({ success } = await limiter.limit({ key: `public:${c.req.header('CF-Connecting-IP') ?? 'unknown'}` }))
  } catch {
    return unavailable('rate_limit_check_failed')
  }
  if (!success) {
    return c.json(
      apiError('rate_limited', 'Too many requests in a short time.', 'Wait a minute, then try again.'),
      API_STATUS.tooMany,
      { 'Retry-After': '60' },
    )
  }
  await next()
})

/** 印を、ハッシュにする（長すぎるものは null。形が違っても、正しい長さまでは同じように引く）。 */
async function tokenHashOf(token: string): Promise<string | null> {
  if (token.length === 0 || token.length > LINK_TOKEN_MAX_CHARS) return null
  return sha256Hex(token)
}

export function createPublicRoutes(deps: PublicRouteDeps = PUBLIC_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  // どの答えにも（画面に渡したものにも）、覚えさせない・検索に載せない、を付ける。
  app.use('*', async (c, next) => {
    await next()
    for (const [name, value] of Object.entries(PUBLIC_HEADERS)) c.res.headers.set(name, value)
    c.res.headers.append('Vary', 'Accept')
  })

  // -------------------------------------------------------------------------------------------
  // 新しい形（T2b-8）: 印はヘッダーで受ける。添付は署名の道。
  // （`/~/…` を、古い `/:token/…` より先に置く。`~` は印の字に無いので、もともと重ならない。）
  // -------------------------------------------------------------------------------------------
  app.get(`${NEW_FORM_PREFIX}/content`, publicLimit, async (c) => {
    c.res.headers.append('Vary', LINK_TOKEN_HEADER)
    return linkedContent(c, c.req.header(LINK_TOKEN_HEADER) ?? '')
  })

  app.get(`${NEW_FORM_PREFIX}/f/:grant`, publicLimit, async (c) => {
    const checked = await readLinkKeys(c.env)
    if (!checked.ok) return linkUnavailable(c)
    const grant = await openFileGrant(checked.keys, c.req.param('grant'), deps.now())
    // 形が違う・鍵が合わない・期限の後は、どれも同じ 404。
    if (grant === null) return linkUnavailable(c)
    return linkedAttachment(c, grant.tokenHash, grant.attachment, {
      artifactId: grant.artifactId,
      versionNo: grant.versionNo,
    })
  })

  // 運営の確認の印で開いたときの添付（TK-4）。`<img>` はヘッダーを送れないので、確認の印（10分。運営の人だけに出す）を道に
  // 入れる。運営の止めは見ない。ほかの判定は、いつもどおり毎回。
  app.get(`${NEW_FORM_PREFIX}/rf/:grant/:hash`, publicLimit, async (c) => {
    const tokenHash = await reviewTokenHash(c, c.req.param('grant'))
    if (tokenHash === null) return linkUnavailable(c)
    return linkedAttachment(c, tokenHash, c.req.param('hash').toLowerCase(), null, { review: true })
  })

  // 通報（TK-4。クラウド版だけ）。印はヘッダーで受ける（古い形のリンクの画面も、ヘッダーで送る）。判定の通る公開リンクだけ。
  // **通報は、公開を止めない**（数がいくつでも。止めるのは運営の人）。回数の上限は、接続元ごとの RL_PUBLIC と、差し込み口の数え。
  app.post(`${NEW_FORM_PREFIX}/report`, publicLimit, async (c) => {
    const slot = moderation()
    if (!slot) return linkUnavailable(c)
    c.res.headers.append('Vary', LINK_TOKEN_HEADER)
    // 本文の大きさを先に見る（レビュー TK-4。読む前に断る）。
    const declared = Number(c.req.header('Content-Length') ?? '0')
    if (!Number.isFinite(declared) || declared > REPORT_BODY_MAX_BYTES) return reportTooLarge(c)
    let body: unknown
    try {
      const text = await c.req.text()
      if (new TextEncoder().encode(text).length > REPORT_BODY_MAX_BYTES) return reportTooLarge(c)
      body = JSON.parse(text)
    } catch {
      body = null
    }
    const input = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    const reason = typeof input.reason === 'string' ? input.reason : ''
    const rawNote = input.note === undefined || input.note === null ? '' : input.note
    if (!slot.reportReasons.includes(reason) || typeof rawNote !== 'string' || rawNote.length > REPORT_NOTE_MAX_CHARS) {
      return c.json(
        apiError(
          'invalid_report',
          'Choose a reason. The note can be up to 1000 characters.',
          'Fix the form, then send it again.',
        ),
        API_STATUS.unprocessable,
      )
    }
    const token = c.req.header(LINK_TOKEN_HEADER) ?? ''
    if (token.startsWith(REVIEW_TOKEN_PREFIX)) return linkUnavailable(c)
    const tokenHash = await tokenHashOf(token)
    if (tokenHash === null) return linkUnavailable(c)
    const db = c.get('db')
    const { facts } = await collectLinkFacts(db, tokenHash)
    const now = deps.now()
    const decision = decideLink(facts, now)
    if (!decision.ok) return linkUnavailable(c)
    let result: Awaited<ReturnType<ModerationSlot['receiveReport']>>
    try {
      result = await slot.receiveReport({
        env: c.env as unknown as Record<string, unknown>,
        db,
        shareId: decision.shareId,
        artifactId: decision.artifactId,
        versionNo: decision.versionNo,
        reason,
        note: rawNote.trim() === '' ? null : rawNote.trim(),
        client: c.req.header('CF-Connecting-IP') ?? 'unknown',
        now,
      })
    } catch {
      console.error('public link: a report could not be saved')
      return contentUnavailable(c)
    }
    if (result === 'limited') {
      return c.json(
        apiError('rate_limited', 'Too many reports in a short time.', 'Wait a while, then try again.'),
        API_STATUS.tooMany,
        { 'Retry-After': '3600' },
      )
    }
    if (result === 'invalid') {
      return c.json(
        apiError(
          'invalid_report',
          'Choose a reason. The note can be up to 1000 characters.',
          'Fix the form, then send it again.',
        ),
        API_STATUS.unprocessable,
      )
    }
    return c.json({ ok: true }, 202)
  })

  // 新しい形の道で、ほかの道は無い（画面に渡さない）。
  app.all(`${NEW_FORM_PREFIX}/*`, (c) => linkUnavailable(c))
  app.all(NEW_FORM_PREFIX, (c) => linkUnavailable(c))

  // -------------------------------------------------------------------------------------------
  // 古い形: リンクが指す版の、題と中身
  // -------------------------------------------------------------------------------------------
  app.get('/:token', async (c, next) => {
    if (!wantsJson(c)) return next() // 画面に渡す
    let allowed = false
    const refused = await publicLimit(c, async () => {
      allowed = true
    })
    if (!allowed) return refused ?? contentUnavailable(c)
    return linkedContent(c, c.req.param('token') ?? '')
  })

  /**
   * プランを下げて越えた分の公開リンク（新しいものから）と、プランで作れない種類のリンクは止める（TK-2。SPEC 7.2）。
   * 答えはほかの理由と同じ「このリンクは使えません」。差し込み口が無い（OSS 版）ときは何も読まない。
   */
  async function pausedByPlan(c: Ctx, facts: LinkFacts | null): Promise<boolean> {
    const slot = (deps.limits ?? limitsSlot)()
    if (!slot || !facts?.orgId) return false
    const paused = await planPausedLinks(
      c.env,
      c.get('db'),
      { orgId: facts.orgId, kind: facts.kind ?? '', shareIds: [facts.shareId] },
      slot,
    )
    return paused.has(facts.shareId)
  }

  /** 運営の止めと通報の差し込み口（TK-4）。 */
  function moderation(): ModerationSlot | null {
    return (deps.moderation ?? moderationSlot)()
  }

  /**
   * 運営の確認の印（TK-4）を開いて、その公開リンクの印のハッシュを返す（D1 の公開リンクの行から）。開けない・期限の後・
   * 差し込み口が無い（OSS 版）・公開リンクの行でない、はどれも null。
   */
  async function reviewTokenHash(c: Ctx, grant: string): Promise<string | null> {
    const slot = moderation()
    if (!slot || grant.length === 0 || grant.length > 1024) return null
    let shareId: string | null
    try {
      shareId = await slot.openReviewGrant(c.env as unknown as Record<string, unknown>, grant, deps.now())
    } catch {
      shareId = null
    }
    if (shareId === null) return null
    const rows = await c
      .get('db')
      .select({ hash: shares.linkTokenHash })
      .from(shares)
      .where(and(eq(shares.id, shareId), eq(shares.subjectType, 'link')))
      .limit(1)
    const hash = rows[0]?.hash
    return typeof hash === 'string' && HASH_PATTERN.test(hash) ? hash : null
  }

  /** 運営の止め（TK-4）。止まっていれば答え（止めた・確かめられない）、止まっていなければ null。 */
  async function heldAnswer(c: Ctx, shareId: string): Promise<Response | null> {
    const hold = await linkHoldOf(c.env, c.get('db'), shareId, moderation())
    if (hold === null) return null
    return hold === 'unavailable' ? contentUnavailable(c) : linkHeld(c)
  }

  /** リンクが指す版の、題と中身を答える。 */
  async function linkedContent(c: Ctx, token: string): Promise<Response> {
    // 運営の確認の印（TK-4）は、新しい形のヘッダーでだけ受ける。
    const review = token.startsWith(REVIEW_TOKEN_PREFIX) && c.req.path.endsWith(`${NEW_FORM_PREFIX}/content`)
    const reviewGrant = review ? token.slice(REVIEW_TOKEN_PREFIX.length) : null
    const tokenHash = reviewGrant !== null ? await reviewTokenHash(c, reviewGrant) : await tokenHashOf(token)
    if (tokenHash === null) return linkUnavailable(c)
    const db = c.get('db')
    const { facts, extras } = await collectLinkFacts(db, tokenHash, linkedVersionStmt(db, tokenHash))
    const now = deps.now()
    const decision = decideLink(facts, now)
    const row = extras[0][0]
    // 判定が通り、読んだ版の行が、判定の答えと同じ版であるときだけ。
    if (!decision.ok || !row || row.artifactId !== decision.artifactId || row.versionNo !== decision.versionNo) {
      return linkUnavailable(c)
    }
    // 順に見る: 運営の止め（TK-4）→ プランの止め（TK-2）。固定の版のリンクも、最新のリンクも、ここで止まる。
    // 運営の確認の印で開いたとき（通報を確かめる）は、どちらも見ない。
    if (reviewGrant === null) {
      const held = await heldAnswer(c, decision.shareId)
      if (held) return held
      if (await pausedByPlan(c, facts)) return linkUnavailable(c)
    }
    let bytes: Uint8Array
    try {
      const object = await deps.bucket(c.env).get(row.storageKey)
      if (!object) {
        console.error('public link: the version content is missing')
        return contentUnavailable(c)
      }
      bytes = new Uint8Array(await object.arrayBuffer())
    } catch {
      console.error('public link: reading the version content failed')
      return contentUnavailable(c)
    }
    if ((await sha256HexOfBytes(bytes)) !== row.contentHash) {
      console.error('public link: the version content does not match its hash')
      return contentUnavailable(c)
    }
    let content: PublicView['content']
    try {
      content = readableContent(row.kind, row.contentFormat, bytes)
    } catch {
      console.error('public link: the version content could not be read')
      return contentUnavailable(c)
    }
    const { files, filesExpireAt } =
      reviewGrant !== null
        ? reviewFiles(content, reviewGrant)
        : await signFiles(c, content, {
            tokenHash,
            artifactId: row.artifactId,
            versionNo: row.versionNo,
            now,
          })
    const view: PublicView = {
      title: row.title,
      kind: PUBLIC_KINDS.has(row.kind) ? (row.kind as PublicView['kind']) : 'doc',
      content,
      files,
      filesExpireAt,
      contentOrigin: contentOriginOf(c.env),
      savedAt: iso(row.savedAt),
      expiresAt: decision.expiresAt === null ? null : iso(decision.expiresAt),
      notice: 'unverified_user_content',
    }
    // 文書のページの幅（T2b-13）。幅は版に入らない文書の設定なので、固定の版のリンクでも今の幅（仮の決め）。
    if (view.kind === 'doc') view.pageWidth = pageWidthOf(row.pageWidth)
    // 利用者が作ったものの帯の組織の名前（TP-4。TG-5: HTML のスライドを含むデッキも、ページと同じ帯を出す）。
    const userMade =
      view.kind === 'page' || (content.type === 'slides' && content.slides.some((s) => s.layout === 'html'))
    if (userMade) view.orgName = typeof row.orgName === 'string' && row.orgName.trim() ? row.orgName : null
    const report = reportHrefOf(row.reportContact)
    if (reviewGrant !== null) {
      view.review = true
    } else {
      if (report !== null) view.report = report
      const slot = moderation()
      if (slot) view.reporting = { reasons: [...slot.reportReasons] }
    }
    return c.json(view)
  }

  /** 運営の確認の印で開いたときの添付の道（TK-4。確認の印の期限が、そのまま道の期限）。 */
  function reviewFiles(
    content: PublicView['content'],
    grant: string,
  ): { files: Record<string, string>; filesExpireAt: string | null } {
    const files: Record<string, string> = {}
    for (const attachment of contentImageRefs(content)) {
      files[attachment] = `/s${NEW_FORM_PREFIX}/rf/${encodeURIComponent(grant)}/${attachment}`
    }
    return { files, filesExpireAt: null }
  }

  /** 中身に出る画像ごとに、署名の道を作る（鍵が無ければ空。記録に出す）。 */
  async function signFiles(
    c: Ctx,
    content: PublicView['content'],
    at: { tokenHash: string; artifactId: string; versionNo: number; now: number },
  ): Promise<{ files: Record<string, string>; filesExpireAt: string | null }> {
    const refs = contentImageRefs(content)
    if (refs.length === 0) return { files: {}, filesExpireAt: null }
    const checked = await readLinkKeys(c.env)
    if (!checked.ok) {
      console.warn('public link: attachments are not signed:', checked.detail)
      return { files: {}, filesExpireAt: null }
    }
    const keys: LinkKeys = checked.keys
    const expiresAt = at.now + FILE_URL_TTL_MS
    const files: Record<string, string> = {}
    for (const attachment of refs) {
      const grant = await signFileGrant(keys, {
        tokenHash: at.tokenHash,
        artifactId: at.artifactId,
        versionNo: at.versionNo,
        attachment,
        expiresAt,
      })
      files[attachment] = `/s${NEW_FORM_PREFIX}/f/${grant}`
    }
    return { files, filesExpireAt: iso(expiresAt) }
  }

  // -------------------------------------------------------------------------------------------
  // 古い形: その版の添付（毎回、リンクを判定する）
  // -------------------------------------------------------------------------------------------
  app.get('/:token/attachments/:hash', publicLimit, async (c) => {
    const tokenHash = await tokenHashOf(c.req.param('token'))
    if (tokenHash === null) return linkUnavailable(c)
    return linkedAttachment(c, tokenHash, c.req.param('hash').toLowerCase(), null)
  })

  /**
   * リンク（印のハッシュ）が指す版の添付を答える。毎回リンクを判定する。`expect` があれば（署名の道）、判定が指す
   * アーティファクト・版が、署名と同じときだけ（別のアーティファクト・別の版・「最新」が進んだ後は断る）。
   */
  async function linkedAttachment(
    c: Ctx,
    tokenHash: string,
    key: string,
    expect: { artifactId: string; versionNo: number } | null,
    options: { review?: boolean } = {},
  ): Promise<Response> {
    if (!(HASH_PATTERN.test(key) || ATTACHMENT_REF_RE.test(key))) return linkUnavailable(c)
    const db = c.get('db')
    const { facts, extras } = await collectLinkFacts(db, tokenHash, linkedAttachmentStmt(db, tokenHash, key))
    const decision = decideLink(facts, deps.now())
    const row = extras[0][0]
    if (!decision.ok || !row || row.artifactId !== decision.artifactId || row.versionNo !== decision.versionNo) {
      return linkUnavailable(c)
    }
    if (expect !== null && (expect.artifactId !== row.artifactId || expect.versionNo !== row.versionNo)) {
      return linkUnavailable(c)
    }
    // 順に見る: 運営の止め（TK-4）→ プランの止め（TK-2）。添付も毎回（署名の道の期限の内でも、止めた後は出さない）。
    if (!options.review) {
      const held = await heldAnswer(c, decision.shareId)
      if (held) return held
      if (await pausedByPlan(c, facts)) return linkUnavailable(c)
    }
    if (row.kind === 'slides') {
      const shown = await visibleInVersion(c, row)
      if (shown === 'unavailable') return contentUnavailable(c)
      if (!shown.has(attachmentIdOf(row.contentHash))) return linkUnavailable(c)
    } else if (row.kind !== 'doc') {
      // 文書とスライドのほかに、添付の行は無い（上げる経路が断る）。あっても出さない。
      return linkUnavailable(c)
    }
    let object: R2ObjectBody | null
    try {
      object = await deps.bucket(c.env).get(contentKey(row.contentHash))
    } catch {
      console.error('public link: reading an attachment failed')
      return contentUnavailable(c)
    }
    if (!object) {
      console.error('public link: an attachment content is missing')
      return contentUnavailable(c)
    }
    const inline = INLINE_MEDIA_TYPES.has(row.mediaType)
    return new Response(object.body, {
      status: 200,
      headers: {
        'Content-Type': inline ? row.mediaType : 'application/octet-stream',
        'Content-Disposition': inline ? 'inline' : 'attachment',
        'Content-Length': String(object.size),
      },
    })
  }

  /** スライドの版で、見えている画像の ID（読めなければ 'unavailable'）。 */
  async function visibleInVersion(
    c: Ctx,
    row: { versionKey: string; versionHash: string; versionFormat: string },
  ): Promise<Set<string> | 'unavailable'> {
    const known = visibleCache.get(row.versionHash)
    if (known) {
      rememberVisible(row.versionHash, known)
      return known
    }
    if (!READABLE_FORMAT.test(row.versionFormat)) return 'unavailable'
    let bytes: Uint8Array
    try {
      const object = await deps.bucket(c.env).get(row.versionKey)
      if (!object) {
        console.error('public link: the version content is missing')
        return 'unavailable'
      }
      bytes = new Uint8Array(await object.arrayBuffer())
    } catch {
      console.error('public link: reading the version content failed')
      return 'unavailable'
    }
    if ((await sha256HexOfBytes(bytes)) !== row.versionHash) {
      console.error('public link: the version content does not match its hash')
      return 'unavailable'
    }
    let refs: Set<string>
    try {
      refs = visibleSlideImageRefs(bytes)
    } catch {
      console.error('public link: the version content could not be read')
      return 'unavailable'
    }
    rememberVisible(row.versionHash, refs)
    return refs
  }

  return app
}

export const publicLinks = createPublicRoutes()
