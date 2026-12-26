import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BUNDLE_ALLOWED as BUNDLE,
  BUNDLE_ALLOWED,
  bundleProblems,
  chosenLicense,
  DEV_ALLOWED,
  devAllowed,
  entryLines,
  FONT_ALLOWED,
  fontProblems,
  handCheckedProblems,
  isAllowed,
  isBanned,
  isBannedIn,
  knownLicense,
  licenseCell,
  licenseFacts,
  licenseOf,
  missingFromNotice,
  NOTICE_HEADINGS,
  noticeBlock,
  noticeList,
  OFL_MARKS,
  packageOf,
  parseLicense,
  replaceNoticeLists,
} from './bundle-licenses'
import { HAND_CHECKED } from './lib/notice-notes'

const isDenied = (license: string, allowed: readonly string[]) => !isAllowed(license, allowed)

describe('bundle-licenses — reading a licence', () => {
  test('reads the string form, the old object form and the old array form', () => {
    expect(licenseOf({ license: 'MIT' })).toBe('MIT')
    expect(licenseOf({ license: { type: 'ISC' } })).toBe('ISC')
    expect(licenseOf({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toBe('MIT OR Apache-2.0')
    expect(licenseOf({})).toBe('')
  })

  test('a missing licence is denied', () => {
    expect(isDenied('', BUNDLE)).toBe(true)
  })

  test('permissive licences pass; copyleft ones do not', () => {
    for (const ok of ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'CC0-1.0', 'Zlib'])
      expect(isDenied(ok, BUNDLE)).toBe(false)
    for (const bad of ['GPL-3.0', 'AGPL-3.0-only', 'LGPL-3.0-or-later', 'MPL-2.0', 'EPL-2.0', 'UNLICENSED'])
      expect(isDenied(bad, BUNDLE)).toBe(true)
  })

  test('a choice (OR) passes when one side is allowed; a conjunction (AND) needs every part allowed', () => {
    expect(isDenied('(MPL-2.0 OR Apache-2.0)', BUNDLE)).toBe(false)
    expect(isDenied('MIT OR GPL-3.0', BUNDLE)).toBe(false)
    expect(isDenied('MIT AND MPL-2.0', BUNDLE)).toBe(true)
    expect(isDenied('GPL-2.0 OR LGPL-3.0', BUNDLE)).toBe(true)
  })

  test('a choice is recorded as the allowed option we use (JSZip "(MIT OR GPL-3.0-or-later)" → MIT)', () => {
    expect(isDenied('(MIT OR GPL-3.0-or-later)', BUNDLE)).toBe(false)
    expect(chosenLicense('(MIT OR GPL-3.0-or-later)', BUNDLE)).toBe('MIT')
    expect(chosenLicense('GPL-3.0-or-later OR MIT', BUNDLE)).toBe('MIT')
    expect(chosenLicense('(MPL-2.0 OR Apache-2.0)', BUNDLE)).toBe('Apache-2.0')
    expect(chosenLicense('Zlib OR Apache-2.0 OR MIT', BUNDLE)).toBe('Zlib')
    expect(chosenLicense('(GPL-2.0 OR MIT AND MPL-2.0) OR BSD-3-Clause', BUNDLE)).toBe('BSD-3-Clause')
    // 選べないもの・選べる側が無いものは、元のまま。
    expect(chosenLicense('MIT', BUNDLE)).toBe('MIT')
    expect(chosenLicense('(MIT AND Zlib)', BUNDLE)).toBe('(MIT AND Zlib)')
    expect(chosenLicense('(GPL-2.0 OR (MIT AND Zlib))', BUNDLE)).toBe('MIT AND Zlib')
    expect(chosenLicense('GPL-2.0 OR LGPL-3.0', BUNDLE)).toBe('GPL-2.0 OR LGPL-3.0')
    expect(licenseCell('(MIT OR GPL-3.0-or-later)', BUNDLE)).toBe('MIT（(MIT OR GPL-3.0-or-later) から選んだ）')
    expect(licenseCell('MIT', BUNDLE)).toBe('MIT')
    expect(licenseCell('', BUNDLE)).toBe('（表記なし）')
  })
})

describe('bundle-licenses — packages we never ship', () => {
  test('named packages, their "-" variants, and the whole paid Tiptap scope (@tiptap-pro/…) are banned', () => {
    for (const name of [
      'sharp',
      'sharp-linux',
      '@img/sharp-libvips',
      '@tiptap-pro/extension-ai',
      '@tiptap-pro/anything',
      'satori',
    ])
      expect([name, isBanned(name)]).toEqual([name, true])
    for (const name of ['@tiptap/core', '@tiptap/extension-link', '@tiptap-professional/x', 'sharpen', '@img/other'])
      expect([name, isBanned(name)]).toEqual([name, false])
  })
})

describe('bundle-licenses — packages only the content bundle may carry (TP-1)', () => {
  test('mermaid is allowed in the content bundle only; elkjs is banned everywhere', () => {
    expect(isBannedIn('content', 'mermaid')).toBe(false)
    expect(isBannedIn('web', 'mermaid')).toBe(true)
    expect(isBannedIn('worker', 'mermaid')).toBe(true)
    for (const where of ['worker', 'web', 'content'] as const) expect(isBannedIn(where, 'elkjs')).toBe(true)
    expect(isBannedIn('content', 'sharp')).toBe(true)
  })
  test('pdfjs-dist is allowed in the content bundle only (TD-3)', () => {
    expect(isBannedIn('content', 'pdfjs-dist')).toBe(false)
    expect(isBannedIn('web', 'pdfjs-dist')).toBe(true)
    expect(isBannedIn('worker', 'pdfjs-dist')).toBe(true)
    expect(isBannedIn('calc', 'pdfjs-dist')).toBe(true)
  })
})

describe('bundle-licenses — licences read from the licence file (KNOWN_LICENSES)', () => {
  const facts = () => ({ licenseFile: 'license' })
  test('khroma 2.1.0 without a licence field is MIT only when its licence file says so', () => {
    const pkg = { name: 'khroma', version: '2.1.0', license: '' }
    expect(
      knownLicense(pkg, '/k', facts, () => 'The MIT License\nPermission is hereby granted, free of charge, …'),
    ).toBe('MIT')
    expect(knownLicense(pkg, '/k', facts, () => 'All rights reserved.')).toBe('')
    expect(
      knownLicense(
        pkg,
        '/k',
        () => ({ licenseFile: null }),
        () => null,
      ),
    ).toBe('')
  })
  test('another version, or a package that states its licence, is left as it is', () => {
    expect(
      knownLicense(
        { name: 'khroma', version: '2.2.0', license: '' },
        '/k',
        facts,
        () => 'Permission is hereby granted, free of charge',
      ),
    ).toBe('')
    expect(knownLicense({ name: 'khroma', version: '2.1.0', license: 'ISC' }, '/k', facts, () => '')).toBe('ISC')
  })
})

describe('bundle-licenses — finding the package of a file', () => {
  const files: Record<string, string> = {
    '/r/node_modules/a/package.json': JSON.stringify({ name: 'a', version: '1.0.0', license: 'MIT' }),
    '/r/node_modules/@s/b/package.json': JSON.stringify({ name: '@s/b', version: '2.0.0', license: 'ISC' }),
    // a nested package.json without a name (e.g. {"type":"module"}) must not be mistaken for the package
    '/r/node_modules/@s/b/dist/esm/package.json': JSON.stringify({ type: 'module' }),
  }
  const read = (path: string) => files[path] ?? null

  test('walks up to the nearest named package.json', () => {
    expect(packageOf('/r/node_modules/a/lib/x.js', read)).toMatchObject({ name: 'a', version: '1.0.0', license: 'MIT' })
    expect(packageOf('/r/node_modules/@s/b/dist/esm/y.js', read)).toMatchObject({ name: '@s/b', license: 'ISC' })
  })

  test('workspace files have no package; an unknown file under node_modules has none either', () => {
    expect(packageOf('/r/packages/api/src/index.ts', read)).toBeNull()
    expect(packageOf('/r/node_modules/ghost/x.js', read)).toBeNull()
  })
})

describe('bundle-licenses — copyright lines for NOTICE', () => {
  const files: Record<string, string> = {
    '/p/mit/LICENSE':
      'MIT License Copyright (c) 2025 Example, Inc.\n\nThe above copyright notice and this permission notice shall be included',
    '/p/apache/LICENSE.txt': [
      'copyright license to reproduce, prepare Derivative Works of,',
      '(c) You must retain, in the Source form of any Derivative Works',
      'copyright, patent, trademark, and',
      'Copyright 2022 Someone',
    ].join('\n'),
    '/p/apache/NOTICE': 'Example\nThis product includes software developed at Example.',
  }
  const dirs: Record<string, string[]> = {
    '/p/mit': ['LICENSE', 'package.json'],
    '/p/apache': ['LICENSE.txt', 'NOTICE'],
  }
  const list = (dir: string) => dirs[dir] ?? []
  const read = (path: string) => files[path] ?? null

  test('picks the real copyright line, also when it starts mid-line, and skips the licence boilerplate', () => {
    expect(licenseFacts('/p/mit', list, read)).toEqual({
      licenseFile: 'LICENSE',
      copyright: ['Copyright (c) 2025 Example, Inc.'],
      notice: null,
    })
    const apache = licenseFacts('/p/apache', list, read)
    expect(apache.copyright).toEqual(['Copyright 2022 Someone'])
    expect(apache.notice).toBe('Example\nThis product includes software developed at Example.')
  })

  test('no licence file: nothing found (the report then falls back to the author field)', () => {
    expect(licenseFacts('/p/none', list, read)).toEqual({ licenseFile: null, copyright: [], notice: null })
  })
})

// 直しの一覧の 74: Apache-2.0 の 4(d)。NOTICE の中身は切らずに、行を保って全部写す。
describe('bundle-licenses — NOTICE file text', () => {
  test('copies the whole NOTICE, keeping its lines (no 300-character cut)', () => {
    const long = `Example Project\r\nCopyright 2020 Example\n\n${'This product includes software. '.repeat(30)}\nLast line\n\n`
    const block = noticeBlock(long)
    expect(block[0]).toBe('      NOTICE file (full text):')
    expect(block.slice(1)).toEqual([
      '        Example Project',
      '        Copyright 2020 Example',
      '',
      `        ${'This product includes software. '.repeat(30).trimEnd()}`,
      '        Last line',
    ])
    expect(block.join('\n').length).toBeGreaterThan(900)
  })
})

// ---- TO-2（SPEC v08 8.2）: 許す一覧、NOTICE の一覧、書体 ----

describe('bundle-licenses — the allowed lists (TO-2)', () => {
  test('the bundle list is exactly the agreed one; adding a licence means changing this test too', () => {
    expect([...BUNDLE_ALLOWED].sort()).toEqual(
      [
        '0BSD',
        'Apache-2.0',
        'BSD-2-Clause',
        'BSD-3-Clause',
        'CC0-1.0',
        'ISC',
        'MIT',
        'Unicode-3.0',
        'Unicode-DFS-2016',
        'Zlib',
      ].sort(),
    )
    expect(FONT_ALLOWED).toEqual(['OFL-1.1'])
  })

  test('no copyleft, commercial-only or unlicensed name is in any allowed list', () => {
    for (const name of [...BUNDLE_ALLOWED, ...FONT_ALLOWED, ...DEV_ALLOWED])
      expect([
        name,
        /GPL|MPL|EPL|CDDL|SSPL|BUSL|UNLICENSED|PROPRIETARY|Commons-Clause|CC-BY-SA|CC-BY-NC/i.test(name),
      ]).toEqual([name, false])
  })

  test('a licence that is not in the list fails a bundle, even a permissive-sounding one', () => {
    const ok = { name: 'a', version: '1.0.0', license: 'MIT' }
    expect(bundleProblems('web', [ok])).toEqual([])
    for (const license of [
      'WTFPL',
      'Unlicense',
      'BlueOak-1.0.0',
      'CC-BY-4.0',
      'OFL-1.1',
      'SEE LICENSE IN LICENSE.md',
      '',
    ])
      expect(bundleProblems('web', [ok, { name: 'b', version: '2.0.0', license }])).toEqual([
        `束（web）に、許す一覧に無いライセンス: b@2.0.0 — ${license || '表記なし'}`,
      ])
    for (const license of [
      'GPL-3.0-only',
      'AGPL-3.0',
      'LGPL-2.1-or-later',
      'MPL-2.0',
      'EPL-2.0',
      'SSPL-1.0',
      'UNLICENSED',
    ])
      expect(bundleProblems('worker', [{ name: 'c', version: '1.0.0', license }])).toHaveLength(1)
  })

  test('names are compared without case; "WITH" exceptions must be listed as a whole', () => {
    expect(isAllowed('mit', BUNDLE)).toBe(true)
    expect(isAllowed('Apache-2.0 WITH LLVM-exception', BUNDLE)).toBe(false)
    expect(isAllowed('Apache-2.0 WITH LLVM-exception', ['Apache-2.0 WITH LLVM-exception'])).toBe(true)
  })

  test('AND binds tighter than OR; brackets are read, unbalanced text is one (unlisted) name', () => {
    expect(parseLicense('A OR B AND C')).toEqual({ any: [{ leaf: 'A' }, { all: [{ leaf: 'B' }, { leaf: 'C' }] }] })
    expect(isAllowed('(MPL-2.0 OR MIT) AND Zlib', BUNDLE)).toBe(true)
    expect(isAllowed('(MPL-2.0 OR GPL-2.0) AND MIT', BUNDLE)).toBe(false)
    expect(isAllowed('MIT OR MPL-2.0 AND GPL-2.0', BUNDLE)).toBe(true)
    expect(isAllowed('MIT)', BUNDLE)).toBe(false)
    // 壊れた式は、MIT が読めても通さない（レビュー1の軽2）。
    for (const broken of ['MIT OR', 'OR MIT', '(MIT OR GPL-3.0', 'MIT AND', '()', 'MIT OR () '])
      expect([broken, isAllowed(broken, BUNDLE)]).toEqual([broken, false])
  })

  test('development tools: a wider list, and the named MPL-2.0 exception for lightningcss only', () => {
    expect(devAllowed({ name: 'caniuse-lite', version: '1', license: 'CC-BY-4.0' })).toBe(true)
    expect(devAllowed({ name: 'lightningcss', version: '1', license: 'MPL-2.0' })).toBe(true)
    expect(devAllowed({ name: 'lightningcss-darwin-arm64', version: '1', license: 'MPL-2.0' })).toBe(true)
    expect(devAllowed({ name: 'other', version: '1', license: 'MPL-2.0' })).toBe(false)
    expect(devAllowed({ name: 'lightningcss', version: '1', license: 'GPL-3.0' })).toBe(false)
    expect(devAllowed({ name: 'x', version: '1', license: 'GPL-3.0' })).toBe(false)
    expect(devAllowed({ name: 'x', version: '1', license: '' })).toBe(false)
  })
})

describe('bundle-licenses — the NOTICE lists (TO-2)', () => {
  const facts = { copyright: ['Copyright (c) 2025 A'], licenseFile: 'LICENSE', notice: null, author: 'A' }
  const notice = [
    'Intro',
    '',
    'Worker bundle:',
    '  a 1.0.0                                        MIT',
    '      Copyright (c) 2025 A',
    '  b 2.0.0                                        Apache-2.0',
    '      NOTICE file (full text):',
    '        B',
    '',
    '        more B',
    '',
    'Hand-written paragraph.',
    '',
    'Web bundle:',
    '  c 2.5.0                                        ISC',
    '',
    'End.',
  ].join('\n')

  test('a list runs past blank lines inside an entry, up to the next unindented paragraph', () => {
    expect(noticeList(notice, NOTICE_HEADINGS.worker)).toHaveLength(7)
    expect(noticeList(notice, NOTICE_HEADINGS.web)).toEqual(['  c 2.5.0                                        ISC'])
  })

  test('a bundled package missing from NOTICE is named; a listed one is not', () => {
    expect(
      missingFromNotice(notice, {
        worker: [
          { name: 'a', version: '1.0.0', license: 'MIT' },
          { name: 'a', version: '1.1.0', license: 'MIT' },
        ],
        web: [
          { name: 'c', version: '2.5.0', license: 'ISC' },
          { name: 'd', version: '1.0.0', license: 'MIT' },
        ],
      }),
    ).toEqual(['worker: a@1.1.0', 'web: d@1.0.0'])
  })

  test('rewriting replaces only the lists; hand-written text stays byte for byte', () => {
    const list = entryLines({ name: 'z', version: '9.0.0', license: 'MIT OR GPL-3.0' }, facts)
    const out = replaceNoticeLists(notice, { worker: list })
    expect(out).toContain('Hand-written paragraph.\n\nWeb bundle:\n  c 2.5.0')
    expect(noticeList(out, NOTICE_HEADINGS.worker)).toEqual([
      '  z 9.0.0                                        MIT',
      '      (dual-licensed "MIT OR GPL-3.0"; we use it under MIT)',
      '      Copyright (c) 2025 A',
    ])
    expect(replaceNoticeLists(out, { worker: noticeList(notice, NOTICE_HEADINGS.worker) })).toBe(notice)
  })

  test('an unindented line ends a list even without a blank line before it (review 1)', () => {
    const tight =
      'Worker bundle:\n  a 1.0.0                                        MIT\nNext section.\n\nWeb bundle:\n  c 2.5.0  ISC\n'
    expect(noticeList(tight, NOTICE_HEADINGS.worker)).toEqual(['  a 1.0.0                                        MIT'])
    expect(replaceNoticeLists(tight, { worker: [] })).toBe(
      'Worker bundle:\nNext section.\n\nWeb bundle:\n  c 2.5.0  ISC\n',
    )
  })

  test('a heading that is missing or appears twice stops the rewrite', () => {
    expect(() => replaceNoticeLists('nothing', { calc: [] })).toThrow('0 個')
    expect(() => replaceNoticeLists('Web bundle:\n\nWeb bundle:\n', { web: [] })).toThrow('2 個')
  })

  test('an entry: overrides and notes from notice-notes.ts, the author when there is no copyright line', () => {
    expect(
      entryLines({ name: 'q', version: '1.0.0', license: 'ISC' }, { ...facts, copyright: [], licenseFile: null }),
    ).toEqual([
      '  q 1.0.0                                        ISC',
      '      (no licence file in the package; author in package.json: A)',
    ])
    expect(entryLines({ name: 'jszip', version: '3.10.2', license: '(MIT OR GPL-3.0-or-later)' }, facts)).toEqual([
      '  jszip 3.10.2                                   MIT',
      '      (dual-licensed "(MIT OR GPL-3.0-or-later)"; we use it under MIT)',
      '      (c) 2009-2016 Stuart Knightley (header of dist/jszip.min.js; the package ships no licence file)',
      '      (T2b-11: opens the Word file inside mammoth. Its prebuilt browser file embeds other code: 3.2.)',
    ])
  })

  test('a hand-written section read at another version (or no longer bundled) fails', () => {
    const now = Object.entries(HAND_CHECKED).flatMap(([name, { versions }]) =>
      versions.map((version) => ({ name, version, license: 'MIT' })),
    )
    expect(handCheckedProblems(now)).toEqual([])
    const bumped = now.map((p) => (p.name === 'jszip' ? { ...p, version: '3.11.0' } : p))
    expect(handCheckedProblems(bumped)).toEqual([expect.stringContaining('jszip の束の中の版（3.11.0）')])
    expect(handCheckedProblems(now.filter((p) => p.name !== 'cytoscape'))).toEqual([
      expect.stringContaining('cytoscape の束の中の版（無し）'),
    ])
  })
})

describe('bundle-licenses — fonts in the web build (TO-2)', () => {
  const ofl = OFL_MARKS.join('\n')
  const notice = `5.1 Inter\n5.4 Assistant (comes with Excalidraw)\n${ofl}\n`
  const files: Record<string, string> = { 'fonts/v1/inter/OFL.txt': ofl }
  const read = (path: string) => files[path] ?? null

  test('known font files with their OFL.txt and the OFL text in NOTICE pass', () => {
    expect(
      fontProblems(
        [
          'index.html',
          'fonts/v1/inter/OFL.txt',
          'fonts/v1/inter/inter-latin-wght-normal.woff2',
          'assets/Assistant-Bold-x1.woff2',
        ],
        notice,
        read,
      ),
    ).toEqual([])
  })

  test('an unknown font, a missing OFL.txt, a missing section, no OFL text, or a .md file fails', () => {
    expect(fontProblems(['assets/Virgil-abc.woff2'], notice, read)).toEqual([
      '画面の出力に、NOTICE の 5章に無い書体のファイルがある: assets/Virgil-abc.woff2',
    ])
    expect(fontProblems(['fonts/v2/inter/inter-latin-wght-normal.woff2'], notice, read)).toEqual([
      'fonts/v2/inter に OFL.txt が無い（Inter）',
    ])
    expect(fontProblems(['fonts/v1/noto-sans-jp/a.woff2'], notice, () => ofl)).toEqual([
      'NOTICE に書体の節「5.2 Noto Sans JP」が無い',
    ])
    expect(fontProblems(['fonts/v1/inter/a.woff2'], '5.1 Inter\n', read)).toEqual([
      'NOTICE に、SIL Open Font License 1.1 の全文が無い',
    ])
    expect(fontProblems(['fonts/v1/inter/a.woff2'], notice, () => 'MIT')).toEqual([
      'fonts/v1/inter/OFL.txt が、OFL 1.1 の全文でない（Inter）',
    ])
    expect(fontProblems(['fonts/README.md'], notice, read)).toEqual([
      '画面の出力に、説明のファイルがある（配る束に置かない。G6）: fonts/README.md',
    ])
  })
})

describe('LICENSE and NOTICE in the repository (TO-2)', () => {
  const root = join(import.meta.dir, '..')
  const license = readFileSync(join(root, 'LICENSE'), 'utf8')
  const notice = readFileSync(join(root, 'NOTICE'), 'utf8')

  test('LICENSE is the MIT License with one copyright line', () => {
    expect(license.startsWith('MIT License\n\nCopyright (c) ')).toBe(true)
    expect(license.match(/^Copyright \(c\) /gm)).toHaveLength(1)
    expect(license).toContain('Permission is hereby granted, free of charge, to any person obtaining a copy')
    expect(license).toContain('The above copyright notice and this permission notice shall be included in all')
    expect(license.trimEnd().endsWith('SOFTWARE.')).toBe(true)
  })

  test('NOTICE names LICENSE, has each bundle list once, the font sections and the full OFL text', () => {
    expect(notice).toContain('MIT License (see LICENSE)')
    for (const heading of Object.values(NOTICE_HEADINGS))
      expect([heading, notice.split('\n').filter((l) => l === heading).length]).toEqual([heading, 1])
    for (const heading of ['5.1 Inter', '5.2 Noto Sans JP', '5.3 M PLUS 1 Code', '5.4 Assistant'])
      expect(notice.split('\n').some((l) => l.startsWith(heading))).toBe(true)
    const flat = notice.replace(/\s+/g, ' ')
    for (const mark of OFL_MARKS) expect(flat).toContain(mark)
  })

  test('each self-hosted font folder ships the OFL text', () => {
    for (const family of ['inter', 'noto-sans-jp', 'm-plus-1-code']) {
      const ofl = readFileSync(join(root, 'packages/web/public/fonts/v1', family, 'OFL.txt'), 'utf8').replace(
        /\s+/g,
        ' ',
      )
      for (const mark of OFL_MARKS) expect([family, ofl.includes(mark)]).toEqual([family, true])
    }
  })
})
