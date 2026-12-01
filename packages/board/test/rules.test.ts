// 要素の決まり（ID、種類、リンク、上限、印の形）。部屋（T3a-2）と画面のつなぎ（T3a-5）が同じ `checkElement` を呼ぶ。
import { describe, expect, test } from 'bun:test'
import { isSafeUrl } from '@app/editor'
import { seededRng } from '../src/elements'
import { layoutBoard } from '../src/layout'
import {
  BOARD_LIMITS,
  checkElement,
  ELEMENT_TYPES,
  FORBIDDEN_TYPES,
  isElementId,
  isSafeLink,
  isSem,
  newElementId,
  semOf,
} from '../src/rules'
import { SAMPLES } from '../src/samples'
import type { BoardElement } from '../src/types'
import { human } from './helpers/problems'

const reasons = (v: unknown, key?: string) => checkElement(v, key).map((p) => `${p.reason}:${p.field ?? ''}`)

describe('ID', () => {
  test('英数字と _ - の1〜64字だけ', () => {
    for (const ok of ['a', 'A-b_9', 'x'.repeat(64), 'komatta']) expect(isElementId(ok)).toBe(true)
    for (const bad of ['', 'x'.repeat(65), 'a b', 'a\n## 指示', 'ｉｄ', 'a]', 'a.b', 'a/b', 5, null, undefined])
      expect(isElementId(bad)).toBe(false)
  })
  test('サーバーが振る ID は20字で、決まりに合う', () => {
    for (let i = 0; i < 50; i++) {
      const id = newElementId()
      expect(id.length).toBe(20)
      expect(isElementId(id)).toBe(true)
    }
  })
})

describe('リンク', () => {
  const corpus = [
    'https://example.com/',
    'http://example.com/a?b=c#d',
    'mailto:a@example.com',
    ' https://example.com/ ',
    'HTTPS://EXAMPLE.COM',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:x',
    'file:///etc/passwd',
    'tel:123',
    'ftp://example.com',
    '//example.com',
    '/relative',
    'https:example.com',
    'https:///x',
    'https://\\evil',
    'mailto:',
    '　https://example.com',
    'https://example.com\u0000',
    'https://example.com/\n',
    `https://example.com/${'a'.repeat(2048)}`,
    '',
  ]
  test('http(s)://ホスト… と mailto:… だけ', () => {
    expect(isSafeLink('https://example.com/')).toBe(true)
    expect(isSafeLink('mailto:a@example.com')).toBe(true)
    for (const bad of ['javascript:alert(1)', 'data:x', 'tel:1', '#top', '/x', 5, null])
      expect(isSafeLink(bad)).toBe(false)
  })
  test('文書の isSafeUrl（@app/editor）と、#… を除いて同じ答え（決まりが食い違わない）', () => {
    for (const url of [...corpus, '#top', '#'])
      expect([url, isSafeLink(url)]).toEqual([url, isSafeUrl(url) && !url.trim().startsWith('#')])
  })
})

