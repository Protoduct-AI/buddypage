// プランと支払い（TK-3。SPEC v08 の 7.3）。使用量の区切りの中に出す。
//
// - 課金の差し込み口がある配置（クラウド版）だけ。`GET /api/org/billing` が 404・403 なら、何も出さない（OSS 版・メンバー）。
// - 申し込み・プランの変更・カード・請求書・解約は、外の支払いの画面に任せる（ここではボタンで送るだけ）。送り先の URL は
//   サーバーが作る（ここでは作らない・読まない）。
// - 帰り道（`?billing=done`）は、知らせを出すだけ。プランは変えない（正はサーバーの写し。知らせが届くまで少し掛かる）。
// - 申し込み・管理のボタンは owner だけ（サーバーも断る）。
// - 運営がプランを割り当てた組織（`assigned`）には、申し込みのボタンを出さず、払わなくてよいと書く（サーバーも 409
//   `plan_assigned` で断る）。前からの契約があれば「支払いと請求書」は残す（解約できるように）。
import { useCallback, useState } from 'react'
import { useLocation } from 'react-router'
import { Button } from '@/components/ui/button'
import { type MessageKey, t, formatDate } from '@/i18n'
import { ApiError } from '@/lib/api'
import { type BillingView, settingsApi } from './api'
import { Failed, Loading } from './parts'
import { useLoad } from './use-load'

/** 画面の外へ送る（テストが差し替える）。 */
export const billingNav = {
  go(url: string) {
    window.location.assign(url)
  },
}

/** 帰り道の印（`?billing=done` / `cancel`）。 */
function returnMark(search: string): 'done' | 'cancel' | null {
  const v = new URLSearchParams(search).get('billing')
  return v === 'done' || v === 'cancel' ? v : null
}

/** 断りの答えの印（`{ error: 'plan_assigned' }` など）。 */
const errorCode = (err: ApiError): string | null => {
  const body = err.body
  return typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
    ? (body as { error: string }).error
    : null
}

const billingDate = (ms: number) => formatDate(ms, { year: 'numeric', month: 'long', day: 'numeric' })

export function BillingBox({
  orgId,
  planLabel,
  downgradeNote = null,
}: {
  orgId: string
  planLabel: (plan: string) => string
  downgradeNote?: string | null
}) {
  const load = useCallback(() => settingsApi.billing(orgId), [orgId])
  const { state, reload } = useLoad(load)
  if (state.status === 'loading') return <Loading label={t('billing.loading')} />
  if (state.status === 'error') {
    const status = state.error instanceof ApiError ? state.error.status : 0
    if (status === 401 || status === 403 || status === 404) return null
    return <Failed text={t('billing.error')} onRetry={() => reload()} />
  }
  return (
    <BillingPanel
      orgId={orgId}
      data={state.data}
      planLabel={planLabel}
      downgradeNote={downgradeNote}
      onRefresh={(quiet) => reload(quiet)}
    />
  )
}

export function BillingPanel({
  orgId,
  data,
  planLabel,
  downgradeNote = null,
  onRefresh,
}: {
  orgId: string
  data: BillingView
  planLabel: (plan: string) => string
  /** 契約をやめる・下げる前に知っておくこと（T7。配置が差し込む文。契約のある組織の owner にだけ出す）。 */
  downgradeNote?: string | null
  /** 読み直す。`quiet` なら読み込み中の表示に戻さない（断りの文を残したまま、ボタンだけ今の答えにする）。 */
  onRefresh: (quiet?: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<MessageKey | null>(null)
  const location = useLocation()
  const [mark] = useState(() => returnMark(location.search))

  const open = async (action: () => Promise<{ url: string }>) => {
    setBusy(true)
    setProblem(null)
    try {
      const { url } = await action()
      billingNav.go(url)
    } catch (err) {
      const assignedNow = err instanceof ApiError && err.status === 409 && errorCode(err) === 'plan_assigned'
      setProblem(
        assignedNow
          ? 'billing.assigned'
          : err instanceof ApiError && err.status === 409
            ? 'billing.already'
            : 'billing.failed',
      )
      setBusy(false)
      // 画面を開いた後に割り当てられた: 古い申し込みのボタンと勧める文を消すため、要約を読み直す。
      if (assignedNow) onRefresh(true)
    }
  }

  const statusKey =
    data.status === 'past_due' || data.status === 'unpaid' || data.status === 'paused'
      ? (`billing.status.${data.status}` as MessageKey)
      : null
  const subscribed = data.status !== null
  const assigned = data.assigned === true
  const upgrades = subscribed || assigned ? [] : data.plans

  return (
    <section
      aria-labelledby="billing-title"
      className="mb-6 grid gap-4 rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad)"
    >
      <div className="grid gap-1">
        <h3 id="billing-title" className="text-h3 font-semibold">
          {t('billing.heading')}
        </h3>
        {assigned ? (
          <p className="text-(--color-text-sub)">{t('billing.assigned')}</p>
        ) : !subscribed ? (
          <p className="text-(--color-text-sub)">{t('billing.lead')}</p>
        ) : null}
      </div>

      {mark === 'done' ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-(--radius-box) bg-(--color-ok-wash) px-5 py-4"
        >
          <p className="text-(--color-ok)">{t('billing.done')}</p>
          <Button variant="outline" size="sm" onClick={() => onRefresh()}>
            {t('billing.refresh')}
          </Button>
        </div>
      ) : null}
      {mark === 'cancel' ? (
        <p role="status" className="text-(--color-text-sub)">
          {t('billing.cancelled')}
        </p>
      ) : null}

      {statusKey ? (
        <p role="alert" className="rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-4 text-(--color-warn)">
          {t(statusKey)}
        </p>
      ) : null}
      {data.periodEnd !== null &&
      (data.status === 'active' || data.status === 'trialing' || data.status === 'past_due') ? (
        <p className="text-(--color-text-sub)">
          {t(data.cancelAtPeriodEnd ? 'billing.cancelAt' : 'billing.renewsAt', { date: billingDate(data.periodEnd) })}
        </p>
      ) : null}

      {assigned && !data.hasAccount ? null : !data.configured ? (
        <p className="text-(--color-text-sub)">{t('billing.notConfigured')}</p>
      ) : !data.canManage ? (
        <p className="text-(--color-text-sub)">{t('billing.ownerOnly')}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {upgrades.map((plan) => (
            <Button
              key={plan}
              size="big"
              disabled={busy}
              onClick={() => open(() => settingsApi.billingCheckout(orgId, plan))}
            >
              {t('billing.upgrade', { plan: planLabel(plan) })}
            </Button>
          ))}
          {data.hasAccount ? (
            <Button
              variant="outline"
              size="big"
              disabled={busy}
              onClick={() => open(() => settingsApi.billingPortal(orgId))}
            >
              {t('billing.manage')}
            </Button>
          ) : null}
        </div>
      )}
      {data.canManage && subscribed ? <p className="text-(--color-text-sub)">{t('billing.manageLead')}</p> : null}
      {data.canManage && subscribed && !assigned && downgradeNote ? (
        <p data-testid="downgrade-note" className="text-(--color-text-sub)">
          {downgradeNote}
        </p>
      ) : null}
      {busy ? (
        <p role="status" className="text-(--color-text-sub)">
          {t('billing.opening')}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-(--color-warn)">
          {t(problem)}
        </p>
      ) : null}
    </section>
  )
}
