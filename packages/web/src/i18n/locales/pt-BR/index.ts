import type { Messages } from '../../catalog'
import { mainPtBr } from './main'
import { accountPtBr } from './account'
import { adminPtBr } from './admin'
import { approvalMovePtBr } from './approval-move'
import { approvalPagePtBr } from './approval-page'
import { approvalSheetPtBr } from './approval-sheet'
import { approvalSlidesPtBr } from './approval-slides'
import { boardPtBr } from './board'
import { commentsPtBr } from './comments'
import { compactPtBr } from './compact'
import { diagramPtBr } from './diagram'
import { docPtBr } from './doc'
import { exportPtBr } from './export'
import { framePtBr } from './frame'
import { importPtBr } from './import'
import { invitePtBr } from './invite'
import { projectSharePtBr } from './project-share'
import { moderationPtBr } from './moderation'
import { notificationsPtBr } from './notifications'
import { orgsPtBr } from './orgs'
import { pagePtBr } from './page'
import { settingsPtBr } from './settings'
import { sheetPtBr } from './sheet'
import { slidesPtBr } from './slides'
import { toolbarPtBr } from './toolbar'

// 画面の言葉（pt-BR、ベータ: 機械の訳）。キーは ../ja と同じ。欠けたキーは英語で出る。
export const messages: Messages = {
  ...mainPtBr,
  ...accountPtBr,
  ...adminPtBr,
  ...approvalMovePtBr,
  ...approvalPagePtBr,
  ...approvalSheetPtBr,
  ...approvalSlidesPtBr,
  ...boardPtBr,
  ...commentsPtBr,
  ...compactPtBr,
  ...diagramPtBr,
  ...docPtBr,
  ...exportPtBr,
  ...framePtBr,
  ...importPtBr,
  ...invitePtBr,
  ...projectSharePtBr,
  ...moderationPtBr,
  ...notificationsPtBr,
  ...orgsPtBr,
  ...pagePtBr,
  ...settingsPtBr,
  ...sheetPtBr,
  ...slidesPtBr,
  ...toolbarPtBr,
  'approval.invalid.layout_removed': 'Os layouts de slide não existem mais, então este pedido não pôde ser realizado.',
}