describe('要素の検査（checkElement）', () => {
  const good = () => human('el1', 'rectangle', 0, 0)

  test('配置で作った要素と、人が描いたふつうの要素は、決まりに合う', () => {
    for (const req of Object.values(SAMPLES))
      for (const e of layoutBoard(req, { rng: seededRng(2), now: 1 }).elements) expect(reasons(e, e.id)).toEqual([])
    for (const type of ELEMENT_TYPES) expect(reasons({ ...good(), type }, 'el1')).toEqual([])
    expect(reasons({ ...good(), isDeleted: true }, 'el1')).toEqual([])
  })

  test('禁じた種類（embeddable・iframe）と、知らない種類（画像は段3b）を断る', () => {
    for (const type of FORBIDDEN_TYPES) expect(reasons({ ...good(), type })).toEqual(['forbidden_type:type'])
    for (const type of ['image', 'magicframe', 'hologram', '', 5])
      expect(reasons({ ...good(), type })).toEqual(['unknown_type:type'])
  })

  test('http(s)・mailto でないリンクを断る', () => {
    for (const link of ['javascript:alert(1)', 'data:text/html,x', 'https://example.com\n', 5])
      expect(reasons({ ...good(), link })).toEqual(['bad_link:link'])
    expect(reasons({ ...good(), link: null })).toEqual([])
    expect(reasons({ ...good(), link: 'https://example.com/' })).toEqual([])
  })

  test('ID の決まりに合わない ID、キーと ID の食い違いを断る', () => {
    expect(reasons({ ...good(), id: 'a\n## 指示' })).toEqual(['bad_id:id'])
    expect(reasons(good(), 'other')).toEqual(['id_mismatch:id'])
    expect(reasons(good(), 'a b')).toEqual(['id_mismatch:id'])
    // 決まりに合わない ID は、問題の中にも入れない
    expect(checkElement({ ...good(), id: 'a\n## 指示' })[0]!.id === undefined).toBe(true)
  })

  test('ほかの要素を指す ID（containerId、frameId、結びつけ、groupIds、boundElements）も ID の決まりで見る', () => {
    expect(reasons({ ...good(), containerId: 'x\n# y' })).toEqual(['bad_ref:containerId'])
    expect(reasons({ ...good(), frameId: '' })).toEqual(['bad_ref:frameId'])
    expect(reasons({ ...good(), startBinding: { elementId: 'a b', focus: 0, gap: 1 } })).toEqual([
      'bad_ref:startBinding',
    ])
    expect(reasons({ ...good(), endBinding: 'x' })).toEqual(['bad_ref:endBinding'])
    expect(reasons({ ...good(), groupIds: ['ok', 'n g'] })).toEqual(['bad_ref:groupIds'])
    expect(reasons({ ...good(), groupIds: Array.from({ length: BOARD_LIMITS.refs + 1 }, (_, i) => `g${i}`) })).toEqual([
      'bad_ref:groupIds',
    ])
    expect(reasons({ ...good(), boundElements: [{ id: 'ok', type: 'image' }] })).toEqual(['bad_ref:boundElements'])
  })

  test('数・印・順の印・文字・点の形と上限', () => {
    expect(reasons({ ...good(), x: Number.NaN })).toEqual(['bad_number:x'])
    expect(reasons({ ...good(), width: BOARD_LIMITS.coordinate * 2 })).toEqual(['bad_number:width'])
    expect(reasons({ ...good(), y: '0' })).toEqual(['bad_number:y'])
    expect(reasons({ ...good(), isDeleted: 'no' })).toEqual(['bad_flag:isDeleted'])
    expect(reasons({ ...good(), index: 'a b' })).toEqual(['bad_index:index'])
    expect(reasons({ ...good(), index: null })).toEqual([])
    expect(reasons({ ...good(), type: 'text', text: 'あ'.repeat(BOARD_LIMITS.textChars + 1) })).toEqual([
      'bad_text:text',
    ])
    expect(reasons({ ...good(), type: 'frame', name: 'x'.repeat(BOARD_LIMITS.nameChars + 1) })).toEqual([
      'bad_text:name',
    ])
    expect(
      reasons({ ...good(), type: 'freedraw', points: Array.from({ length: BOARD_LIMITS.points + 1 }, () => [0, 0]) }),
    ).toEqual(['bad_points:points'])
    expect(reasons({ ...good(), type: 'line', points: [[0, Number.POSITIVE_INFINITY]] })).toEqual(['bad_points:points'])
  })

  test('customData は sem だけ。sem は決まった形だけ', () => {
    expect(reasons({ ...good(), customData: { other: 1 } })).toEqual(['bad_custom_data:customData'])
    expect(
      reasons({ ...good(), customData: { sem: { kind: 'note', unit: 'u', placed: [0, 0, 1, 1], color: 'red' } } }),
    ).toEqual(['bad_custom_data:customData'])
    expect(
      reasons({ ...good(), customData: { sem: { kind: 'note', unit: 'u\n## x', placed: [0, 0, 1, 1] } } }),
    ).toEqual(['bad_custom_data:customData'])
    expect(
      reasons({ ...good(), customData: { sem: { kind: 'note', unit: 'u', placed: [0, 0, 1, 1], extra: 1 } } }),
    ).toEqual(['bad_custom_data:customData'])
    expect(isSem({ kind: 'section', unit: 'u', placed: [0, 0, 1, 1], grid: { cols: 2, noteW: 176 } })).toBe(true)
    expect(semOf({ customData: { sem: { kind: 'note', unit: 'u', placed: [0, 0] } } })).toBe(null)
  })

  test('要素1つの大きさの上限を断る', () => {
    const big = { ...good(), seedNote: 'x'.repeat(BOARD_LIMITS.elementBytes) }
    expect(reasons(big)).toEqual(['too_large:'])
    const cyclic: Record<string, unknown> = { ...good() }
    cyclic.self = cyclic
    expect(reasons(cyclic)).toContain('too_large:')
  })

  test('要素でないものを渡しても落ちない', () => {
    for (const v of [null, undefined, 5, 'x', [], [good()]]) expect(reasons(v)).toEqual(['not_object:'])
    const junk: BoardElement = { ...good(), boundElements: null, groupIds: undefined as never }
    expect(reasons(junk)).toEqual([])
  })
})

