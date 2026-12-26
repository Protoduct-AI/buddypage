import type { Messages } from '../../catalog'
import { accountDe } from './account'
import { adminDe } from './admin'
import { approvalMoveDe } from './approval-move'
import { approvalPageDe } from './approval-page'
import { approvalSheetDe } from './approval-sheet'
import { approvalSlidesDe } from './approval-slides'
import { boardDe } from './board'
import { commentsDe } from './comments'
import { compactDe } from './compact'
import { diagramDe } from './diagram'
import { docDe } from './doc'
import { exportDe } from './export'
import { frameDe } from './frame'
import { importDe } from './import'
import { inviteDe } from './invite'
import { projectShareDe } from './project-share'
import { moderationDe } from './moderation'
import { notificationsDe } from './notifications'
import { orgsDe } from './orgs'
import { pageDe } from './page'
import { settingsDe } from './settings'
import { sheetDe } from './sheet'
import { slidesDe } from './slides'
import { toolbarDe } from './toolbar'
import { mainDe } from './main'

export const messages: Messages = {
  ...mainDe,
  ...accountDe,
  ...adminDe,
  ...approvalMoveDe,
  ...approvalPageDe,
  ...approvalSheetDe,
  ...approvalSlidesDe,
  ...boardDe,
  ...commentsDe,
  ...compactDe,
  ...diagramDe,
  ...docDe,
  ...exportDe,
  ...frameDe,
  ...importDe,
  ...inviteDe,
  ...projectShareDe,
  ...moderationDe,
  ...notificationsDe,
  ...orgsDe,
  ...pageDe,
  ...settingsDe,
  ...sheetDe,
  ...slidesDe,
  ...toolbarDe,
  'approval.invalid.layout_removed':
    'Folienlayouts gibt es nicht mehr, daher konnte diese Anfrage nicht ausgeführt werden.',
}
