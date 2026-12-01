import { describe, expect, test } from 'bun:test'
import { ARTIFACT_KINDS, CREATABLE_KINDS, isArtifactKind, isCreatableKind } from '@app/shared'
import * as Y from 'yjs'
import { rulesFor } from './validate'

// TC-1（SPEC v07 3章）: 種類 sheet・slides を足した。保存はできるが、**部屋は書き込みを全部断る**（中身の検査は TS-2・TL-2）。
// TL-2 で slides、TS-2 で sheet の検査を足した（src/slides/、src/sheet/）。どちらも、ここの更新を、自分の決まりで断る。
// 人の更新も、部屋が作る更新（エージェントの書き込み・復元・複製の始まり）も、同じ確かめ（`rulesFor`）を通る。

const NEW_KINDS = ['sheet', 'slides'] as const

/** 何かを書いた更新（文字の欄と、マップの両方）。 */
function someUpdates(): Uint8Array[] {
  const doc = new Y.Doc()
  const out: Uint8Array[] = []
  doc.on('update', (bytes: Uint8Array) => out.push(bytes))
  doc.getText('body').insert(0, 'text')
  doc.getMap('cells').set('A1', 'value')
  doc.getArray('slides').push(['slide'])
  doc.destroy()
  return out
}

describe('TC-1: the kinds in @app/shared', () => {
  test('sheet and slides are kinds; only doc and board can be created', () => {
    expect([...ARTIFACT_KINDS]).toEqual(['doc', 'board', 'sheet', 'slides', 'page'])
    expect([...CREATABLE_KINDS]).toEqual(['doc', 'board'])
    for (const k of NEW_KINDS) {
      expect(isArtifactKind(k)).toBe(true)
      expect(isCreatableKind(k)).toBe(false)
    }
    // page は段P（TP-2）で足した。作れる種類には、まだ入れない（道具 TP-3・画面 TP-4 の後）。
    expect(isArtifactKind('page')).toBe(true)
    expect(isCreatableKind('page')).toBe(false)
  })

  test('TL-2: slides have rules now; these updates break them (the stage 1 text, another root, a bad map entry)', () => {
    const rules = ['doc.legacy-root', 'doc.unknown-root', 'slides.bad-entry']
    someUpdates().forEach((update, i) => {
      for (const source of ['person', 'room'] as const) {
        const doc = new Y.Doc()
        expect(rulesFor('slides').check({ update, decoded: Y.decodeUpdate(update), doc, source })).toEqual({
          verdict: 'reject',
          rule: rules[i]!,
        })
        doc.destroy()
      }
    })
  })

  test('TS-2: sheets have rules now; these updates break them (text content, roots a sheet does not have)', () => {
    const rules = ['sheet.content-type', 'sheet.unknown-root', 'sheet.unknown-root']
    someUpdates().forEach((update, i) => {
      for (const source of ['person', 'room'] as const) {
        const doc = new Y.Doc()
        expect(rulesFor('sheet').check({ update, decoded: Y.decodeUpdate(update), doc, source })).toEqual({
          verdict: 'reject',
          rule: rules[i]!,
        })
        doc.destroy()
      }
    })
  })
})
