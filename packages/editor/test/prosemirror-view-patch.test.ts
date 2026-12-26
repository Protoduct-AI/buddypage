// TF-E9: prosemirror-view へのパッチ（patches/prosemirror-view-1.43.1.patch）が、入った版に当たっているか。
// 版を上げてパッチを作り直し忘れると、焦点の直後に文書の頭で ← を押した時に前の選びが書き戻され、打った文字が
// 選んだ文字を置き換える。ブラウザーのテスト（doc-editor.spec.ts）より先に、ここで気づく。
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const dist = dirname(require.resolve('prosemirror-view'))
const KEY_AFTER_FOCUS = 'view.input.lastKeyCodeTime < view.input.lastFocus'

describe('prosemirror-view patch (TF-E9)', () => {
  for (const file of ['index.js', 'index.cjs']) {
    test(`${file} skips the "browser reset the selection after focus" restore when a key came after the focus`, () => {
      const src = readFileSync(join(dist, file), 'utf8')
      expect(src).toContain(' patch (TF-E9): not when a key was pressed after the focus')
      expect(src.split(KEY_AFTER_FOCUS).length - 1).toBe(1)
    })
  }
})
