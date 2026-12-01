// つないだエージェント（OAuth の許可。T1-8a1 の /api/oauth-grants）の一覧と取り消し。
// 取り消すと、その許可の券（コード・アクセス券・更新券）がまとめて、すぐ止まる（サーバーの台帳が先に止める）。
// クライアントの名前は、クライアントが言ってきた文字。React の文字としてだけ出す（HTML として入れない）。
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { type MessageKey, t } from '@/i18n'
import { cn } from '@/lib/utils'
import { type GrantItem, failureText, formatDay, settingsApi } from './api'
import { Confirm, cell, Empty, Failed, head, Loading, Section, TableBox } from './parts'
import { useLoad } from './use-load'

const KNOWN_SCOPES = new Set(['artifacts:read', 'artifacts:write', 'comments:reply', 'sharing:write', 'offline_access'])

/** 知らない言葉は、そのまま出す（言葉の一覧に無い場合）。 */
const scopeLabel = (scope: string) =>
  KNOWN_SCOPES.has(scope) ? t(`settings.agents.scope.${scope}` as MessageKey) : scope

const grantName = (grant: GrantItem) => grant.clientName?.trim() || t('settings.agents.unnamed')

export function AgentsSection() {
  const { state, reload } = useLoad(settingsApi.grants)
  const [revoking, setRevoking] = useState<GrantItem | null>(null)

  const revoke = (grant: GrantItem) => {
    setRevoking(null)
    settingsApi.revokeGrant(grant.id).then(
      () => {
        toast.success(t('settings.agents.revoked', { name: grantName(grant) }))
        reload(true)
      },
      (error) => toast.error(t('settings.failed', { reason: failureText(error) })),
    )
  }

  return (
    <Section id="settings-agents" title={t('settings.agents.title')} lead={t('settings.agents.lead')}>
      {state.status === 'loading' ? (
        <Loading label={t('settings.loading')} />
      ) : state.status === 'error' ? (
        <Failed text={t('settings.agents.error')} onRetry={() => reload()} />
      ) : state.data.items.length === 0 ? (
        <Empty text={t('settings.agents.empty')} />
      ) : (
        <TableBox label={t('settings.agents.title')}>
          <thead>
            <tr className="text-caption text-muted-foreground">
              <th scope="col" className={head}>
                {t('settings.agents.col.name')}
              </th>
              <th scope="col" className={cn(head, 'max-[899px]:hidden')}>
                {t('settings.agents.col.scopes')}
              </th>
              <th scope="col" className={cn(head, 'max-[1100px]:hidden')}>
                {t('settings.agents.col.created')}
              </th>
              <th scope="col" className={cn(head, 'max-[520px]:hidden')}>
                {t('settings.agents.col.lastUsed')}
              </th>
              <th scope="col" className={head}>
                <span className="sr-only">{t('settings.keys.col.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {state.data.items.map((grant) => (
              <tr key={grant.id}>
                <th scope="row" className={cn(cell, 'rounded-l-(--radius-row) font-semibold text-foreground')}>
                  <span className="block">{grantName(grant)}</span>
                  <span className="text-caption font-normal text-(--color-text-sub)">
                    {t('settings.agents.col.host')}: {grant.redirectHost || '—'}
                  </span>
                </th>
                <td className={cn(cell, 'max-[899px]:hidden')}>{grant.scopes.map(scopeLabel).join('・')}</td>
                <td className={cn(cell, 'whitespace-nowrap max-[1100px]:hidden')}>{formatDay(grant.createdAt)}</td>
                <td className={cn(cell, 'whitespace-nowrap max-[520px]:hidden')}>
                  {formatDay(grant.lastUsedAt) ?? t('settings.never')}
                </td>
                <td className={cn(cell, 'rounded-r-(--radius-row) text-right')}>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={t('settings.agents.revokeLabel', { name: grantName(grant) })}
                    onClick={() => setRevoking(grant)}
                  >
                    {t('settings.agents.revoke')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
      <Confirm
        open={revoking !== null}
        title={t('settings.agents.revokeTitle', { name: revoking ? grantName(revoking) : '' })}
        body={t('settings.agents.revokeBody')}
        action={t('settings.agents.revoke')}
        onCancel={() => setRevoking(null)}
        onConfirm={() => revoking && revoke(revoking)}
      />
    </Section>
  )
}
