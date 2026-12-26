import type { Messages } from '../../catalog'
import { accountId } from './account'
import { adminId } from './admin'
import { approvalMoveId } from './approval-move'
import { approvalPageId } from './approval-page'
import { approvalSheetId } from './approval-sheet'
import { approvalSlidesId } from './approval-slides'
import { boardId } from './board'
import { commentsId } from './comments'
import { compactId } from './compact'
import { diagramId } from './diagram'
import { docId } from './doc'
import { exportId } from './export'
import { frameId } from './frame'
import { importId } from './import'
import { inviteId } from './invite'
import { projectShareId } from './project-share'
import { moderationId } from './moderation'
import { notificationsId } from './notifications'
import { orgsId } from './orgs'
import { pageId } from './page'
import { settingsId } from './settings'
import { sheetId } from './sheet'
import { slidesId } from './slides'
import { toolbarId } from './toolbar'
import { mainId } from './main'

export const messages: Messages = {
  ...mainId,
  ...accountId,
  ...adminId,
  ...approvalMoveId,
  ...approvalPageId,
  ...approvalSheetId,
  ...approvalSlidesId,
  ...boardId,
  ...commentsId,
  ...compactId,
  ...diagramId,
  ...docId,
  ...exportId,
  ...frameId,
  ...importId,
  ...inviteId,
  ...projectShareId,
  ...moderationId,
  ...notificationsId,
  ...orgsId,
  ...pageId,
  ...settingsId,
  ...sheetId,
  ...slidesId,
  ...toolbarId,
  'approval.invalid.layout_removed':
    'Tata letak slide sudah tidak tersedia, jadi permintaan ini tidak dapat dijalankan.',
}
