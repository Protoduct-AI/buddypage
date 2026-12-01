// API キー（T1-8a3 の /api/api-keys）。発行・一覧・取り消し。
// 元にしたもの: Glance の components/ApiKeyDialog.tsx と routes/settings-keys.tsx（MIT。NOTICE の 1.1）。
// 新しい範囲（読む／書く／共有／ごみ箱）と、期限は必須（決まった日数から選ぶ）、に作り直した。
//
// 決まり（SPEC 7.3）:
// - **キーの元の値は、作った直後に1回だけ見せる。** 窓を閉じたら、画面の状態からも消す（もう一度開いても出ない）。
//   一覧には、秘密でない頭の部分（`appk_` ＋ 6字）だけを出す。
// - 一覧は自分のキーだけ（サーバーが絞る）。取り消した・期限の切れたキーも一覧に残し、操作は出さない。
// - 作るときの答えを受け取れなかったら、一覧から取り消して作り直す（SPEC 6.1 の冪等の例外）。
import type { ApiKeyScope } from '@app/shared'
import { Copy, KeyRound } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { type MessageKey, t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { type ApiKeyItem, type KeyLimits, type MintedKey, failureText, formatDay, settingsApi } from './api'
import { Chip, Confirm, cell, Empty, Failed, head, Loading, Section, TableBox } from './parts'
import { useLoad } from './use-load'

const scopeLabel = (scope: string) => t(`settings.keys.scope.${scope}` as MessageKey)

/**
 * 範囲の選びを変える（T2b-2。SPEC v06 R1）。「返信だけ」を選ぶと「読む」も付ける（返信だけでは何も読めない）。「読む」を
 * 外すと「返信だけ」も外す。並びは、サーバーの並び（`limits.scopes`）のまま。
 */
export function toggleScope(
  all: readonly ApiKeyScope[],
  prev: readonly ApiKeyScope[],
  scope: ApiKeyScope,
  checked: boolean,
): ApiKeyScope[] {
  const next = new Set(prev)
  if (checked) {
    next.add(scope)
    if (scope === 'comments:reply') next.add('artifacts:read')
  } else {
    next.delete(scope)
    if (scope === 'artifacts:read') next.delete('comments:reply')
  }
  return all.filter((s) => next.has(s))
}

const STATUS_TONE = { active: 'ok', expired: 'warn', revoked: 'off', unusable: 'warn' } as const

export function KeysSection() {
  const { state, reload } = useLoad(settingsApi.keys)
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<ApiKeyItem | null>(null)

  const revoke = (item: ApiKeyItem) => {
    setRevoking(null)
    settingsApi.revokeKey(item.id).then(
      () => {
        toast.success(t('settings.keys.revoked', { name: item.name }))
        reload(true)
      },
      (error) => toast.error(t('settings.failed', { reason: failureText(error) })),
    )
  }

  const limits = state.status === 'ready' ? state.data.limits : null
  return (
    <Section
      id="settings-keys"
      title={t('settings.keys.title')}
      lead={t('settings.keys.lead')}
      action={
        <Button onClick={() => setCreating(true)} disabled={!limits}>
          <KeyRound aria-hidden="true" />
          {t('settings.keys.create')}
        </Button>
      }
    >
      {state.status === 'loading' ? (
        <Loading label={t('settings.loading')} />
      ) : state.status === 'error' ? (
        <Failed text={t('settings.keys.error')} onRetry={() => reload()} />
      ) : state.data.items.length === 0 ? (
        <Empty text={t('settings.keys.empty')} />
      ) : (
        <TableBox label={t('settings.keys.title')}>
          <thead>
            <tr className="text-caption text-muted-foreground">
              <th scope="col" className={head}>
                {t('settings.keys.col.name')}
              </th>
              <th scope="col" className={cn(head, 'max-[899px]:hidden')}>
                {t('settings.keys.col.scopes')}
              </th>
              <th scope="col" className={cn(head, 'max-[1100px]:hidden')}>
                {t('settings.keys.col.created')}
              </th>
              <th scope="col" className={cn(head, 'max-[520px]:hidden')}>
                {t('settings.keys.col.expires')}
              </th>
              <th scope="col" className={cn(head, 'max-[1100px]:hidden')}>
                {t('settings.keys.col.lastUsed')}
              </th>
              <th scope="col" className={head}>
                {t('settings.keys.col.status')}
              </th>
              <th scope="col" className={head}>
                <span className="sr-only">{t('settings.keys.col.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {state.data.items.map((item) => {
              const live = item.status === 'active'
              return (
                <tr key={item.id} className={cn(!live && 'opacity-70')} data-status={item.status}>
                  <th scope="row" className={cn(cell, 'rounded-l-(--radius-row) font-semibold text-foreground')}>
                    <span className="block">{item.name}</span>
                    <code className="text-caption font-normal text-(--color-text-sub)">{item.prefix}…</code>
                  </th>
                  <td className={cn(cell, 'max-[899px]:hidden')}>{item.scopes.map(scopeLabel).join('・')}</td>
                  <td className={cn(cell, 'whitespace-nowrap max-[1100px]:hidden')}>{formatDay(item.createdAt)}</td>
                  <td className={cn(cell, 'whitespace-nowrap max-[520px]:hidden')}>
                    {formatDay(item.expiresAt) ?? t('settings.noExpiry')}
                  </td>
                  <td className={cn(cell, 'whitespace-nowrap max-[1100px]:hidden')}>
                    {formatDay(item.lastUsedAt) ?? t('settings.never')}
                  </td>
                  <td className={cn(cell, 'whitespace-nowrap')}>
                    <Chip tone={STATUS_TONE[item.status]}>{t(`settings.keys.status.${item.status}`)}</Chip>
                  </td>
                  <td className={cn(cell, 'rounded-r-(--radius-row) text-right')}>
                    {live ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={t('settings.keys.revokeLabel', { name: item.name })}
                        onClick={() => setRevoking(item)}
                      >
                        {t('settings.keys.revoke')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </TableBox>
      )}

      {limits ? (
        <CreateKeyDialog
          open={creating}
          limits={limits}
          onClose={() => setCreating(false)}
          onCreated={() => reload(true)}
        />
      ) : null}
      <Confirm
        open={revoking !== null}
        title={t('settings.keys.revokeTitle', { name: revoking?.name ?? '' })}
        body={t('settings.keys.revokeBody')}
        action={t('settings.keys.revoke')}
        onCancel={() => setRevoking(null)}
        onConfirm={() => revoking && revoke(revoking)}
      />
    </Section>
  )
}

/** キーを作る窓。作ったら、同じ窓で元の値を1回だけ見せる。閉じたら、値を捨てる。 */
export function CreateKeyDialog({
  open,
  limits,
  onClose,
  onCreated,
}: {
  open: boolean
  limits: KeyLimits
  onClose: () => void
  onCreated: (key: MintedKey) => void
}) {
  const ids = useId()
  const [name, setName] = useState('')
  const [days, setDays] = useState(limits.defaultDurationDays)
  const [scopes, setScopes] = useState<ApiKeyScope[]>(limits.defaultScopes)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [minted, setMinted] = useState<MintedKey | null>(null)

  const close = () => {
    // 元の値は、ここで捨てる（もう一度開いても出ない）。
    setMinted(null)
    setName('')
    setDays(limits.defaultDurationDays)
    setScopes(limits.defaultScopes)
    setError(null)
    setBusy(false)
    onClose()
  }

  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > limits.maxNameLength) {
      setError(t('settings.keys.error.invalid_name', { max: limits.maxNameLength }))
      return
    }
    if (scopes.length === 0) {
      setError(t('settings.keys.error.invalid_scopes'))
      return
    }
    setBusy(true)
    setError(null)
    settingsApi.createKey({ name: trimmed, expiresInDays: days, scopes }).then(
      (key) => {
        setBusy(false)
        setMinted(key)
        onCreated(key)
      },
      (failure) => {
        setBusy(false)
        const code = failure instanceof ApiError ? failure.message : ''
        setError(
          code === 'invalid_name'
            ? t('settings.keys.error.invalid_name', { max: limits.maxNameLength })
            : code === 'invalid_expiry' || code === 'invalid_scopes'
              ? t(`settings.keys.error.${code}`)
              : code === 'api_key_limit'
                ? t('settings.keys.error.api_key_limit', { max: limits.maxActiveKeys })
                : failure instanceof ApiError && failure.status < 500
                  ? failureText(failure)
                  : t('settings.keys.error.no_response'),
        )
      },
    )
  }

  const copy = () => {
    if (!minted) return
    const done = () => toast.success(t('settings.keys.secret.copied'))
    const fail = () => toast.error(t('settings.keys.secret.copyFailed'))
    try {
      navigator.clipboard.writeText(minted.secret).then(done, fail)
    } catch {
      fail()
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent>
        {minted ? (
          <div className="grid gap-5">
            <DialogHeader>
              <DialogTitle>{t('settings.keys.secret.title')}</DialogTitle>
              <DialogDescription>{t('settings.keys.secret.lead')}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <label htmlFor={`${ids}-secret`} className="text-small font-semibold">
                {t('settings.keys.secret.label')}
              </label>
              <div className="flex gap-2">
                <Input
                  id={`${ids}-secret`}
                  readOnly
                  value={minted.secret}
                  onFocus={(event) => event.currentTarget.select()}
                  className="font-mono"
                />
                <Button variant="secondary" onClick={copy}>
                  <Copy aria-hidden="true" />
                  {t('settings.keys.secret.copy')}
                </Button>
              </div>
              <p className="text-small text-(--color-text-sub)">{t('settings.keys.secret.lost')}</p>
            </div>
            <DialogFooter>
              <Button onClick={close}>{t('settings.keys.secret.done')}</Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid gap-5"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('settings.keys.dialog.title')}</DialogTitle>
              <DialogDescription>{t('settings.keys.dialog.lead')}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <label htmlFor={`${ids}-name`} className="text-small font-semibold">
                {t('settings.keys.dialog.name')}
              </label>
              <Input
                id={`${ids}-name`}
                value={name}
                maxLength={limits.maxNameLength}
                placeholder={t('settings.keys.dialog.namePlaceholder')}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-small font-semibold">{t('settings.keys.dialog.expiry')}</legend>
              <div className="flex flex-wrap gap-2">
                {limits.durations.map((value) => (
                  <label
                    key={value}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-(--radius-item) bg-(--color-bg-sunken) px-3 has-checked:bg-(--color-ai) has-checked:text-(--color-text-on-dark) has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)"
                  >
                    <input
                      type="radio"
                      name={`${ids}-days`}
                      value={value}
                      checked={days === value}
                      onChange={() => setDays(value)}
                      className="size-4 accent-(--color-on) outline-none"
                    />
                    <span>{t('settings.keys.dialog.days', { days: value })}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="grid gap-1" aria-describedby={`${ids}-scopes-hint`}>
              <legend className="mb-1 text-small font-semibold">{t('settings.keys.dialog.scopes')}</legend>
              <p id={`${ids}-scopes-hint`} className="mb-1 text-small text-(--color-text-sub)">
                {t('settings.keys.dialog.scopesHint')}
              </p>
              {limits.scopes.map((scope) => (
                <label
                  key={scope}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-(--radius-item) px-3 hover:bg-accent has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)"
                >
                  <input
                    type="checkbox"
                    value={scope}
                    checked={scopes.includes(scope)}
                    aria-describedby={scope === 'comments:reply' ? `${ids}-reply-detail` : undefined}
                    onChange={(event) =>
                      setScopes((prev) => toggleScope(limits.scopes, prev, scope, event.target.checked))
                    }
                    className="size-5 shrink-0 accent-(--color-on) outline-none"
                  />
                  <span className="flex flex-col py-2">
                    <span>{scopeLabel(scope)}</span>
                    {scope === 'comments:reply' ? (
                      <span id={`${ids}-reply-detail`} className="text-small text-(--color-text-sub)">
                        {t('settings.keys.dialog.replyDetail')}
                      </span>
                    ) : null}
                  </span>
                </label>
              ))}
              {/* 本文を書ける範囲の注意（T2b-2。SPEC v05 3章「送られた対応の権限の読み方」）。書くを選んでいる間だけ。 */}
              {scopes.includes('artifacts:write') ? (
                <p
                  role="note"
                  data-slot="write-warning"
                  className="mt-1 rounded-(--radius-item) bg-(--color-warn-wash) px-3 py-2 text-small"
                >
                  {t('settings.keys.dialog.writeWarning')}
                </p>
              ) : null}
            </fieldset>
            {error ? (
              <p
                role="alert"
                className="rounded-(--radius-item) bg-(--color-danger-wash) px-3 py-2 text-(--color-danger)"
              >
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={close}>
                {t('ui.cancel')}
              </Button>
              <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
                {busy ? t('settings.keys.dialog.creating') : t('settings.keys.dialog.submit')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
