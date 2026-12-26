// 使用量（TK-2。SPEC v08 の 7.2、TC-4 の口 `GET /api/org/limits`）。
//
// - 数と上限は、いつもサーバーの答え（ここで数えない・決めない）。
// - 上限なし（OSS 版の既定 `source: 'none'`）のときは、区切りを出さない（OSS 版の画面を変えない）。
// - プランの名前と説明は、差し込み口（クラウド版の `usage`）に聞く。無ければプランの ID をそのまま出す。
// - 上限に当たった・越えた項目は、色だけでなく文字（札）で出す。プランを下げて越えた公開リンクは、止まっている数を出す
//   （新しいものから止まる。消していない）。
// - 1つのファイルの大きさの上限（`fileMaxBytes`。TD-7）は、項目を増やさずに下の文の1行で出す（使った量は「添付の合計」に入る）。
// - 組織の設定を見られない人（ゲスト・組織の外）には出さない（サーバーが 403・404 で断る）。
import type { ArtifactKind, OrgAllowance, OrgLimitName } from '@app/shared'
import { type ReactNode, useCallback, useEffect } from 'react'
import { formatDate, getLocale, type MessageKey, t, formatList } from '@/i18n'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { webSlots } from '@/slots'
import { settingsApi } from './api'
import { BillingBox } from './billing'
import { Chip, Failed, Loading, Section } from './parts'
import { useLoad } from './use-load'
import { formatUsageBytes } from '@/lib/usage-bytes'

const ITEMS: OrgLimitName[] = ['artifacts', 'attachmentBytes', 'publicLinks', 'members']
export { formatUsageBytes }

const amount = (name: OrgLimitName, n: number) => (name === 'attachmentBytes' ? formatUsageBytes(n) : String(n))

const kindNames = (kinds: ArtifactKind[]) => formatList(kinds.map((k) => t(`limit.kindName.${k}` as MessageKey)))

/** プランの、画面に出す名前（差し込み口に聞く。知らなければ ID）。 */
function planLabel(plan: string): string {
  const slot = webSlots().usage
  return slot?.planName(plan, getLocale()) ?? plan
}

function planNote(plan: string): string | null {
  const slot = webSlots().usage
  return slot?.planNote?.(plan, getLocale()) ?? null
}

/** プランを下げる前に知っておくこと（配置が差し込む。T7）。 */
function downgradeNote(sharedProjects: number): string | null {
  return webSlots().usage?.downgradeNote?.({ sharedProjects }, getLocale()) ?? null
}

/** 使用量を読む（`GET /api/org/limits`）。設定の画面が1回だけ読み、タブを出すかどうかにも使う（R1）。null の間は読まない。 */
export function useUsageLoad(orgId: string | null) {
  const load = useCallback(() => settingsApi.limits(orgId ?? ''), [orgId])
  return useLoad(orgId ? load : null)
}
export type UsageLoad = ReturnType<typeof useUsageLoad>

/** 使用量の区切りを出すか（null はまだ分からない）。出す条件は、下の UsageSection と同じ。 */
export function usageVisible(state: UsageLoad['state']): boolean | null {
  if (state.status === 'loading') return null
  if (state.status === 'error') {
    const status = state.error instanceof ApiError ? state.error.status : 0
    return !(status === 401 || status === 403 || status === 404)
  }
  return state.data.source !== 'none'
}

export function UsageSection({ orgId, usage }: { orgId: string; usage?: UsageLoad }) {
  const own = useUsageLoad(usage ? null : orgId)
  const { state, reload } = usage ?? own
  if (state.status === 'loading') return <Loading label={t('usage.loading')} />
  if (state.status === 'error') {
    const status = state.error instanceof ApiError ? state.error.status : 0
    // 見られない人・口の無いサーバーには、区切りを出さない。
    if (status === 401 || status === 403 || status === 404) return null
    return <Failed text={t('usage.error')} onRetry={() => reload()} />
  }
  const data = state.data
  if (data.source === 'none') return null
  // プランと支払い（TK-3）は、プランで上限が決まる配置だけ（課金の口が無ければ、BillingBox は何も出さない）。
  return (
    <UsageView
      data={data}
      billing={
        data.source === 'plan' ? (
          <BillingBox
            orgId={orgId}
            planLabel={planLabel}
            downgradeNote={downgradeNote(data.items.sharedProjects?.used ?? 0)}
          />
        ) : null
      }
    />
  )
}

