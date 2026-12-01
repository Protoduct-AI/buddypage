// Excalidraw の版の見張り（SPEC v06 2.4、3a 章 R8。版を上げるときに落ちて知らせる）。
// - 0.18.1 に固定（0.18.0 は配れないライセンスの部品 elkjs が束に入る）。
// - 書体の番号 2 が「Helvetica」を指す（@app/board の FONT_FAMILY_BODY。要素と版の写しに番号が残る）。
// - guards.ts が名前で止める Excalidraw の書体の一覧が、この版の一覧と同じ。
// - Mermaid の部品は、ルートの package.json の overrides で空の部品（stubs/@excalidraw/mermaid-to-excalidraw）に替えている。
// 版を上げたら、ブラウザーのテスト（board-draw の「書体が出るか」、外の出どころへの通信が無いこと）も回す。
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { FONT_FAMILY_BODY } from '@app/board'
import { EXCALIDRAW_FONT_NAMES } from './guards'

const pkgJson = Bun.resolveSync('@excalidraw/excalidraw/package.json', import.meta.dir)
const dist = join(dirname(pkgJson), 'dist', 'prod')
const web = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
}

test('Excalidraw is pinned to exactly 0.18.1', () => {
  expect(web.dependencies['@excalidraw/excalidraw']).toBe('0.18.1')
  expect((JSON.parse(readFileSync(pkgJson, 'utf8')) as { version: string }).version).toBe('0.18.1')
})

test('font number 2 is Helvetica in this Excalidraw, and its own fonts are the ones guards.ts keeps out', () => {
  const chunks = ['index.js', ...readdirSync(dist).filter((f) => /^chunk-.*\.js$/.test(f))]
  const code = chunks.map((f) => readFileSync(join(dist, f), 'utf8')).join('\n')
  const map =
    /\{Virgil:1,Helvetica:2,Cascadia:3,Excalifont:5,Nunito:6,"Lilita One":7,"Comic Shanns":8,"Liberation Sans":9\}/
  expect(code).toMatch(map)
  expect(FONT_FAMILY_BODY).toBe(2)
  for (const name of [
    'Virgil',
    'Cascadia',
    'Excalifont',
    'Nunito',
    'Lilita One',
    'Comic Shanns',
    'Liberation Sans',
    'Xiaolai',
  ])
    expect(EXCALIDRAW_FONT_NAMES.has(name)).toBe(true)
  // 予備の外の配布元（guards.ts が外す）。版を上げて形が変わったら、ここで気づく。
  expect(code).toContain('ASSETS_FALLBACK_URL')
})

test('the Mermaid parts are the empty stub (root package.json overrides; the web package does not depend on Mermaid)', async () => {
  const root = join(import.meta.dir, '..', '..', '..', '..')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { overrides: Record<string, string> }
  expect(pkg.overrides['@excalidraw/mermaid-to-excalidraw']).toBe('file:./stubs/@excalidraw/mermaid-to-excalidraw')
  const stub = Bun.resolveSync('@excalidraw/mermaid-to-excalidraw', dirname(pkgJson))
  expect(readFileSync(stub, 'utf8')).toBe(
    readFileSync(join(root, 'stubs', '@excalidraw', 'mermaid-to-excalidraw', 'index.js'), 'utf8'),
  )
  const mod = (await import(stub)) as { parseMermaidToExcalidraw: () => Promise<unknown> }
  await expect(mod.parseMermaidToExcalidraw()).rejects.toThrow(/not available/)
  // TP-1 から、Mermaid は中身の Worker（packages/content。中身のオリジンの枠の中だけ）が入れる。Bun の共有の置き場
  // （node_modules/.bun/node_modules）から、どこでも読めてしまうので、「入っていない」ではなく「画面は頼らない」を見る。
  // 画面の束に入ったら `bun run licenses` が止める（mermaid は、中身の束のほかでは名指しで入れない）。
  for (const deps of [web.dependencies, (web as { devDependencies?: Record<string, string> }).devDependencies ?? {}])
    expect(Object.keys(deps).filter((name) => name === 'mermaid' || name.startsWith('@mermaid-js/'))).toEqual([])
})
