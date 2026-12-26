// プロジェクトの役割の名前と、1行の説明（SPEC_projects 9.1 の表を、利用者の言葉で）。
import type { ShareRole } from '@app/shared'
import { t } from '@/i18n'
import type { ProjectRole } from './api'

export function projectRoleLabel(role: ProjectRole): string {
  return t(`projectShare.role.${role}`)
}

export function projectRoleDesc(role: ProjectRole): string {
  return t(`projectShare.roleDesc.${role}`)
}

/** 「見える人」の選び（null はメンバーだけ）。 */
export function visibilityLabel(orgRole: ShareRole | null): string {
  return orgRole === null ? t('projectShare.visibility.members') : t(`projectShare.visibility.org.${orgRole}`)
}
