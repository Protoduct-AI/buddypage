// TJ-12: 一覧の「新しいスライド」の本文。版 4 までは型の表紙1枚、型をやめた後（版 5）は見本「題」と土台の CSS。
import { afterEach, describe, expect, test } from 'bun:test'
import { SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import { SLIDE_TEMPLATES, STARTER_CSS } from '@app/slides'
import { slidesWeb } from '@/slides/web-rules'
import { listApi } from './api'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  slidesWeb.rules = SLIDES_RULES_TARGET
})

async function createdBody(): Promise<Record<string, unknown>> {
  const bodies: Record<string, unknown>[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toContain('/api/slides')
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response(JSON.stringify({ id: 'l1' }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  expect(await listApi.create('slides', null, 'o1')).toEqual({ id: 'l1', kind: 'slides' })
  expect(bodies).toHaveLength(1)
  return bodies[0]!
}

describe('a new deck from the list', () => {
  test('rules 4: one title layout slide (as before)', async () => {
    expect(await createdBody()).toEqual({ slides: [{ layout: 'title' }], orgId: 'o1' })
  })

  test('rules 5: the title template and the starter CSS, no layout', async () => {
    slidesWeb.rules = SLIDES_RULES.html_only
    expect(await createdBody()).toEqual({
      slides: [{ html: SLIDE_TEMPLATES.find((x) => x.name === 'title')!.html }],
      css: STARTER_CSS,
      orgId: 'o1',
    })
  })
})