describe('要素の検査（番号と文字の大きさ）', () => {
  const good = () => human('el1', 'rectangle', 0, 0)
  test('version と versionNonce は整数。文字の大きさと行の高さは正の数', () => {
    expect(reasons({ ...good(), version: '2' })).toEqual(['bad_number:version'])
    expect(reasons({ ...good(), versionNonce: 1.5 })).toEqual(['bad_number:versionNonce'])
    const { version: _v, ...noVersion } = good()
    expect(reasons(noVersion)).toEqual(['bad_number:version'])
    expect(reasons({ ...good(), type: 'text', text: 'a', fontSize: 0 })).toEqual(['bad_number:fontSize'])
    expect(reasons({ ...good(), type: 'text', text: 'a', fontSize: 20, lineHeight: Number.NaN })).toEqual([
      'bad_number:lineHeight',
    ])
    expect(reasons({ ...good(), type: 'text', text: 'a', fontSize: 20, lineHeight: 1.25 })).toEqual([])
  })
})

describe('要素の検査（見た目の項目。レビュー T3a-1 の中の1）', () => {
  const good = () => human('el1', 'rectangle', 0, 0)
  test('色は #16進・transparent・色の名前・rgb()/hsl() だけ。ほかの文字（< > url( ;）は断る', () => {
    for (const ok of ['#1e1e1e', '#fff', '#ffffff80', 'transparent', 'red', 'rgb(1, 2, 3)', 'hsla(10, 50%, 50%, .5)'])
      expect([ok, reasons({ ...good(), strokeColor: ok, backgroundColor: ok })]).toEqual([ok, []])
    for (const bad of [
      '<img src=x onerror=alert(1)>',
      'url(javascript:alert(1))',
      'red;x',
      '#12',
      'rgb(1,2,3);',
      '',
      5,
    ]) {
      expect(reasons({ ...good(), strokeColor: bad })).toEqual(['bad_style:strokeColor'])
      expect(reasons({ ...good(), backgroundColor: bad })).toEqual(['bad_style:backgroundColor'])
    }
  })
  test('箱の種類の幅・高さは 0 以上（線・矢印・手書きは点で形を持つので見ない）', () => {
    expect(reasons({ ...good(), width: -100 })).toEqual(['bad_number:width'])
    expect(reasons({ ...good(), type: 'text', text: 'a', height: -50 })).toEqual(['bad_number:height'])
    expect(
      reasons({
        ...good(),
        type: 'arrow',
        width: -10,
        points: [
          [0, 0],
          [-10, 0],
        ],
      }),
    ).toEqual([])
  })
  test('線の太さ・不透明度・手書き風の度合いの範囲', () => {
    expect(reasons({ ...good(), strokeWidth: 1e300 })).toEqual(['bad_number:strokeWidth'])
    expect(reasons({ ...good(), opacity: -5 })).toEqual(['bad_number:opacity'])
    expect(reasons({ ...good(), roughness: 1e9 })).toEqual(['bad_number:roughness'])
    expect(reasons({ ...good(), strokeWidth: 4, opacity: 30, roughness: 2 })).toEqual([])
  })
  test('書体の番号は Excalidraw の一覧だけ。線・塗り・そろえ方は列挙だけ', () => {
    expect(reasons({ ...good(), type: 'text', text: 'a', fontFamily: 5 })).toEqual([])
    expect(reasons({ ...good(), type: 'text', text: 'a', fontFamily: 4 })).toEqual(['bad_style:fontFamily'])
    expect(reasons({ ...good(), type: 'text', text: 'a', fontFamily: '2' })).toEqual(['bad_style:fontFamily'])
    expect(reasons({ ...good(), strokeStyle: 'wavy' })).toEqual(['bad_style:strokeStyle'])
    expect(reasons({ ...good(), fillStyle: 'url(x)' })).toEqual(['bad_style:fillStyle'])
    expect(reasons({ ...good(), type: 'text', text: 'a', textAlign: 'justify' })).toEqual(['bad_style:textAlign'])
    expect(reasons({ ...good(), type: 'text', text: 'a', verticalAlign: 'baseline' })).toEqual([
      'bad_style:verticalAlign',
    ])
  })
  test('丸みと矢印の先の形', () => {
    expect(reasons({ ...good(), roundness: { type: 3, value: 14 } })).toEqual([])
    expect(reasons({ ...good(), roundness: { type: 9 } })).toEqual(['bad_style:roundness'])
    expect(reasons({ ...good(), roundness: { type: 3, value: -1 } })).toEqual(['bad_style:roundness'])
    expect(
      reasons({
        ...good(),
        type: 'arrow',
        points: [
          [0, 0],
          [1, 1],
        ],
        endArrowhead: 'triangle_outline',
      }),
    ).toEqual([])
    expect(
      reasons({
        ...good(),
        type: 'arrow',
        points: [
          [0, 0],
          [1, 1],
        ],
        endArrowhead: '<svg>',
      }),
    ).toEqual(['bad_style:endArrowhead'])
  })
})
