import type { Messages } from '../../catalog'
import { mainZhHant } from './main'
import { accountZhHant } from './account'
import { commentsZhHant } from './comments'
import { notificationsZhHant } from './notifications'
import { slidesZhHant } from './slides'
import { settingsZhHant } from './settings'
import { frameZhHant } from './frame'
import { docZhHant } from './doc'
import { adminZhHant } from './admin'
import { approvalMoveZhHant } from './approval-move'
import { approvalPageZhHant } from './approval-page'
import { toolbarZhHant } from './toolbar'
import { sheetZhHant } from './sheet'
import { exportZhHant } from './export'
import { pageZhHant } from './page'
import { compactZhHant } from './compact'
import { inviteZhHant } from './invite'
import { projectShareZhHant } from './project-share'
import { moderationZhHant } from './moderation'
import { orgsZhHant } from './orgs'
import { diagramZhHant } from './diagram'
import { approvalSlidesZhHant } from './approval-slides'
import { boardZhHant } from './board'
import { approvalSheetZhHant } from './approval-sheet'
import { importZhHant } from './import'

export const messages: Messages = {
  ...mainZhHant,
  ...accountZhHant,
  ...commentsZhHant,
  ...notificationsZhHant,
  ...slidesZhHant,
  ...settingsZhHant,
  ...frameZhHant,
  ...docZhHant,
  ...adminZhHant,
  ...approvalMoveZhHant,
  ...approvalPageZhHant,
  ...toolbarZhHant,
  ...sheetZhHant,
  ...exportZhHant,
  ...pageZhHant,
  ...compactZhHant,
  ...inviteZhHant,
  ...projectShareZhHant,
  ...moderationZhHant,
  ...orgsZhHant,
  ...diagramZhHant,
  ...approvalSlidesZhHant,
  ...boardZhHant,
  ...approvalSheetZhHant,
  ...importZhHant,
  'approval.invalid.layout_removed': '投影片版面配置已不再提供，因此無法執行此要求。',
}
