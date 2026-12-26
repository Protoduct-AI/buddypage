import type { Messages } from '../../catalog'
import { accountKo } from './account'
import { adminKo } from './admin'
import { approvalMoveKo } from './approval-move'
import { approvalPageKo } from './approval-page'
import { approvalSheetKo } from './approval-sheet'
import { approvalSlidesKo } from './approval-slides'
import { boardKo } from './board'
import { commentsKo } from './comments'
import { compactKo } from './compact'
import { diagramKo } from './diagram'
import { docKo } from './doc'
import { exportKo } from './export'
import { frameKo } from './frame'
import { importKo } from './import'
import { inviteKo } from './invite'
import { projectShareKo } from './project-share'
import { mainKo } from './main'
import { moderationKo } from './moderation'
import { noticesKo } from './notifications'
import { orgsKo } from './orgs'
import { pageKo } from './page'
import { settingsKo } from './settings'
import { sheetKo } from './sheet'
import { slidesKo } from './slides'
import { toolbarKo } from './toolbar'

// 화면의 말（한국어、베타・기계 번역。SPEC_i18n_v01 8.3）。
export const messages: Messages = {
  ...mainKo,
  ...accountKo,
  ...adminKo,
  ...approvalMoveKo,
  ...approvalPageKo,
  ...approvalSheetKo,
  ...approvalSlidesKo,
  ...boardKo,
  ...commentsKo,
  ...compactKo,
  ...diagramKo,
  ...docKo,
  ...exportKo,
  ...frameKo,
  ...importKo,
  ...inviteKo,
  ...projectShareKo,
  ...moderationKo,
  ...noticesKo,
  ...orgsKo,
  ...pageKo,
  ...settingsKo,
  ...sheetKo,
  ...slidesKo,
  ...toolbarKo,
  'approval.invalid.layout_removed': '슬라이드 레이아웃이 더 이상 없어서 이 요청을 실행할 수 없었습니다.',
}
