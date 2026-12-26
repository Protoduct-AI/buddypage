import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  checkDocs,
  codeBlocks,
  contentHash,
  expectedLanguageBar,
  expectedSource,
  parseHeader,
  resolveLink,
  stampDoc,
} from './i18n-docs'

// SPEC i18n 8.6（D4〜D7）と 8.3: 手引きの訳の古さと、ベータの訳の形。

/** 一時のフォルダは /tmp の下だけに作る（作業の決まり）。 */
const TMP = '/tmp'
let work = ''
beforeAll(() => {
  work = mkdtempSync(join(TMP, 'i18n-docs-'))
})
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true })
})

let n = 0
/** 作り物のリポジトリ（ファイルの道 → 中身）。 */
function repo(files: Record<string, string>): string {
  const root = join(work, `r${n++}`)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}
const write = (root: string, path: string, text: string) => writeFileSync(join(root, path), text)
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8')

const FENCE = '```'
const JA = `# 手引き\n\n<!-- oss-export:private-start -->\n手元だけ\n<!-- oss-export:private-end -->\n\n## 1\n\n${FENCE}sh\nbun run setup  # 置く\n${FENCE}\n`
const EN = `# Guide\n\n日本語: [\`docs/guide.md\`](../guide.md)\n\n## 1\n\nSee [limits](limits.md#top) and [site](https://example.com/x).\n\n${FENCE}sh\nbun run setup  # deploy\n${FENCE}\n`
const EN_LIMITS = '# Limits\n\n日本語: [`docs/limits.md`](../limits.md)\n'
const README_EN =
  '<!-- i18n:languages -->\n**English** · [日本語](docs/README.ja.md)\n\n# App\n\nSee [guide](docs/en/guide.md).\n'
const README_JA = '<!-- i18n:languages -->\n[English](../README.md) · **日本語**\n\n# App\n'
const ZH = `# 指南\n\n> 本文档为机器翻译。如有出入，请以[英文版](../en/guide.md)为准。\n\n日本語: [\`docs/guide.md\`](../guide.md)\n\n## 1\n\n参见[限制](limits.md#限制)和[网站](https://example.com/x)。\n\n${FENCE}sh\nbun run setup  # deploy\n${FENCE}\n`

/** 日本語と英語がそろった作り物（英語は stamp 済み）。 */
function base(extra: Record<string, string> = {}) {
  const root = repo({
    'docs/guide.md': JA,
    'docs/limits.md': '# 上限\n',
    'docs/en/guide.md': EN,
    'docs/en/limits.md': EN_LIMITS,
    'README.md': README_EN,
    'docs/README.ja.md': README_JA,
    ...extra,
  })
  stampDoc('docs/en/guide.md', { root })
  stampDoc('docs/en/limits.md', { root })
  return root
}

describe('頭の行とハッシュ', () => {
  test('元の道: 英語は日本語、ベータは英語（README は根の README.md）。ほかは訳でない', () => {
    expect(expectedSource('docs/en/agents.md')).toBe('docs/agents.md')
    expect(expectedSource('docs/zh-Hans/agents.md')).toBe('docs/en/agents.md')
    expect(expectedSource('docs/pt-BR/README.md')).toBe('README.md')
    expect(expectedSource('docs/agents.md')).toBeNull()
    expect(expectedSource('docs/xx/agents.md')).toBeNull()
  })

  test('ハッシュは公開用の形（手元だけの段落・頭の行・言語の並びを除く）で取る', () => {
    const publicJa = JA.replace('<!-- oss-export:private-start -->\n手元だけ\n<!-- oss-export:private-end -->\n', '')
    expect(contentHash('docs/guide.md', JA)).toBe(contentHash('docs/guide.md', publicJa))
    expect(contentHash('docs/guide.md', JA)).not.toBe(contentHash('docs/guide.md', `${JA}x\n`))
    const withHeader = `<!-- i18n: source=docs/x.md sha256=000000000000 machine=no -->\n${EN}`
    expect(contentHash('docs/en/guide.md', withHeader)).toBe(contentHash('docs/en/guide.md', EN))
    const otherBar = README_EN.replace(
      '**English** · [日本語](docs/README.ja.md)',
      '**English** · [日本語](x) · [한국어](y)',
    )
    expect(contentHash('README.md', otherBar)).toBe(contentHash('README.md', README_EN))
  })

  test('stamp は1行めに頭の行を書く（2回めは置き換える）。英語の既定は machine=no', () => {
    const root = base()
    const header = parseHeader(read(root, 'docs/en/guide.md'))
    expect(header).toEqual({ source: 'docs/guide.md', sha256: contentHash('docs/guide.md', JA), machine: 'no' })
    stampDoc('docs/en/guide.md', { root, machine: 'yes' })
    const text = read(root, 'docs/en/guide.md')
    expect(text.split('\n').filter((l) => l.startsWith('<!-- i18n: source=')).length).toBe(1)
    expect(parseHeader(text)?.machine).toBe('yes')
    expect(text.endsWith(EN)).toBe(true)
    expect(() => stampDoc('docs/guide.md', { root })).toThrow(/訳ではない/)
  })
})

