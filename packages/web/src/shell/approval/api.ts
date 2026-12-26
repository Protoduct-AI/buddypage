// 承認の画面が話す API（T1-8b。packages/api の routes/approvals.ts）。
// - GET  /api/approvals/:id           → { approval }
// - POST /api/approvals/:id/approve   → { approval, share, metaRev, url? }（`{ changeHash }` を送る）。文書の書き込み・
//   復元（T2a-13）・ボードの書き込み（T3a-4）は { approval, result }。人がブロックを打っている間は 409 `block_busy`（承認は待ちのまま）。
// - POST /api/approvals/:id/reject    → { approval }
// 答えの本文を読みたい（409 でも今の状態が入っている）ので、lib/api.ts ではなく、ここで fetch する。
// Cookie は同じオリジンなので付く。書き換えは JSON（サーバーの CSRF の守りは Origin を見る）。
import { memoGuard } from '@/lib/memo'

export type ShareRole = 'viewer' | 'commenter' | 'editor'
export type VersionChoice = 'latest' | 'current' | number
export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'expired' | 'invalid'

export interface SubjectView {
  type: 'user' | 'org' | 'link'
  name: string | null
  /** メール（オーナーにだけ見せる。無ければ null）。 */
  email: string | null
  /** 利用者の ID の頭8字（利用者のときだけ。似せた表示名と見分ける）。 */
  shortId: string | null
  outsider: boolean
}

export interface ShareTerms {
  role?: ShareRole
  version?: VersionChoice
  expiresAt?: string | null
}

/** 承認の画面に出す、触るブロックの前と後（T2a-13。Markdown の文字。画面は HTML にしない）。 */
export interface PreviewBlock {
  id: string | null
  tab: string
  before: string | null
  after: string | null
  moved?: true
  /** 新しく入る・動くブロックの直前のブロック（Markdown）。文書の先頭なら null。 */
  placedAfter?: string | null
  /** タブの行（T2b-9）: before・after はタブの名前。 */
  tabTitle?: true
}

/** ボードの要素1つの下見の行（T3a-4）。文字は人やエージェントが書いたもの（画面は文字として出す）。 */
export interface BoardChangeRow {
  id: string
  change: 'add' | 'edit' | 'move' | 'delete'
  /** 要素の種類（rectangle・text・frame・arrow など）。 */
  type: string
  /** 意味の単位の種類（note・section など）。人が描いた要素には無い。 */
  kind?: string
  text?: string
}

/** スライド1枚の下見の行（TL-3）。欄の文字は Markdown（人やエージェントが書いたもの。画面は文字として出す）。 */
export interface SlideChangeRow {
  slide: string
  change: 'add' | 'edit' | 'move' | 'delete'
  number: number
  layout: string
  layoutBefore?: string
  moved?: true
  /** `hidden`: 型が見せていない欄（中身は残り、型を替えると出る）。 */
  slots: { name: string; before: string | null; after: string | null; hidden?: true }[]
  /** 章の名前の変化（TQ-11）。 */
  chapter?: { before: string | null; after: string | null }
  /** HTML のスライドのソースの違う所（TG-3）。 */
  html?: PageHunk[]
}

/** テーマ・共通の CSS の変化（TG-3。サーバーの slides/ops/plan.ts の `DeckChange` と同じ形）。 */
export interface SlidesDeckChange {
  /** テーマのキーごとの前と後（値の JSON の文字。既定なら null）。 */
  theme?: { key: string; before: string | null; after: string | null }[]
  css?: PageHunk[]
}

/** シートの下見の1行（TS-3。サーバーの sheet/ops/plan.ts の `SheetChangeRow` と同じ形）。 */
export interface SheetChangeRow {
  sheet: string
  what:
    | 'value'
    | 'format'
    | 'style'
    | 'column_width'
    | 'insert_rows'
    | 'delete_rows'
    | 'insert_columns'
    | 'delete_columns'
    | 'add_sheet'
    | 'rename_sheet'
    | 'delete_sheet'
    | 'clear_marks'
  /** 値・形: `B2`・`A1:C3`。行: `3:4`。列: `C:D`。 */
  cell?: string
  before?: string | null
  after?: string | null
  /** 一緒に消える中身のあるセルの数（行・列・シートを消すとき）、外す印の数。 */
  cells?: number
}

