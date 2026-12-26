// 監査の記録（TC-3）。管理者にだけ出す（サーバーも、管理者でない人と、エージェントを断る）。
//
// - 新しい順に 50 件ずつ読む。初めに見せるのは新しい 10 行だけ（R1）。「もっと見る」で、読んだ分を 50 行ずつ足し、
//   読んだ分を見せ切ったら、続きを読んで足す。CSV は、ブラウザーがログインしたまま取りに行くリンク
//   （サーバーが `Content-Disposition: attachment` で返す。新しい 10,000 件まで）。
// - 記録には、題・本文・メールは入っていない（サーバーの決まり）。人が書いた名前は、React の文字としてだけ出す。
// - 設定の変更は「前 → 後」を文字で出す。ほかの記録の詳しい値は、短い JSON の文字で出す。
import { Download } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { buttonVariants } from '@/components/ui/button'
import { Button } from '@/components/ui/button'
import { type MessageKey, t, formatDate } from '@/i18n'
import { cn } from '@/lib/utils'
import { type AuditItem, displayName, settingsApi } from './api'
import { Empty, Failed, Loading, Section, TableBox, cell, head } from './parts'

/** 初めに見せる行の数（R1）。 */
export const AUDIT_FIRST_ROWS = 10
/** 「もっと見る」1回で足す行の数（サーバーの1回分と同じ）。 */
const AUDIT_STEP = 50

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; items: AuditItem[]; next: string | null; more: boolean }

export function AuditSection({ orgId }: { orgId: string }) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [shown, setShown] = useState(AUDIT_FIRST_ROWS)
  // 読み直しの回数。「もっと見る」の答えが、読み直しの後に届いたら捨てる（古い行をつながない）。
  const generation = useRef(0)
  const load = useCallback(async () => {
    generation.current += 1
    setState({ status: 'loading' })
    setShown(AUDIT_FIRST_ROWS)
    try {
      const page = await settingsApi.audit(orgId)
      setState({ status: 'ready', items: page.items, next: page.next, more: false })
    } catch {
      setState({ status: 'error' })
    }
  }, [orgId])
  useEffect(() => {
    void load()
  }, [load])

  const more = async () => {
    if (state.status !== 'ready' || state.more) return
    // 読んだ分に、まだ見せていない行があれば、それを足す（新しく読まない）。
    if (shown < state.items.length) {
      setShown(Math.min(state.items.length, shown + AUDIT_STEP))
      return
    }
    if (!state.next) return
    const asked = generation.current
    const cursor = state.next
    setState({ ...state, more: true })
    try {
      const page = await settingsApi.audit(orgId, cursor)
      if (generation.current !== asked) return
      setState((now) =>
        now.status === 'ready'
          ? { status: 'ready', items: [...now.items, ...page.items], next: page.next, more: false }
          : now,
      )
      setShown((n) => n + AUDIT_STEP)
    } catch {
      if (generation.current !== asked) return
      setState((now) => (now.status === 'ready' ? { ...now, more: false } : now))
    }
  }

  const csv = (
    <a
      href={settingsApi.auditCsvHref(orgId)}
      download
      className={cn(buttonVariants({ variant: 'secondary' }), 'gap-2')}
      aria-describedby="settings-audit-csv-note"
    >
      <Download aria-hidden="true" className="size-4" />
      {t('audit.csv')}
    </a>
  )

  return (
    <Section id="settings-audit" title={t('audit.title')} lead={t('audit.lead')} action={csv}>
      <p id="settings-audit-csv-note" className="mb-3 text-small text-(--color-text-sub)">
        {t('audit.csvNote')}
      </p>
      {state.status === 'loading' ? (
        <Loading label={t('settings.loading')} />
      ) : state.status === 'error' ? (
        <Failed text={t('audit.error')} onRetry={() => void load()} />
      ) : state.items.length === 0 ? (
        <Empty text={t('audit.empty')} />
      ) : (
        <>
          <TableBox label={t('audit.tableLabel')}>
            <thead>
              <tr className="text-caption text-(--color-text-sub)">
                <th scope="col" className={head}>
                  {t('audit.col.time')}
                </th>
                <th scope="col" className={head}>
                  {t('audit.col.who')}
                </th>
                <th scope="col" className={head}>
                  {t('audit.col.action')}
                </th>
                <th scope="col" className={head}>
                  {t('audit.col.target')}
                </th>
                <th scope="col" className={head}>
                  {t('audit.col.detail')}
                </th>
              </tr>
            </thead>
            <tbody>
              {state.items.slice(0, shown).map((item) => (
                <tr key={item.id}>
                  <td className={cn(cell, 'whitespace-nowrap')}>
                    <time dateTime={item.at}>{formatTime(item.at)}</time>
                  </td>
                  <td className={cn(cell, 'text-foreground')}>{whoText(item)}</td>
                  <td className={cn(cell, 'font-mono text-small text-foreground')}>{item.action}</td>
                  <td className={cn(cell, 'font-mono text-caption')}>
                    {item.targetType}
                    <span className="block max-w-48 truncate" title={item.targetId}>
                      {item.targetId}
                    </span>
                  </td>
                  <td className={cn(cell, 'max-w-96 text-small break-words')}>{detailText(item)}</td>
                </tr>
              ))}
            </tbody>
          </TableBox>
          {state.next || shown < state.items.length ? (
            <div className="mt-4">
              <Button
                variant="secondary"
                onClick={() => void more()}
                disabled={state.more}
                aria-busy={state.more || undefined}
              >
                {state.more ? t('settings.loading') : t('settings.audit.showMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Section>
  )
}

function formatTime(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  return formatDate(ms, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function whoText(item: AuditItem): string {
  if (item.actor.via === 'system') return t('audit.who.system')
  const name = displayName(item.actor.name)
  return item.actor.via === 'session' ? name : t('audit.who.agent', { name })
}

const SETTING_LABEL: Record<string, MessageKey> = {
  externalSharing: 'admin.externalSharing',
  publicLinks: 'admin.publicLinks',
  pages: 'admin.pages',
  agents: 'admin.agents',
  invitePolicy: 'admin.invitePolicy',
  inviteDomains: 'admin.domains',
  reportContact: 'admin.report',
}

function valueText(value: unknown): string {
  if (value === true) return t('admin.on')
  if (value === false) return t('admin.off')
  if (value === 'admins' || value === 'members') return t(`admin.invitePolicy.${value}` as MessageKey)
  if (Array.isArray(value)) return value.length === 0 ? t('admin.domainsNone') : value.join(', ')
  if (value === null || value === undefined || value === '') return '—'
  return String(value)
}

/** 前後の値（設定の変更）か、短い JSON。 */
function detailText(item: AuditItem): string {
  const d = item.detail
  if (item.action === 'org.settings.update' && d && typeof d === 'object' && 'before' in d && 'after' in d) {
    const before = (d as { before: Record<string, unknown> }).before ?? {}
    const after = (d as { after: Record<string, unknown> }).after ?? {}
    return Object.keys(after)
      .map((k) => `${SETTING_LABEL[k] ? t(SETTING_LABEL[k]) : k}: ${valueText(before[k])} → ${valueText(after[k])}`)
      .join(' / ')
  }
  if (d === null || d === undefined) return '—'
  const text = JSON.stringify(d)
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}
