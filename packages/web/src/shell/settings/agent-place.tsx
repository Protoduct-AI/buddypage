// 「エージェントとつなぐ」の置き場の段（T6。SPEC_projects v12 の 4章の画面の表、7章「エージェントの置き場の決まり」）。
// エージェントが作るときに場所を言わなければ、ここに置く。今の組織の、自分の分だけ（`users.preferences` の
// `agentFolderByOrg`。人の画面からだけ書ける）。
//
// 決まり:
// - 選べるのは「組織の直下（既定）」、プロジェクト、その中のフォルダ（段を字下げで出す）。共有のプロジェクトは、自分が編集より
//   上のときだけ（入れられないところは出さない。本当の判定はサーバー）。
// - 組織の外の人が居るプロジェクトを選ぶと「組織の外の人にも見えます」と添える。
// - 決めた置き場が使えなくなった（`lost`）ら「置き場が直下に戻りました」。共有が止まっている間は、直下に置くと添える。
// - 切り替え `PROJECTS_MODE` が `on` でない配置（口が 404）と、プロジェクトが1つも無いときは、この段を出さない。
// - クライアントの名前ごとの手順は書かない（手引き docs/agents.md）。
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { t } from '@/i18n'
import { useCurrentOrg } from '@/lib/current-org'
import { type Folder, listApi } from '../list/api'
import { type AgentFolderView, failureText, settingsApi } from './api'

const EDIT_ROLES = new Set(['editor', 'manager'])

interface Choice {
  id: string
  label: string
  depth: number
  hasGuests: boolean
}

/** 置き場に選べるフォルダ（プロジェクトの順に、その中のフォルダを段ごとに）。 */
export function placeChoices(items: readonly Folder[], orgId: string): Choice[] {
  const mine = items.filter((f) => f.orgId === orgId && f.org === undefined)
  const children = new Map<string, Folder[]>()
  for (const f of mine) {
    if (f.parentId === null) continue
    const list = children.get(f.parentId) ?? []
    list.push(f)
    children.set(f.parentId, list)
  }
  const out: Choice[] = []
  const walk = (folder: Folder, depth: number, hasGuests: boolean) => {
    out.push({ id: folder.id, label: folder.name, depth, hasGuests })
    for (const child of children.get(folder.id) ?? []) walk(child, depth + 1, hasGuests)
  }
  for (const top of mine) {
    if (top.parentId !== null || !top.project) continue
    const shared = top.project.state !== 'off'
    if (shared && !(top.project.role !== null && EDIT_ROLES.has(top.project.role))) continue
    walk(top, 0, shared && top.project.hasGuests)
  }
  return out
}

type Loaded =
  | { status: 'loading' }
  | { status: 'hidden' }
  | { status: 'ready'; view: AgentFolderView; choices: Choice[] }

export function AgentPlaceSection() {
  const orgId = useCurrentOrg().currentOrgId
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [busy, setBusy] = useState(false)
  const id = useId()

  useEffect(() => {
    if (!orgId) {
      setLoaded({ status: 'hidden' })
      return
    }
    let live = true
    setLoaded({ status: 'loading' })
    Promise.all([listApi.folders(orgId), settingsApi.agentFolder(orgId)]).then(
      ([page, view]) => {
        if (!live) return
        const choices = page.projectsMode === 'on' ? placeChoices(page.items, orgId) : []
        // プロジェクトが無ければ出さない。ただし、決めた置き場が使えなくなったことは知らせる。
        if (choices.length === 0 && view.state !== 'lost') setLoaded({ status: 'hidden' })
        else setLoaded({ status: 'ready', view, choices })
      },
      // 切り替えが `off`（404）、読めない: 出さない（今の画面のまま）。
      () => live && setLoaded({ status: 'hidden' }),
    )
    return () => {
      live = false
    }
  }, [orgId])

  if (loaded.status !== 'ready' || !orgId) return null
  const { view, choices } = loaded
  const chosen = view.state === 'ok' || view.state === 'paused' ? view.folderId : null
  const selected = choices.find((c) => c.id === chosen) ?? null

  const choose = (value: string) => {
    const folderId = value === '' ? null : value
    setBusy(true)
    settingsApi.setAgentFolder(orgId, folderId).then(
      (next) => {
        setBusy(false)
        setLoaded({ status: 'ready', view: next, choices })
        toast.success(t('settings.agents.place.saved'))
      },
      (error) => {
        setBusy(false)
        toast.error(t('settings.failed', { reason: failureText(error) }))
      },
    )
  }

  return (
    <div className="mb-8 max-w-180" data-slot="agent-place">
      <h3 id="settings-agents-place" className="mb-1 text-ui font-semibold">
        {t('settings.agents.place.title')}
      </h3>
      <p className="mb-3 text-small text-(--color-text-sub)">{t('settings.agents.place.lead')}</p>
      {view.state === 'lost' ? (
        <p
          role="status"
          data-slot="agent-place-lost"
          className="mb-3 rounded-(--radius-box) bg-(--color-warn-wash) px-4 py-3 text-small"
        >
          {t('settings.agents.place.lost')}
        </p>
      ) : null}
      <label htmlFor={`${id}-place`} className="mb-1 block text-caption text-muted-foreground">
        {t('settings.agents.place.label')}
      </label>
      <select
        id={`${id}-place`}
        value={selected?.id ?? ''}
        disabled={busy}
        onChange={(event) => choose(event.target.value)}
        className="h-(--size-hit-main) w-full max-w-120 rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 text-ui outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
      >
        <option value="">{t('settings.agents.place.top')}</option>
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {`${'　'.repeat(c.depth)}${c.label}`}
          </option>
        ))}
      </select>
      {selected?.hasGuests ? (
        <p role="note" data-slot="agent-place-guests" className="mt-2 text-small">
          {t('settings.agents.place.guests')}
        </p>
      ) : null}
      {view.state === 'paused' ? (
        <p role="note" data-slot="agent-place-paused" className="mt-2 text-small text-(--color-text-sub)">
          {t('settings.agents.place.paused')}
        </p>
      ) : null}
    </div>
  )
}
