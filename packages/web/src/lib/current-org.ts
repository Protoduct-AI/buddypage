// 今の組織（TK-1b。SPEC v08 2f 章 F6 の 3・6）。左上の切り替えで選び、一覧・検索・フォルダ・作る・設定・招待に送る。
//
// - 値は `GET /api/me` の `orgs`（自分が owner・admin・member の組織）・`currentOrgId`・`teams` から入れる
//   （`seedCurrentOrg`。/api/me を読む所が呼ぶ）。選ぶと `PUT /api/me/current-org` で覚える（その人の画面だけ）。
// - 一覧・フォルダ・ピン留めは、読めてから読む（読める前に組織を言わずに読むと、全部の組織が混ざって出るため。TK-0 の危ない所1）。
// - 組織が決まらない人（ゲストとしてだけ居る人）は null。そのときは組織を送らない（前と同じ動き）。
// - サーバーの古い答え（`orgs` の無い答え）は、組織を送らない（前と同じ動き）。
import { useSyncExternalStore } from 'react'
import { api } from './api'
import { memoOwner } from './memo'

export interface OrgChoice {
  id: string
  name: string
  kind: 'instance' | 'personal' | 'team'
  role: 'owner' | 'admin' | 'member'
}

export interface CurrentOrgState {
  /** `/api/me` を読み終えたか（失敗も読み終えた扱い。そのときは組織を送らない）。 */
  loaded: boolean
  orgs: OrgChoice[]
  currentOrgId: string | null
  /** チームの組織を作る経路が開いている配置か（クラウド版）。 */
  teams: boolean
}

const EMPTY: CurrentOrgState = { loaded: false, orgs: [], currentOrgId: null, teams: false }
let state: CurrentOrgState = EMPTY
const listeners = new Set<() => void>()

function set(next: CurrentOrgState) {
  state = next
  for (const fn of listeners) fn()
}

const isChoice = (value: unknown): value is OrgChoice => {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    (v.kind === 'instance' || v.kind === 'personal' || v.kind === 'team') &&
    (v.role === 'owner' || v.role === 'admin' || v.role === 'member')
  )
}

/** `/api/me` の答えを入れる。形が違えば、組織は空（組織を送らない）。 */
export function seedCurrentOrg(me: unknown): void {
  const v = typeof me === 'object' && me !== null ? (me as Record<string, unknown>) : {}
  // 別の人になっていたら（ほかのタブでログインし直した）、前の人の控えと画面を残さない。
  const user = v.user as { id?: unknown } | null | undefined
  if (user !== undefined) memoOwner(typeof user?.id === 'string' ? user.id : null)
  const orgs = Array.isArray(v.orgs) ? v.orgs.filter(isChoice) : []
  const asked = typeof v.currentOrgId === 'string' ? v.currentOrgId : null
  const currentOrgId = asked !== null && orgs.some((o) => o.id === asked) ? asked : null
  set({ loaded: true, orgs, currentOrgId, teams: v.teams === true })
}

/** `/api/me` が読めなかった: 読み終えた扱いにして、組織は送らない（前と同じ動き。画面を止めない）。 */
export function seedCurrentOrgFailed(): void {
  if (!state.loaded) set({ ...EMPTY, loaded: true })
}

/** 今の組織の ID（無ければ null）。 */
export function currentOrgId(): string | null {
  return state.currentOrgId
}

/** 今の組織の全部（描き直しの外で読む）。 */
export function currentOrgState(): CurrentOrgState {
  return state
}

/** 今の組織の全部（変わると描き直す）。 */
export function useCurrentOrg(): CurrentOrgState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
    () => EMPTY,
  )
}

/** 組織を切り替える。サーバーが覚えてから、置き場を変える（失敗したら変えない）。 */
export async function switchOrg(orgId: string): Promise<void> {
  await api.put<{ currentOrgId: string }>('/api/me/current-org', { orgId })
  if (state.orgs.some((o) => o.id === orgId)) set({ ...state, currentOrgId: orgId })
}

/** 作った組織を足して、そこに切り替える（`POST /api/orgs` の後）。 */
export async function addAndSwitch(org: OrgChoice): Promise<void> {
  set({ ...state, orgs: [...state.orgs.filter((o) => o.id !== org.id), org] })
  await switchOrg(org.id)
}

/** 名前を変えた・消した後に、置き場を直す。消したときは、残りの先頭（既定の組織の順）に替える。 */
export function renameOrg(orgId: string, name: string): void {
  set({ ...state, orgs: state.orgs.map((o) => (o.id === orgId ? { ...o, name } : o)) })
}

/** 自分の役割が変わった（持ち主を渡した後。TK-1d）。 */
export function setOrgRole(orgId: string, role: OrgChoice['role']): void {
  set({ ...state, orgs: state.orgs.map((o) => (o.id === orgId ? { ...o, role } : o)) })
}

export function forgetOrg(orgId: string): void {
  const orgs = state.orgs.filter((o) => o.id !== orgId)
  const currentOrgId = state.currentOrgId === orgId ? (orgs[0]?.id ?? null) : state.currentOrgId
  set({ ...state, orgs, currentOrgId })
}

/** テストだけ: 読む前に戻す。 */
export function resetCurrentOrg(next: Partial<CurrentOrgState> | null = null): void {
  set(next === null ? EMPTY : { ...EMPTY, loaded: true, ...next })
}

/**
 * 複製の置き先（TK-1b）。自分の組織（メンバー以上）のものは元の組織（サーバーの既定。null を返す）。ほかの組織のもの
 * （ゲストとして見えるもの）は、今の組織。組織が分からないときは null（サーバーの既定: 作れる組織か、自分の組織）。
 */
export function duplicateTarget(sourceOrgId: string): string | null {
  if (state.orgs.some((o) => o.id === sourceOrgId)) return null
  return state.currentOrgId
}
