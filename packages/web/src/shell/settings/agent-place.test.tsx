// 「エージェントとつなぐ」の置き場の段（T6）のテスト。サーバーは作り物の fetch（答えの形は packages/api の
// routes/auth.ts の `/api/me/agent-folder` と routes/folders.ts の `GET /folders`）。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { seedCurrentOrg } from '@/lib/current-org'
import type { Folder } from '../list/api'
import { AgentPlaceSection, placeChoices } from './agent-place'

const ORG = 'org-1'

const project = (
  fields: Partial<Folder> & { id: string },
  p: Partial<NonNullable<Folder['project']>> = {},
): Folder => ({
  orgId: ORG,
  name: fields.id,
  parentId: null,
  projectId: fields.id,
  project: { state: 'off', role: null, description: null, memberCount: 0, hasGuests: false, needsManager: false, ...p },
  ...fields,
})
const inner = (id: string, parentId: string): Folder => ({ id, orgId: ORG, name: id, parentId, projectId: parentId })

const FOLDERS: Folder[] = [
  project({ id: 'Organize' }),
  inner('Organize inner', 'Organize'),
  project({ id: 'Shared' }, { state: 'on', role: 'editor', memberCount: 3, hasGuests: true }),
  inner('Shared inner', 'Shared'),
  project({ id: 'Read only' }, { state: 'on', role: 'viewer', memberCount: 2 }),
  project({ id: 'Not mine' }, { state: 'on', role: null, needsManager: true }),
  project({ id: 'Paused' }, { state: 'paused', role: 'manager', memberCount: 1 }),
  // ほかの組織（ゲストとして入っている）は、ここでは出さない。
  { ...project({ id: 'Elsewhere', orgId: 'org-2' }, { state: 'on', role: 'editor' }), org: { id: 'org-2', name: 'B' } },
]

type Reply = { status: number; body: unknown }
let calls: { method: string; path: string; body: unknown }[] = []
let replies: Record<string, Reply> = {}
const realFetch = globalThis.fetch

beforeEach(() => {
  setLocale('ja')
  seedCurrentOrg({ orgs: [{ id: ORG, name: 'A', kind: 'team', role: 'member' }], currentOrgId: ORG })
  calls = []
  replies = {
    [`GET /api/folders?orgId=${ORG}`]: { status: 200, body: { orgId: ORG, projectsMode: 'on', items: FOLDERS } },
    [`GET /api/me/agent-folder?orgId=${ORG}`]: { status: 200, body: { orgId: ORG, folderId: null, state: 'none' } },
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const reply = replies[`${method} ${path}`] ?? { status: 404, body: { error: 'not_found', message: 'x' } }
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

async function show() {
  await act(async () => {
    render(<AgentPlaceSection />)
  })
}
const options = () => [...document.querySelectorAll('[data-slot="agent-place"] option')].map((o) => o.textContent)

describe('placeChoices', () => {
  test('own organization only; organize projects; shared projects only with editor or manager; inner folders indented', () => {
    expect(placeChoices(FOLDERS, ORG).map((c) => `${'>'.repeat(c.depth)}${c.label}:${c.hasGuests}`)).toEqual([
      'Organize:false',
      '>Organize inner:false',
      'Shared:true',
      '>Shared inner:true',
      'Paused:false',
    ])
  })
})

describe('the placement section', () => {
  test('lists the top of the organization first, then the choices; choosing one saves it and notes the guests', async () => {
    await show()
    expect(screen.getByRole('heading', { name: 'エージェントの置き場' })).toBeTruthy()
    expect(options()).toEqual([
      '組織の直下（既定）',
      'Organize',
      '　Organize inner',
      'Shared',
      '　Shared inner',
      'Paused',
    ])
    const select = screen.getByLabelText('置き場') as HTMLSelectElement
    expect(select.value).toBe('')
    replies['PUT /api/me/agent-folder'] = { status: 200, body: { orgId: ORG, folderId: 'Shared inner', state: 'ok' } }
    await act(async () => {
      fireEvent.change(select, { target: { value: 'Shared inner' } })
    })
    expect(calls.at(-1)).toEqual({
      method: 'PUT',
      path: '/api/me/agent-folder',
      body: { orgId: ORG, folderId: 'Shared inner' },
    })
    await waitFor(() => expect(select.value).toBe('Shared inner'))
    expect(document.querySelector('[data-slot="agent-place-guests"]')?.textContent).toBe('組織の外の人にも見えます')
    // クライアントの名前は書かない（手順は手引きへ）。
    expect(document.body.textContent).not.toMatch(/Claude|ChatGPT|Cursor|Codex|OAuth/)
  })

  test('back to the top sends null', async () => {
    replies[`GET /api/me/agent-folder?orgId=${ORG}`] = {
      status: 200,
      body: { orgId: ORG, folderId: 'Organize', state: 'ok' },
    }
    await show()
    const select = screen.getByLabelText('置き場') as HTMLSelectElement
    expect(select.value).toBe('Organize')
    replies['PUT /api/me/agent-folder'] = { status: 200, body: { orgId: ORG, folderId: null, state: 'none' } }
    await act(async () => {
      fireEvent.change(select, { target: { value: '' } })
    })
    expect(calls.at(-1)?.body).toEqual({ orgId: ORG, folderId: null })
    await waitFor(() => expect(select.value).toBe(''))
  })

  test('a lost placement says it went back to the top; a paused one says items go to the top meanwhile', async () => {
    replies[`GET /api/me/agent-folder?orgId=${ORG}`] = {
      status: 200,
      body: { orgId: ORG, folderId: null, state: 'lost' },
    }
    await show()
    expect(screen.getByRole('status').textContent).toBe('置き場が直下に戻りました。前の置き場は、もう使えません。')
    cleanup()
    replies[`GET /api/me/agent-folder?orgId=${ORG}`] = {
      status: 200,
      body: { orgId: ORG, folderId: 'Paused', state: 'paused' },
    }
    await show()
    expect(document.querySelector('[data-slot="agent-place-paused"]')?.textContent).toContain('組織の直下に置きます')
  })

  test('hidden when projects are off (the route answers 404), and when there is no project to choose', async () => {
    replies[`GET /api/folders?orgId=${ORG}`] = {
      status: 200,
      body: { orgId: ORG, projectsMode: 'off', items: FOLDERS },
    }
    delete replies[`GET /api/me/agent-folder?orgId=${ORG}`]
    await show()
    expect(document.querySelector('[data-slot="agent-place"]')).toBeNull()
    cleanup()
    replies[`GET /api/folders?orgId=${ORG}`] = {
      status: 200,
      body: { orgId: ORG, projectsMode: 'on', items: [FOLDERS[4], FOLDERS[5]] },
    }
    replies[`GET /api/me/agent-folder?orgId=${ORG}`] = {
      status: 200,
      body: { orgId: ORG, folderId: null, state: 'none' },
    }
    await show()
    expect(document.querySelector('[data-slot="agent-place"]')).toBeNull()
  })
})