export interface SheetSummaryView {
  cells: number
  formats: number
  rows_inserted: number
  rows_deleted: number
  columns_inserted: number
  columns_deleted: number
  sheets_added: number
  sheets_renamed: number
  sheets_deleted: number
  marks_cleared: number
  /** TS-5。前に保存した承認には無い。 */
  styles?: number
  column_widths?: number
}

/** ページのソースの「違う所」1つ（TP-3。サーバーの page/ops/diff.ts の `PageHunk` と同じ形）。 */
export interface PageHunk {
  line: number
  lineAfter: number
  context_before: string
  removed: string
  added: string
  context_after: string
  clipped_before?: true
  clipped_after?: true
  /** 大きすぎて、字の単位で絞れなかった。 */
  coarse?: true
}

export type InvalidReason =
  | 'changed'
  | 'meta_rev_changed'
  | 'agent_access_changed'
  | 'share_gone'
  | 'content_changed'
  | 'refused'

export interface ApprovalView {
  id: string
  state: ApprovalState
  invalidReason: InvalidReason | null
  /** 承認済みだが、実行されなかった（サーバーが落ちた）。もう1度頼んでもらう。 */
  notCarriedOut: boolean
  artifact: { id: string; title: string; kind: string }
  requester: { via: string; agentName: string | null; onBehalfOf: string | null }
  change:
    | {
        kind: 'add'
        subject: SubjectView
        after: { role: ShareRole; version: VersionChoice; expiresAt: string | null }
      }
    | {
        kind: 'update'
        shareId: string
        subject: SubjectView
        before: { role: ShareRole; version: 'latest' | number; expiresAt: string | null }
        after: ShareTerms
      }
    | { kind: 'doc.edit'; baseVersion: number; blocks: PreviewBlock[] }
    | { kind: 'version.restore'; restoredFrom: number; blocks: PreviewBlock[]; truncated: boolean; omitted: number }
    | {
        kind: 'board.edit'
        create: boolean
        baseVersion: number | null
        changes: BoardChangeRow[]
        summary: { added: number; edited: number; moved: number; deleted: number }
      }
    | {
        kind: 'slides.edit'
        create: boolean
        baseVersion: number | null
        changes: SlideChangeRow[]
        summary: { added: number; edited: number; moved: number; deleted: number }
        deck?: SlidesDeckChange
      }
    | {
        kind: 'sheet.edit'
        create: boolean
        baseVersion: number | null
        changes: SheetChangeRow[]
        summary: SheetSummaryView
      }
    | {
        kind: 'page.edit'
        create: boolean
        baseVersion: number | null
        /** 承認の後にページが変わったら実行しないか（rewrite・set_format）。 */
        boundToVersion: boolean
        format: { before: string; after: string } | null
        hunks: PageHunk[]
        summary: { replaced: number; rewritten: number; format_set: number }
      }
    | {
        /** T6: 共有のプロジェクトへ移す。行き先が今の自分に見えなければ、どちらも null。 */
        kind: 'artifact.move'
        folder: { id: string; name: string } | null
        project: { id: string; name: string; memberCount: number; hasGuests: boolean } | null
      }
    | null
  baseMetaRev: number | null
  currentMetaRev: number
  changeHash: string
  createdAt: string
  expiresAt: string
  decidedAt: string | null
}

export interface ApiAnswer<T> {
  status: number
  body: (T & { error?: string }) | { error?: string; approval?: ApprovalView } | null
}

async function call<T>(path: string, init?: RequestInit): Promise<ApiAnswer<T>> {
  let res: Response
  try {
    res = await memoGuard(path, init?.method, () => fetch(path, { credentials: 'include', ...init }))
  } catch {
    return { status: 0, body: null }
  }
  let body: ApiAnswer<T>['body'] = null
  try {
    body = (await res.json()) as ApiAnswer<T>['body']
  } catch {
    body = null
  }
  return { status: res.status, body }
}

const post = <T>(path: string, body: unknown) =>
  call<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const at = (id: string) => `/api/approvals/${encodeURIComponent(id)}`

export const approvalApi = {
  get: (id: string) => call<{ approval: ApprovalView }>(at(id)),
  approve: (id: string, changeHash: string) =>
    post<{ approval: ApprovalView; url?: string }>(`${at(id)}/approve`, { changeHash }),
  reject: (id: string) => post<{ approval: ApprovalView }>(`${at(id)}/reject`, {}),
}
