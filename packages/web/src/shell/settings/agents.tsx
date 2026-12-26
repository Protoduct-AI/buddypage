// エージェントをつなぐ（SPEC v08 2g.3 の TA-1）: `/mcp` の URL と写すボタン、届く広さ、つないだエージェントの一覧
// （T1-8a1 の /api/oauth-grants）と取り消し。`id` は前からの `settings-agents` のまま。
// 取り消すと、その許可の券（コード・アクセス券・更新券）がまとめて、すぐ止まる（サーバーの台帳が先に止める）。
// クライアントの名前は、クライアントが言ってきた文字。React の文字としてだけ出す（HTML として入れない）。
// 画面には「OAuth」もクライアントの名前ごとの手順も書かない（2g.2 の G1・G6）。手順は手引き（docs/agents.md）。
// 置き場（T6）: エージェントが場所を言わずに作るときの置き場の段（agent-place.tsx。切り替えが `on` の配置だけ）。
// 許可の寿命（2g.10 の D6。TA-4）: 使っている間は延び（上限なし）、30 日使わないと切れる。上限の代わりは人の目なので、
// 期限に「使うと延びます」、最後に使った日（狭い画面では名前の下）、つないで 180 日を越えた許可の印を出す。
import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { type MessageKey, t } from '@/i18n'
import { useCurrentOrg } from '@/lib/current-org'
import { cn } from '@/lib/utils'
import { CopyUrl, mcpEndpoint } from '../list/agent-guide'
import { AgentPlaceSection } from './agent-place'
import { type GrantItem, failureText, formatDay, settingsApi } from './api'
import { Confirm, cell, Empty, Failed, head, Loading, Section, TableBox, useHashTarget } from './parts'
import { useLoad } from './use-load'

const KNOWN_SCOPES = new Set(['artifacts:read', 'artifacts:write', 'comments:reply', 'sharing:write', 'offline_access'])

/** 知らない言葉は、そのまま出す（言葉の一覧に無い場合）。 */
const scopeLabel = (scope: string) =>
  KNOWN_SCOPES.has(scope) ? t(`settings.agents.scope.${scope}` as MessageKey) : scope

const grantName = (grant: GrantItem) => grant.clientName?.trim() || t('settings.agents.unnamed')

/**
 * 期限: 更新券のある許可（離れている間も使う）は、許可の期限の日と「使うと延びます」（更新のたびに、その時から 30 日。
 * 2g.10 の D1）。無い許可は、アクセス券と一緒に切れる（この回だけ）。
 */
const grantExpiry = (grant: GrantItem) => {
  if (!grant.scopes.includes('offline_access')) return t('settings.agents.thisSession')
  const day = formatDay(grant.expiresAt)
  return day ? t('settings.agents.expiresExtends', { day }) : '—'
}

/** 長くつないだ許可の印（2g.10 の D6）。つないだ日から数える（上限が無いので、人が気づけるように）。 */
export const LONG_CONNECTED_MS = 180 * 24 * 60 * 60 * 1000
const isLongConnected = (grant: GrantItem, now: number) => now - grant.createdAt > LONG_CONNECTED_MS

const lastUsed = (grant: GrantItem) => formatDay(grant.lastUsedAt) ?? t('settings.never')

/**
 * 今の組織で、エージェントが切られているか（組織の決まりの `agents`。メンバーにも読める `GET /api/org`）。
 * 読めない人（ゲスト・組織の無い人）や、読めなかったときは、知らせを出さない（新しい API は足さない）。
 */
function useAgentsOff(): boolean {
  const orgId = useCurrentOrg().currentOrgId
  const load = useCallback(() => settingsApi.org(orgId), [orgId])
  const { state } = useLoad(load)
  return state.status === 'ready' && state.data.settings?.agents === false
}

export function AgentsSection() {
  const { state, reload } = useLoad(settingsApi.grants)
  const [revoking, setRevoking] = useState<GrantItem | null>(null)
  const agentsOff = useAgentsOff()
  const now = Date.now()
  useHashTarget('settings-agents', state.status !== 'loading')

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
      {agentsOff ? (
        <p
          role="note"
          data-slot="agents-off"
          className="mb-4 max-w-180 rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-4 text-small"
        >
          {t('settings.agents.orgOff')}
        </p>
      ) : null}
      <CopyUrl value={mcpEndpoint()} label={t('agentGuide.urlLabel')} className="max-w-180" />
      <p className="mb-8 max-w-180 text-small text-(--color-text-sub)">{t('settings.agents.reach')}</p>
      <AgentPlaceSection />

      <h3 id="settings-agents-list" className="mb-1 text-ui font-semibold">
        {t('settings.agents.listTitle')}
      </h3>
      <p className="mb-3 max-w-180 text-small text-(--color-text-sub)" data-slot="agents-list-lead">
        {t('settings.agents.listLead')}
      </p>
      {state.status === 'loading' ? (
        <Loading label={t('settings.loading')} />
      ) : state.status === 'error' ? (
        <Failed text={t('settings.agents.error')} onRetry={() => reload()} />
      ) : state.data.items.length === 0 ? (
        <Empty text={t('settings.agents.empty')} />
      ) : (
        <TableBox label={t('settings.agents.listTitle')}>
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
              <th scope="col" className={cn(head, 'max-[699px]:hidden')}>
                {t('settings.agents.col.expires')}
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
                  <span className="block text-caption font-normal text-(--color-text-sub)">
                    {t('settings.agents.col.host')}: {grant.redirectHost || '—'}
                  </span>
                  {/* 狭い画面では「最後に使った日」の列が隠れるので、名前の下に出す（2g.10 の D6）。 */}
                  <span
                    className="block text-caption font-normal text-(--color-text-sub) min-[521px]:hidden"
                    data-slot="grant-last-used-inline"
                  >
                    {t('settings.agents.lastUsedInline', { day: lastUsed(grant) })}
                  </span>
                  {isLongConnected(grant, now) ? (
                    <span
                      className="mt-1 inline-block whitespace-nowrap rounded-full bg-(--color-warn-wash) px-2 py-0.5 text-caption font-normal text-foreground"
                      data-slot="grant-long-connected"
                    >
                      {t('settings.agents.longConnected')}
                    </span>
                  ) : null}
                </th>
                <td className={cn(cell, 'max-[899px]:hidden')}>
                  {grant.scopes.map(scopeLabel).join(t('ui.separator'))}
                </td>
                <td className={cn(cell, 'whitespace-nowrap max-[1100px]:hidden')}>{formatDay(grant.createdAt)}</td>
                <td className={cn(cell, 'whitespace-nowrap max-[699px]:hidden')} data-slot="grant-expiry">
                  {grantExpiry(grant)}
                </td>
                <td className={cn(cell, 'whitespace-nowrap max-[520px]:hidden')} data-slot="grant-last-used">
                  {lastUsed(grant)}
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
