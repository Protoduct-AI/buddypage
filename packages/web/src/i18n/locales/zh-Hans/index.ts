import type { Messages } from '../../catalog'
import { mainZhHans } from './main'
import { accountZhHans } from './account'
import { commentsZhHans } from './comments'
import { notificationsZhHans } from './notifications'
import { slidesZhHans } from './slides'
import { settingsZhHans } from './settings'
import { frameZhHans } from './frame'
import { docZhHans } from './doc'
import { adminZhHans } from './admin'
import { approvalMoveZhHans } from './approval-move'
import { approvalPageZhHans } from './approval-page'
import { toolbarZhHans } from './toolbar'
import { sheetZhHans } from './sheet'
import { exportZhHans } from './export'
import { pageZhHans } from './page'
import { compactZhHans } from './compact'
import { inviteZhHans } from './invite'
import { projectShareZhHans } from './project-share'
import { moderationZhHans } from './moderation'
import { orgsZhHans } from './orgs'
import { diagramZhHans } from './diagram'
import { approvalSlidesZhHans } from './approval-slides'
import { boardZhHans } from './board'
import { approvalSheetZhHans } from './approval-sheet'
import { importZhHans } from './import'

export const messages: Messages = {
  ...mainZhHans,
  ...accountZhHans,
  ...commentsZhHans,
  ...notificationsZhHans,
  ...slidesZhHans,
  ...settingsZhHans,
  ...frameZhHans,
  ...docZhHans,
  ...adminZhHans,
  ...approvalMoveZhHans,
  ...approvalPageZhHans,
  ...toolbarZhHans,
  ...sheetZhHans,
  ...exportZhHans,
  ...pageZhHans,
  ...compactZhHans,
  ...inviteZhHans,
  ...projectShareZhHans,
  ...moderationZhHans,
  ...orgsZhHans,
  ...diagramZhHans,
  ...approvalSlidesZhHans,
  ...boardZhHans,
  ...approvalSheetZhHans,
  ...importZhHans,
  'approval.invalid.layout_removed': '幻灯片版式已不再提供，因此无法执行此请求。',
}
