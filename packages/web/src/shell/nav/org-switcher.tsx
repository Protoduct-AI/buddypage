// 左上の組織の切り替え（TK-1b。SPEC v08 2f 章 F6 の 3）。
//
// - 出すのは、自分が owner・admin・member の組織だけ（ゲストの組織は出さない。ゲストとして見えるものは「共有されたもの」に）。
// - 組織が1つで、チームの組織を作れない配置（セルフホスト＝OSS 版）では、何も出さない（OSS 版の画面を変えない）。
// - 選ぶと、サーバーに覚えさせてから切り替える（`PUT /api/me/current-org`）。失敗したら替えない。
// - 「組織を作る」はクラウド版（`teams`）だけ。作れるかはサーバーが決める（設定で許した人だけ。TK-1a）。断られたら理由を出す。
// - 組織の名前は人が書いたものなので、React の文字としてだけ出す。
import { Building2, ChevronsUpDown, Plus, Settings, User } from 'lucide-react'
import { useId, useState } from 'react'
import { useNavigate } from 'react-router'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { ApiError, api } from '@/lib/api'
import { addAndSwitch, type OrgChoice, switchOrg, useCurrentOrg } from '@/lib/current-org'
import { cn } from '@/lib/utils'

/** 組織の名前の上限（文字。TK-1a の `MAX_ORG_NAME_CHARS` と同じ）。 */
export const ORG_NAME_MAX = 80

/** 組織の見出し（人ごとの組織は「個人」と添える）。 */
export function orgLabel(org: Pick<OrgChoice, 'name' | 'kind'>): string {
  return org.kind === 'personal' ? t('org.personal') : org.name
}

export const roleText = (role: OrgChoice['role']) => t(`org.role.${role}`)

function OrgIcon({ kind, className }: { kind: OrgChoice['kind']; className?: string }) {
  const Icon = kind === 'personal' ? User : Building2
  return <Icon className={cn('size-4 flex-none', className)} aria-hidden="true" />
}

/** 切り替えを出すか（組織が2つ以上か、チームの組織を作れる配置）。 */
export function showsSwitcher(state: { orgs: readonly unknown[]; teams: boolean }): boolean {
  return state.orgs.length > 1 || state.teams
}

export function OrgSwitcher({ triggerClass, onNavigate }: { triggerClass: string; onNavigate?: () => void }) {
  const org = useCurrentOrg()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  if (!org.loaded || !showsSwitcher(org)) return null
  const current = org.orgs.find((o) => o.id === org.currentOrgId) ?? null

  const choose = (orgId: string) => {
    if (busy || orgId === org.currentOrgId) return
    setBusy(true)
    switchOrg(orgId).then(
      () => {
        setBusy(false)
        const next = org.orgs.find((o) => o.id === orgId)
        // 前の組織のフォルダ・文書の道に残らないよう、一覧の頭に戻る。
        navigate('/')
        onNavigate?.()
        if (next) toast.success(t('org.switched', { name: orgLabel(next) }))
      },
      () => {
        setBusy(false)
        toast.error(t('org.switchFailed'))
      },
    )
  }

  return (
    <div className="pb-3">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(triggerClass, 'bg-(--color-bg-paper) shadow-(--shadow-card)')}
            aria-label={t('org.switcher', { name: current ? orgLabel(current) : t('org.none') })}
            aria-busy={busy || undefined}
            data-testid="org-switcher"
          >
            {current ? <OrgIcon kind={current.kind} /> : <Building2 className="size-4 flex-none" aria-hidden="true" />}
            <span className="min-w-0 flex-1 truncate text-left font-semibold text-foreground">
              {current ? orgLabel(current) : t('org.none')}
            </span>
            <ChevronsUpDown className="size-4 flex-none" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-64 p-1.5">
          <DropdownMenuLabel className="text-caption text-muted-foreground">{t('org.menuTitle')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={org.currentOrgId ?? ''} onValueChange={choose}>
            {org.orgs.map((o) => (
              <DropdownMenuRadioItem key={o.id} value={o.id} className="min-h-11">
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{orgLabel(o)}</span>
                  <span className="truncate text-caption text-muted-foreground">{roleText(o.role)}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              navigate('/settings#settings-org')
              onNavigate?.()
            }}
          >
            <Settings className="size-4" aria-hidden="true" />
            {t('org.settings')}
          </DropdownMenuItem>
          {org.teams ? (
            <DropdownMenuItem onSelect={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden="true" />
              {t('org.create')}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateOrgDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={() => {
          navigate('/')
          onNavigate?.()
        }}
      />
    </div>
  )
}

/** 組織を作る窓（`POST /api/orgs`。TK-1a）。作れたら、その組織に切り替える。 */
function CreateOrgDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: () => void
}) {
  const inputId = useId()
  const errorId = useId()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const close = (next: boolean) => {
    if (!next) {
      setName('')
      setProblem(null)
    }
    onOpenChange(next)
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            const value = name.trim()
            if (!value || busy) return
            setBusy(true)
            setProblem(null)
            api
              .post<{ org: { id: string; name: string; kind: 'team'; role: 'owner' } }>('/api/orgs', { name: value })
              .then((made) => addAndSwitch({ id: made.org.id, name: made.org.name, kind: 'team', role: 'owner' }))
              .then(
                () => {
                  setBusy(false)
                  close(false)
                  toast.success(t('org.created', { name: value }))
                  onCreated()
                },
                (error: unknown) => {
                  setBusy(false)
                  setProblem(createFailure(error))
                },
              )
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('org.createTitle')}</DialogTitle>
            <DialogDescription>{t('org.createLead')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor={inputId} className="text-small font-medium">
              {t('org.nameLabel')}
            </label>
            <input
              id={inputId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={ORG_NAME_MAX}
              required
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? errorId : undefined}
              className="h-(--size-hit-main) rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-4 text-foreground outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
            />
            {problem ? (
              <p id={errorId} role="alert" className="text-small text-(--color-danger)">
                {problem}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => close(false)}>
              {t('ui.cancel')}
            </Button>
            <Button type="submit" disabled={busy || name.trim() === ''}>
              {t('org.createButton')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** 作れなかった理由（人が読む文）。 */
export function createFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.message === 'team_org_not_allowed') return t('org.error.notAllowed')
    if (error.message === 'team_org_limit') return t('org.error.limit')
    if (error.message === 'invalid_name') return t('org.error.name')
    if (error.message === 'maintenance') return t('settings.reason.maintenance')
    if (error.status === 429) return t('error.rateLimited')
  }
  return t('org.error.generic')
}
