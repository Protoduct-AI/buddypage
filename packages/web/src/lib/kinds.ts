// 種類ごとの画面の決まり（道、絵、名前、無題の名前、作るメニュー）を、この1つの表に置く（TL-4）。
// 一覧・上の帯・左のメニュー・知らせ・作るメニューは、ここを引く。**種類を足すときは、この表に1行足し、router.tsx に
// 道を1行足す**（シートの画面 TS-4 も、ここに足す）。
//
// 道の頭の字: 文書 d、ボード b、スライド l、シート t、ページ p（道具の答えの URL と同じ。`packages/api/src/lib/artifact-list.ts` の
// `artifactUrl` の頭の字とそろえる）。`/s/` は公開リンクが使っているので、シートは t（TS-3 が決め、TS-4 が画面を足した）。
import type { ArtifactKind } from '@app/shared'
import { AppWindow, FileText, type LucideIcon, Presentation, Shapes, Table2 } from 'lucide-react'
import type { MessageKey } from '@/i18n'

/** 画面が見せる種類（一覧には、古い `page` の行も出る）。 */
export type ShownKind = ArtifactKind | 'page'

export interface KindUi {
  /** 画面の中の道の頭の字（`/<path>/:id`）。開く画面が無い種類は、文書の道（今までと同じ）。 */
  path: string
  icon: LucideIcon
  /**
   * 種類の色（2026-12-06 本人「わかりやすく色つけて」）。どこでも同じ種類は同じ色: 一覧の行・左のメニュー・ごみ箱・上の帯の
   * 種類の絵（icon）と、「新しく作る」の札の地（tile）。値はトークン（tokens.css の --color-kind-*。明るい・暗い）。
   * 色だけで区別させない（名前はいつも出す）。Tailwind が拾えるよう、クラスは丸ごと書く。
   */
  tone: { icon: string; tile: string }
  /** 種類の名前。 */
  label: MessageKey
  /** 題が空のときの名前。 */
  untitled: MessageKey
  /** 作るメニューに出すときの、短い説明（無ければ、作るメニューに出さない）。 */
  createDesc?: MessageKey
  /** 一覧の「種類」の絞り込みの名前（無ければ、絞り込みに出さない）。 */
  filter?: MessageKey
}

export const KIND_UI: Readonly<Record<ShownKind, KindUi>> = {
  doc: {
    path: 'd',
    icon: FileText,
    tone: {
      icon: 'text-(--color-kind-doc)',
      tile: 'bg-(--color-kind-doc-wash) group-hover:bg-(--color-kind-doc-wash-hover)',
    },
    label: 'kind.doc',
    untitled: 'frame.untitled.doc',
    createDesc: 'list.tile.doc.desc',
    filter: 'list.kind.doc',
  },
  board: {
    path: 'b',
    icon: Shapes,
    tone: {
      icon: 'text-(--color-kind-board)',
      tile: 'bg-(--color-kind-board-wash) group-hover:bg-(--color-kind-board-wash-hover)',
    },
    label: 'kind.board',
    untitled: 'frame.untitled.board',
    createDesc: 'list.tile.board.desc',
    filter: 'list.kind.board',
  },
  slides: {
    path: 'l',
    icon: Presentation,
    tone: {
      icon: 'text-(--color-kind-slides)',
      tile: 'bg-(--color-kind-slides-wash) group-hover:bg-(--color-kind-slides-wash-hover)',
    },
    label: 'kind.slides',
    untitled: 'frame.untitled.slides',
    createDesc: 'list.tile.slides.desc',
    filter: 'list.kind.slides',
  },
  sheet: {
    path: 't',
    icon: Table2,
    tone: {
      icon: 'text-(--color-kind-sheet)',
      tile: 'bg-(--color-kind-sheet-wash) group-hover:bg-(--color-kind-sheet-wash-hover)',
    },
    label: 'kind.sheet',
    untitled: 'frame.untitled.sheet',
    createDesc: 'list.tile.sheet.desc',
    filter: 'list.kind.sheet',
  },
  // ページ（段P）: 画面は TP-4。道の頭の字 p は、TP-3 の道具の答えの URL（`/p/<id>`）と同じ。
  page: {
    path: 'p',
    icon: AppWindow,
    tone: {
      icon: 'text-(--color-kind-page)',
      tile: 'bg-(--color-kind-page-wash) group-hover:bg-(--color-kind-page-wash-hover)',
    },
    label: 'kind.page',
    untitled: 'frame.untitled.page',
    createDesc: 'list.tile.page.desc',
    filter: 'list.kind.page',
  },
}

/** 表の行（知らない種類は文書として扱う。今までと同じ）。 */
export function kindUi(kind: string | null | undefined): KindUi {
  return (kind && Object.hasOwn(KIND_UI, kind) ? KIND_UI[kind as ShownKind] : null) ?? KIND_UI.doc
}

/** 画面の中の道（router.tsx と同じ）。 */
export function artifactPathFor(kind: string | null | undefined, id: string): string {
  return `/${kindUi(kind).path}/${encodeURIComponent(id)}`
}

/** 道から種類を読む（上の帯が、開いているものを読み終える前に絵を出すため）。 */
export function kindOfPath(pathname: string): ShownKind {
  for (const kind of ['board', 'slides', 'sheet', 'page'] as const)
    if (pathname.startsWith(`/${KIND_UI[kind].path}/`)) return kind
  return 'doc'
}

/** 作るメニューに出す種類（並びの順）。 */
export const CREATABLE_KINDS = (Object.keys(KIND_UI) as ShownKind[]).filter(
  (k): k is ArtifactKind => KIND_UI[k].createDesc !== undefined,
)

/** 一覧の絞り込みに出す種類。 */
export const FILTER_KINDS = (Object.keys(KIND_UI) as ShownKind[]).filter(
  (k): k is ArtifactKind => KIND_UI[k].filter !== undefined,
)
