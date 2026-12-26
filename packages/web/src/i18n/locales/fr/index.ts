import type { Messages } from '../../catalog'
import { accountFr } from './account'
import { adminFr } from './admin'
import { approvalMoveFr } from './approval-move'
import { approvalPageFr } from './approval-page'
import { approvalSheetFr } from './approval-sheet'
import { approvalSlidesFr } from './approval-slides'
import { boardFr } from './board'
import { commentsFr } from './comments'
import { compactFr } from './compact'
import { diagramFr } from './diagram'
import { docFr } from './doc'
import { exportFr } from './export'
import { frameFr } from './frame'
import { importFr } from './import'
import { inviteFr } from './invite'
import { projectShareFr } from './project-share'
import { moderationFr } from './moderation'
import { notificationsFr } from './notifications'
import { orgsFr } from './orgs'
import { pageFr } from './page'
import { settingsFr } from './settings'
import { sheetFr } from './sheet'
import { slidesFr } from './slides'
import { toolbarFr } from './toolbar'
import { mainFr } from './main'

export const messages: Messages = {
  ...mainFr,
  ...accountFr,
  ...adminFr,
  ...approvalMoveFr,
  ...approvalPageFr,
  ...approvalSheetFr,
  ...approvalSlidesFr,
  ...boardFr,
  ...commentsFr,
  ...compactFr,
  ...diagramFr,
  ...docFr,
  ...exportFr,
  ...frameFr,
  ...importFr,
  ...inviteFr,
  ...projectShareFr,
  ...moderationFr,
  ...notificationsFr,
  ...orgsFr,
  ...pageFr,
  ...settingsFr,
  ...sheetFr,
  ...slidesFr,
  ...toolbarFr,
  'approval.invalid.layout_removed':
    'Les mises en page de diapositive n’existent plus ; cette demande n’a donc pas pu être exécutée.',
}