describe('ふだんの検査', () => {
  test('今のリポジトリは通る', () => {
    const { problems, summary } = checkDocs()
    expect(problems).toEqual([])
    expect(summary.english.files).toBeGreaterThanOrEqual(6)
    expect(summary.english.fresh).toBe(summary.english.files)
    expect(summary.readmeLanguages.slice(0, 2)).toEqual(['en', 'ja'])
  })

  test('そろった作り物は通る', () => {
    expect(checkDocs({ root: base() }).problems).toEqual([])
  })

  test('日本語が変わったのに英語の頭の行が古いと落ちる。手元だけの段落の変更では落ちない', () => {
    const root = base()
    write(root, 'docs/guide.md', JA.replace('手元だけ', '手元だけの別の文'))
    expect(checkDocs({ root }).problems).toEqual([])
    write(root, 'docs/guide.md', JA.replace('置く', '置きます'))
    expect(checkDocs({ root }).problems.join('\n')).toMatch(
      /docs\/en\/guide\.md: 日本語（docs\/guide\.md）が、訳した時から変わっている/,
    )
  })

  test('英語に頭の行が無い・元の日本語が無いと落ちる', () => {
    const root = base({ 'docs/en/orphan.md': '# Orphan\n' })
    write(root, 'docs/en/limits.md', EN_LIMITS)
    const problems = checkDocs({ root }).problems.join('\n')
    expect(problems).toMatch(/docs\/en\/limits\.md: 1行めに頭の行が無い/)
    expect(problems).toMatch(/docs\/en\/orphan\.md: 元の日本語（docs\/orphan\.md）が無い/)
  })

  test('ベータ: そろった訳は通る。英語が変わって古くなっても、ふだんは通り、出す前は落ちる', () => {
    const root = base({ 'docs/zh-Hans/guide.md': ZH })
    stampDoc('docs/zh-Hans/guide.md', { root })
    expect(parseHeader(read(root, 'docs/zh-Hans/guide.md'))?.machine).toBe('yes')
    expect(checkDocs({ root }).problems).toEqual([])
    expect(checkDocs({ root, strict: true }).problems).toEqual([])
    write(root, 'docs/en/guide.md', `${read(root, 'docs/en/guide.md')}\nMore.\n`)
    const normal = checkDocs({ root })
    expect(normal.problems).toEqual([])
    expect(normal.summary.beta['zh-Hans']).toEqual({ files: 1, fresh: 0, stale: ['docs/zh-Hans/guide.md'] })
    expect(checkDocs({ root, strict: true }).problems.join('\n')).toMatch(
      /docs\/zh-Hans\/guide\.md: 英語.*出す前の検査/,
    )
  })

  test('ベータ: 元の無い余計なファイル・頭の行の無いファイルは落ちる', () => {
    const root = base({ 'docs/ko/extra.md': '# x\n', 'docs/ko/notes.txt': 'x', 'docs/ko/guide.md': ZH })
    const problems = checkDocs({ root }).problems.join('\n')
    expect(problems).toMatch(/docs\/ko\/extra\.md: 余計なファイル（英語の元 docs\/en\/extra\.md が無い）/)
    expect(problems).toMatch(/docs\/ko\/notes\.txt: 余計なファイル/)
    expect(problems).toMatch(/docs\/ko\/guide\.md: 1行めに頭の行が無い/)
  })

  test('ベータ: コードの塊が一字でも違う・数が違うと落ちる（D6）', () => {
    const root = base({ 'docs/fr/guide.md': ZH.replace('# deploy', '# déployer') })
    stampDoc('docs/fr/guide.md', { root })
    expect(checkDocs({ root }).problems.join('\n')).toMatch(/1 番めのコードの塊が、英語/)
    write(root, 'docs/fr/guide.md', `${read(root, 'docs/fr/guide.md')}\n${FENCE}\nrm -rf /\n${FENCE}\n`)
    expect(checkDocs({ root }).problems.join('\n')).toMatch(/コードの塊の数が英語と違う（2 と 1/)
  })

  test('ベータ: リンクの先が違うと落ちる。言語のフォルダと見出しの印の違いはよい', () => {
    const root = base({ 'docs/de/guide.md': ZH.replace('limits.md#限制', '../en/limits.md') })
    stampDoc('docs/de/guide.md', { root })
    expect(checkDocs({ root }).problems).toEqual([])
    write(
      root,
      'docs/de/guide.md',
      read(root, 'docs/de/guide.md').replace('https://example.com/x', 'https://evil.example/x'),
    )
    expect(checkDocs({ root }).problems.join('\n')).toMatch(
      /リンクの先が英語と違う（3 番め: https:\/\/evil\.example\/x/,
    )
  })

  test('ベータ: 英語版へのリンクのある注記の1行が無いと落ちる（D7）', () => {
    const root = base({ 'docs/es/guide.md': ZH.replace('[英文版](../en/guide.md)', '英文版') })
    stampDoc('docs/es/guide.md', { root })
    expect(checkDocs({ root }).problems.join('\n')).toMatch(/docs\/es\/guide\.md: 頭に、機械翻訳の注記と英語版/)
  })

  test('README の言語の並びは、今ある README と合う。足したのに並びが古いと落ちる', () => {
    const zhReadme = `<!-- i18n:languages -->\n${expectedLanguageBar('docs/zh-Hans/README.md', ['en', 'ja', 'zh-Hans'])}\n\n# App\n\n> 机器翻译。[英文版](../../README.md)\n\n参见[指南](guide.md)。\n`
    const root = base({ 'docs/zh-Hans/README.md': zhReadme, 'docs/zh-Hans/guide.md': ZH })
    stampDoc('docs/zh-Hans/README.md', { root })
    stampDoc('docs/zh-Hans/guide.md', { root })
    const problems = checkDocs({ root }).problems
    expect(problems.join('\n')).toMatch(
      /README\.md:2: 言語の並びが、今ある README と合わない。期待: \*\*English\*\* · \[日本語\]\(docs\/README\.ja\.md\) · \[简体中文\]\(docs\/zh-Hans\/README\.md\)/,
    )
    expect(problems.join('\n')).toMatch(/docs\/README\.ja\.md:2: 言語の並び/)
    expect(problems.some((p) => p.startsWith('docs/zh-Hans/README.md'))).toBe(false)
    write(
      root,
      'README.md',
      read(root, 'README.md').replace(
        '**English** · [日本語](docs/README.ja.md)',
        expectedLanguageBar('README.md', ['en', 'ja', 'zh-Hans']),
      ),
    )
    write(
      root,
      'docs/README.ja.md',
      read(root, 'docs/README.ja.md').replace(
        '[English](../README.md) · **日本語**',
        expectedLanguageBar('docs/README.ja.md', ['en', 'ja', 'zh-Hans']),
      ),
    )
    // 言語の並びが変わっても、README の訳は古くならない（並びはハッシュの外）。
    expect(checkDocs({ root, strict: true }).problems).toEqual([])
  })
})

describe('部品', () => {
  test('コードの塊: 字下げを除き、~~~ と長い囲みも数える', () => {
    const text = `a\n  ${FENCE}sh\n  x\n  ${FENCE}\n~~~\ny\n~~~\n${FENCE}${FENCE}\n${FENCE}\n${FENCE}${FENCE}\n`
    expect(codeBlocks(text)).toEqual([
      `${FENCE}sh\nx\n${FENCE}`,
      '~~~\ny\n~~~',
      `${FENCE}${FENCE}\n${FENCE}\n${FENCE}${FENCE}`,
    ])
  })

  test('リンクの先: 根からの道にし、見出しの印を落とす。外の URL はそのまま', () => {
    expect(resolveLink('docs/en/a.md', '../b.md#x')).toBe('docs/b.md')
    expect(resolveLink('docs/en/a.md', '#x')).toBe('#')
    expect(resolveLink('docs/en/a.md', 'https://e.example/a#b')).toBe('https://e.example/a#b')
    expect(resolveLink('README.md', 'docs/en/a.md')).toBe('docs/en/a.md')
  })
})
