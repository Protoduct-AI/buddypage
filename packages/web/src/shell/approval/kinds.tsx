// 承認の画面の「変更の種類」のうち、部屋の書く口へ依頼をそのまま送る種類（ボード・スライド・シート・ページ。この後のページ）を、
// 1か所に並べる（TL-3。サーバーの routes/approval-kinds.ts と対）。種類を足すときは、部品を1つ作って、この表に1行足す:
//   Details    下見の部品（文字は React の文字の節で出す。HTML・リンクにしない。見えない字は text.ts の `shownText`）
//   titleKey   見出し、leadKey 公開中の説明、bindingKey 承認の結びつきの説明、outcome 決めた後の言葉
//   kindKey    種類の名前（「スライド」など）

import type { ComponentType } from 'react'
import type { MessageKey } from '@/i18n'
import type { ApprovalView } from './api'
import { BoardDetails } from './BoardChange'
import { SheetDetails } from './SheetChange'
import { PageDetails } from './PageChange'
import { SlidesDetails } from './SlidesChange'

export type RoomEditView = Extract<
  NonNullable<ApprovalView['change']>,
  { kind: 'board.edit' | 'slides.edit' | 'sheet.edit' | 'page.edit' }
>
type RoomEditKind = RoomEditView['kind']

interface KindUi<K extends RoomEditKind> {
  Details: ComponentType<{ view: ApprovalView; change: Extract<RoomEditView, { kind: K }> }>
  titleKey: MessageKey
  leadKey: MessageKey
  bindingKey: MessageKey
  /** 中身で結びつきの言葉が変わる種類（ページ: 番号に結びつくか）。無ければ `bindingKey`。 */
  bindingKeyOf?: (change: Extract<RoomEditView, { kind: K }>) => MessageKey
  kindKey: MessageKey
  outcome: { approved: MessageKey; notCarriedOut: MessageKey; contentChanged: MessageKey }
}

export const ROOM_EDIT_UI: { [K in RoomEditKind]: KindUi<K> } = {
  'board.edit': {
    Details: BoardDetails,
    titleKey: 'approval.title.boardEdit',
    leadKey: 'approval.board.lead',
    bindingKey: 'approval.board.binding',
    kindKey: 'approval.kind.board',
    outcome: {
      approved: 'approval.state.approved.bodyBoard',
      notCarriedOut: 'approval.state.notCarriedOut.bodyBoard',
      contentChanged: 'approval.invalid.content_changed_board',
    },
  },
  'slides.edit': {
    Details: SlidesDetails,
    titleKey: 'approval.title.slidesEdit',
    leadKey: 'approval.slides.lead',
    bindingKey: 'approval.slides.binding',
    kindKey: 'approval.kind.slides',
    outcome: {
      approved: 'approval.state.approved.bodySlides',
      notCarriedOut: 'approval.state.notCarriedOut.bodySlides',
      contentChanged: 'approval.invalid.content_changed_slides',
    },
  },
  'sheet.edit': {
    Details: SheetDetails,
    titleKey: 'approval.title.sheetEdit',
    leadKey: 'approval.sheet.lead',
    bindingKey: 'approval.sheet.binding',
    kindKey: 'approval.kind.sheet',
    outcome: {
      approved: 'approval.state.approved.bodySheet',
      notCarriedOut: 'approval.state.notCarriedOut.bodySheet',
      contentChanged: 'approval.invalid.content_changed_sheet',
    },
  },
  'page.edit': {
    Details: PageDetails,
    titleKey: 'approval.title.pageEdit',
    leadKey: 'approval.page.lead',
    bindingKey: 'approval.page.binding',
    bindingKeyOf: (change) => (change.boundToVersion ? 'approval.page.bindingVersion' : 'approval.page.binding'),
    kindKey: 'approval.kind.page',
    outcome: {
      approved: 'approval.state.approved.bodyPage',
      notCarriedOut: 'approval.state.notCarriedOut.bodyPage',
      contentChanged: 'approval.invalid.content_changed_page',
    },
  },
}

export const isRoomEdit = (change: ApprovalView['change']): change is RoomEditView =>
  change !== null && Object.hasOwn(ROOM_EDIT_UI, change.kind)

/** 種類の名前（承認の画面の「対象」に添える）。 */
export function artifactKindKey(kind: string): MessageKey {
  if (kind === 'board') return 'approval.kind.board'
  if (kind === 'slides') return 'approval.kind.slides'
  if (kind === 'page') return 'approval.kind.page'
  if (kind === 'sheet') return 'approval.kind.sheet'
  return 'approval.kind.doc'
}
