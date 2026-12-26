import type { Messages } from '../../catalog'
import { mainEs } from './main'
import { accountEs } from './account'
import { adminEs } from './admin'
import { approvalMoveEs } from './approval-move'
import { approvalPageEs } from './approval-page'
import { approvalSheetEs } from './approval-sheet'
import { approvalSlidesEs } from './approval-slides'
import { boardEs } from './board'
import { commentsEs } from './comments'
import { compactEs } from './compact'
import { diagramEs } from './diagram'
import { docEs } from './doc'
import { exportEs } from './export'
import { frameEs } from './frame'
import { importEs } from './import'
import { inviteEs } from './invite'
import { projectShareEs } from './project-share'
import { moderationEs } from './moderation'
import { notificationsEs } from './notifications'
import { orgsEs } from './orgs'
import { pageEs } from './page'
import { settingsEs } from './settings'
import { sheetEs } from './sheet'
import { slidesEs } from './slides'
import { toolbarEs } from './toolbar'

// 画面の言葉（es、ベータ: 機械の訳）。キーは ../ja と同じ。欠けたキーは英語で出る。
export const messages: Messages = {
  ...mainEs,
  ...accountEs,
  ...adminEs,
  ...approvalMoveEs,
  ...approvalPageEs,
  ...approvalSheetEs,
  ...approvalSlidesEs,
  ...boardEs,
  ...commentsEs,
  ...compactEs,
  ...diagramEs,
  ...docEs,
  ...exportEs,
  ...frameEs,
  ...importEs,
  ...inviteEs,
  ...projectShareEs,
  ...moderationEs,
  ...notificationsEs,
  ...orgsEs,
  ...pageEs,
  ...settingsEs,
  ...sheetEs,
  ...slidesEs,
  ...toolbarEs,
  'approval.invalid.layout_removed':
    'Los diseños de diapositiva ya no existen, así que no se pudo realizar esta solicitud.',
}