export function UsageView({ data, billing = null }: { data: OrgAllowance; billing?: ReactNode }) {
  const kinds = Object.keys(data.kinds) as ArtifactKind[]
  const createOff = kinds.filter((k) => !data.kinds[k].create)
  const linkOff = kinds.filter((k) => !data.kinds[k].publicLink)
  const links = data.items.publicLinks
  // プランを下げて越えた公開リンク（新しいものから止まる。サーバーの決まりと同じ数え方。プランのときだけ）。
  const pausedLinks = data.source === 'plan' && links.max !== null ? Math.max(0, links.used - links.max) : 0
  const anyFull = ITEMS.some((name) => {
    const item = data.items[name]
    return item.max !== null && item.used >= item.max
  })
  const note = data.plan ? planNote(data.plan) : null
  // ごみ箱などの「使用量を見る」（/settings#usage）から来たら、この区切りを見せる。
  useEffect(() => {
    if (typeof window === 'undefined' || window.location.hash !== '#usage') return
    document.getElementById('usage-title')?.scrollIntoView?.({ block: 'start' })
  }, [])
  return (
    <Section id="usage" title={t('usage.title')} lead={t('usage.lead')}>
      {billing}
      {data.source === 'plan' && data.plan ? (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <p className="font-semibold">{t('usage.plan', { plan: planLabel(data.plan) })}</p>
          {note ? <p className="text-(--color-text-sub)">{note}</p> : null}
        </div>
      ) : null}
      {data.source === 'config' ? <p className="mb-4 text-(--color-text-sub)">{t('usage.source.config')}</p> : null}
      {data.problems.length > 0 ? (
        <p role="alert" className="mb-4 rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-4 text-(--color-warn)">
          {t('usage.problems')}
        </p>
      ) : null}
      <ul
        aria-label={t('usage.listLabel')}
        className="grid gap-2 rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad)"
      >
        {ITEMS.map((name) => (
          <UsageRow key={name} name={name} item={data.items[name]} />
        ))}
      </ul>
      <div className="mt-4 grid gap-2 text-(--color-text-sub)">
        {typeof data.fileMaxBytes === 'number' ? (
          <p>{t('usage.fileMax', { size: formatUsageBytes(data.fileMaxBytes) })}</p>
        ) : null}
        {data.newAccountLinks ? (
          <p>
            {t('usage.newAccountLinks', {
              max: data.newAccountLinks.max,
              date: formatDate(data.newAccountLinks.until, { dateStyle: 'medium', timeStyle: 'short' }),
            })}
          </p>
        ) : null}
        {pausedLinks > 0 ? <p>{t('usage.pausedLinks', { count: pausedLinks })}</p> : null}
        {createOff.length > 0 ? <p>{t('usage.kindsOff', { kinds: kindNames(createOff) })}</p> : null}
        {linkOff.length > 0 ? <p>{t('usage.linkKindsOff', { kinds: kindNames(linkOff) })}</p> : null}
        {anyFull ? <p>{t(data.source === 'plan' ? 'usage.atLimit.plan' : 'usage.atLimit.config')}</p> : null}
      </div>
    </Section>
  )
}

function UsageRow({ name, item }: { name: OrgLimitName; item: OrgAllowance['items'][OrgLimitName] }) {
  const label = t(`usage.item.${name}` as MessageKey)
  const used = amount(name, item.used)
  const max = item.max === null ? null : amount(name, item.max)
  const over = item.max !== null && item.used > item.max
  const full = item.max !== null && item.used >= item.max
  const ratio = item.max === null ? 0 : item.max === 0 ? 1 : Math.min(1, item.used / item.max)
  return (
    <li className="grid gap-2 rounded-(--radius-row) px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{label}</span>
        <span className="flex items-center gap-2">
          {over ? <Chip tone="warn">{t('usage.over')}</Chip> : full ? <Chip tone="warn">{t('usage.full')}</Chip> : null}
          {max === null ? (
            <span className="text-(--color-text-sub)">
              {used}
              <span className="ml-2">{t('usage.unlimited')}</span>
            </span>
          ) : (
            <span className="text-(--color-text-sub)">
              <span aria-hidden="true">{t('usage.of', { used, max })}</span>
              <span className="sr-only">{t('usage.ofLabel', { used, max })}</span>
            </span>
          )}
        </span>
      </div>
      {max !== null ? (
        <div aria-hidden="true" className="h-2 overflow-hidden rounded-(--radius-full) bg-(--color-bg-sunken)">
          <div
            className={cn('h-full rounded-(--radius-full)', full ? 'bg-(--color-warn)' : 'bg-foreground')}
            style={{ width: `${Math.round(ratio * 100)}%` }}
          />
        </div>
      ) : null}
    </li>
  )
}
