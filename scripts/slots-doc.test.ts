// TX-1b（守りの一覧 O1・N11、v08 の F3）: 差し込み口の一覧（`docs/SLOTS.md` の 8.2）と、コードの差し込み口
// （`packages/api/src/slots.ts` の `Slots`、`packages/web/src/slots.ts` の `WebSlots`）の項目が合う。
// 差し込み口は、本体が外（クラウド版など）から受け取る所。足した項目が一覧に無いと、何を受けて本体がどう呼ぶかが
// 書かれないまま広がる。差し込み口と項目の両向きに照らす（一覧だけにある項目も落ちる）。
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const API = readFileSync(join(ROOT, 'packages/api/src/slots.ts'), 'utf8')
const WEB = readFileSync(join(ROOT, 'packages/web/src/slots.ts'), 'utf8')
const DOC = readFileSync(join(ROOT, 'docs/SLOTS.md'), 'utf8')

/** `export interface 名前 { … }` の、上の段の項目の名前（2字下げの行。`readonly`・`?`・メソッドの形も）。 */
function membersOf(source: string, name: string): string[] {
  const m = new RegExp(`export interface ${name}(?:<[^>]*>)? \\{\\n([\\s\\S]*?)\\n\\}`).exec(source)
  if (!m) throw new Error(`interface ${name} not found`)
  return [...(m[1] ?? '').matchAll(/^ {2}(?:readonly )?([A-Za-z_]\w*)\??[:(<]/gm)].map((x) => x[1] as string).sort()
}

/** `Slots`・`WebSlots` の、差し込み口ごとの型の名前。 */
function slotTypes(source: string, name: string): string[] {
  const m = new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`).exec(source)
  return [...(m?.[1] ?? '').matchAll(/^ {2}\w+\?: (\w+)/gm)].map((x) => x[1] as string)
}

/** 一覧の 8.2 節（次の `###` まで）。 */
function section82(doc: string): string {
  const start = doc.indexOf('### 8.2 ')
  const end = doc.indexOf('\n### ', start + 1)
  if (start < 0) throw new Error('docs/SLOTS.md has no 8.2 section')
  return doc.slice(start, end < 0 ? undefined : end)
}

/** 8.2 節の、差し込み口ごとの表（`（`型`。` で始まる段落の後の、最初の表）の1列めにある項目の名前。 */
function documentedItems(doc: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const lines = section82(doc).split('\n')
  for (let i = 0; i < lines.length; i++) {
    const head = /（`(\w+Slot)`。/.exec(lines[i] ?? '')
    if (!head) continue
    let j = i + 1
    while (j < lines.length && !(lines[j] ?? '').startsWith('|')) j++
    const items: string[] = []
    for (let k = j + 2; k < lines.length && (lines[k] ?? '').startsWith('|'); k++) {
      const first = (lines[k] ?? '').split('|')[1] ?? ''
      for (const w of first.matchAll(/`([A-Za-z_]\w*)(?:\([^`]*\))?`/g)) items.push(w[1] as string)
    }
    out.set(head[1] as string, [...new Set(items)].sort())
  }
  return out
}

const CODE: [string, string][] = [
  ...slotTypes(API, 'Slots').map((t) => [t, API] as [string, string]),
  ...slotTypes(WEB, 'WebSlots').map((t) => [t, WEB] as [string, string]),
]

/** その差し込み口の項目（画面のログインは、読んだ部品 `WebLoginSession` の項目も一覧に書く）。 */
function codeItems(type: string, source: string): string[] {
  const own = membersOf(source, type)
  return type === 'WebLoginSlot' ? [...own, ...membersOf(source, 'WebLoginSession')].sort() : own
}

describe('docs/SLOTS.md lists exactly the slots and items in the code (N11)', () => {
  test('N11: every slot in Slots and WebSlots has a table in 8.2, and every table is a slot in the code', () => {
    expect(CODE.length).toBeGreaterThan(0)
    // どの差し込み口も「名前?: 型の名前」の形（`?` の無い形・その場で書いた型は、ここで落ちる。一覧と照らせないため）。
    expect(slotTypes(API, 'Slots').length).toBe(membersOf(API, 'Slots').length)
    expect(slotTypes(WEB, 'WebSlots').length).toBe(membersOf(WEB, 'WebSlots').length)
    expect([...documentedItems(DOC).keys()].sort()).toEqual(CODE.map(([t]) => t).sort())
  })

  test('N11: the items of each slot table are the members of that slot (both ways)', () => {
    const doc = documentedItems(DOC)
    for (const [type, source] of CODE) {
      expect({ type, items: doc.get(type) ?? [] }).toEqual({ type, items: codeItems(type, source) })
    }
  })

  test('the check is not idle: a new member, a new slot and a stale row are caught', () => {
    const extraMember = API.replace(
      'export interface TeamOrgSlot {\n',
      'export interface TeamOrgSlot {\n  audit(x: number): void\n',
    )
    expect(membersOf(extraMember, 'TeamOrgSlot')).not.toEqual(documentedItems(DOC).get('TeamOrgSlot'))
    // 作り物の新しい差し込み口（課金 `billing` は TK-3 で本物になったので、使っていない名前にする）。
    const extraSlot = API.replace('export interface Slots {\n', 'export interface Slots {\n  archive?: ArchiveSlot\n')
    expect(slotTypes(extraSlot, 'Slots')).toContain('ArchiveSlot')
    expect(documentedItems(DOC).has('ArchiveSlot')).toBe(false)
    for (const odd of ['  audit?: { send(x: string): void }\n', '  archive: ArchiveSlot\n']) {
      const shaped = API.replace('export interface Slots {\n', `export interface Slots {\n${odd}`)
      expect(slotTypes(shaped, 'Slots').length).not.toBe(membersOf(shaped, 'Slots').length)
    }
    const staleRow = DOC.replace('| `mayCreate(', '| `forget()` | 古い項目 | — |\n| `mayCreate(')
    expect(documentedItems(staleRow).get('TeamOrgSlot')).toContain('forget')
  })
})
