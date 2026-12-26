// 微調整（adjust）の知らせの形（SPEC_slides_ext_v03 の 6.2。TJ-2）。枠の中の動きは e2e/slide-adjust.spec.ts。
import { describe, expect, test } from 'bun:test'
import { parseTranslate } from '../src/slide/adjust'
import {
  type ElBox,
  hitRequest,
  newNonce,
  parseElBox,
  parseSlideFrameMessage,
  parseSlideHostMessage,
  previewMessage,
  SLIDE_ADJUST_LIMITS,
  SLIDE_MODES,
  keyNoneMessage,
  STRUCT_KEYS,
  textStartMessage,
} from '../src/slide/protocol'

const nonce = newNonce()
const box: ElBox = {
  el: 3,
  n: 1,
  up: 0,
  inside: [4, 5],
  x: 10,
  y: -20.5,
  w: 100,
  h: 50,
  lw: 100,
  lh: 50,
  d: 'block',
  sx: 1,
  sy: 1,
  tr: [0, 0],
  pos: 'static',
  z: null,
  pf: 'row',
  fs: 16,
  c: '#0d0d0d',
  bg: '#ffffff80',
  txt: true,
  anch: false,
}

describe('adjust: 本体 → 枠', () => {
  test('mode に adjust がある。slide の adjust も通る', () => {
    expect(SLIDE_MODES).toContain('adjust')
    const m = parseSlideHostMessage(
      { type: 'slide', nonce, seq: 1, mode: 'adjust', html: '', css: '', vars: {}, images: [] },
      nonce,
    )
    expect(m).toMatchObject({ type: 'slide', mode: 'adjust' })
  })
  test('hit: 番号とスライドの座標だけ', () => {
    expect(parseSlideHostMessage({ type: 'hit', nonce, seq: 2, id: 7, x: 1280, y: 0, extra: 1 }, nonce)).toEqual({
      type: 'hit',
      nonce,
      seq: 2,
      id: 7,
      x: 1280,
      y: 0,
    })
    for (const bad of [
      { x: -1, y: 0 },
      { x: 1281, y: 0 },
      { x: 0, y: 721 },
      { x: Number.NaN, y: 0 },
      { x: '1', y: 0 },
    ])
      expect(parseSlideHostMessage({ type: 'hit', nonce, seq: 2, id: 1, ...bad }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ type: 'hit', nonce, seq: 2, id: -1, x: 0, y: 0 }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ type: 'hit', nonce: newNonce(), seq: 2, id: 1, x: 0, y: 0 }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ type: 'hit', nonce, id: 1, x: 0, y: 0 }, nonce)).toBeNull()
  })
  test('preview: 決まった5つの性質の範囲だけ。知らない欄は写さない。el が null なら消すだけ', () => {
    const set = { translate: [-4000, 4000], left: -1280, top: 2560, width: 4, height: 2560, color: 'red' }
    expect(parseSlideHostMessage({ type: 'preview', nonce, seq: 1, el: 399, set }, nonce)).toEqual({
      type: 'preview',
      nonce,
      seq: 1,
      el: 399,
      set: { translate: [-4000, 4000], left: -1280, top: 2560, width: 4, height: 2560 },
    })
    expect(parseSlideHostMessage({ type: 'preview', nonce, seq: 1, el: null, set }, nonce)).toEqual({
      type: 'preview',
      nonce,
      seq: 1,
      el: null,
    })
    expect(parseSlideHostMessage({ type: 'preview', nonce, seq: 1, el: 2 }, nonce)).toEqual({
      type: 'preview',
      nonce,
      seq: 1,
      el: 2,
    })
    for (const bad of [
      { translate: [4001, 0] },
      { translate: [0] },
      { translate: [0, '1'] },
      { left: -1281 },
      { top: 2561 },
      { width: 3.9 },
      { height: 2561 },
      { width: Number.POSITIVE_INFINITY },
      [1],
      'x',
    ])
      expect({ bad, m: parseSlideHostMessage({ type: 'preview', nonce, seq: 1, el: 2, set: bad }, nonce) }).toEqual({
        bad,
        m: null,
      })
    for (const el of [400, -1, 1.5, '1', undefined])
      expect(parseSlideHostMessage({ type: 'preview', nonce, seq: 1, el }, nonce)).toBeNull()
  })
  test('text_start: x・y は両方か、どちらも無しか', () => {
    expect(parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 0 }, nonce)).toEqual({
      type: 'text_start',
      nonce,
      seq: 1,
      el: 0,
    })
    expect(parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 0, x: 3, y: 4 }, nonce)).toMatchObject({
      x: 3,
      y: 4,
    })
    expect(parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 0, x: 3 }, nonce)).toBeNull()
    expect(parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 400 }, nonce)).toBeNull()
  })
  test('text_start の sel（TJ-9b）: 区間と from≤to。sel は x・y より先', () => {
    expect(
      parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 0, sel: { run: 2, from: 1, to: 3 } }, nonce),
    ).toEqual({ type: 'text_start', nonce, seq: 1, el: 0, sel: { run: 2, from: 1, to: 3 } })
    for (const sel of [
      { run: -1, from: 0, to: 0 },
      { run: 2, from: 3, to: 1 },
      { run: 2, from: 0 },
      { run: 1.5, from: 0, to: 0 },
      { run: null, from: 0, to: 0 },
      'x',
    ])
      expect({ sel, m: parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 0, sel }, nonce) }).toEqual({
        sel,
        m: null,
      })
    expect(textStartMessage(nonce, 1, 5, undefined, undefined, { run: 0, from: 0, to: 0 })).toEqual({
      type: 'text_start',
      nonce,
      seq: 1,
      el: 5,
      sel: { run: 0, from: 0, to: 0 },
    })
  })
  test('text_start の after_rule（TJ-9d）: true だけ', () => {
    expect(parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 0, after_rule: true }, nonce)).toEqual({
      type: 'text_start',
      nonce,
      seq: 1,
      el: 0,
      after_rule: true,
    })
    for (const after_rule of [false, 1, 'true', null]) {
      const m = parseSlideHostMessage({ type: 'text_start', nonce, seq: 1, el: 0, after_rule }, nonce)
      expect(m === null || !('after_rule' in m)).toBe(true)
    }
    expect(textStartMessage(nonce, 1, 5, undefined, undefined, undefined, true)).toEqual({
      type: 'text_start',
      nonce,
      seq: 1,
      el: 5,
      after_rule: true,
    })
    expect(textStartMessage(nonce, 1, 5, undefined, undefined, undefined, false)).toEqual({
      type: 'text_start',
      nonce,
      seq: 1,
      el: 5,
    })
  })
  test('key_none（TJ-9b）', () => {
    expect(parseSlideHostMessage({ type: 'key_none', nonce, seq: 4 }, nonce)).toEqual({
      type: 'key_none',
      nonce,
      seq: 4,
    })
    expect(parseSlideHostMessage({ type: 'key_none', nonce }, nonce)).toBeNull()
    expect(keyNoneMessage(nonce, 4)).toEqual({ type: 'key_none', nonce, seq: 4 })
  })
  test('作る関数: 正しければ形どおり、だめなら例外', () => {
    expect(hitRequest(nonce, 1, 2, 3, 4)).toEqual({ type: 'hit', nonce, seq: 1, id: 2, x: 3, y: 4 })
    expect(() => hitRequest(nonce, 1, 2, 2000, 4)).toThrow()
    expect(() => hitRequest('x', 1, 2, 3, 4)).toThrow()
    expect(previewMessage(nonce, 1, 5, { translate: [1, 2] })).toEqual({
      type: 'preview',
      nonce,
      seq: 1,
      el: 5,
      set: { translate: [1, 2] },
    })
    expect(previewMessage(nonce, 1, null)).toEqual({ type: 'preview', nonce, seq: 1, el: null })
    expect(() => previewMessage(nonce, 1, 5, { width: 1 })).toThrow()
    expect(textStartMessage(nonce, 1, 5)).toEqual({ type: 'text_start', nonce, seq: 1, el: 5 })
    expect(() => textStartMessage(nonce, 1, 5, 1)).toThrow()
  })
})

describe('adjust: 枠 → 本体（TJ-9b の sel・構造のキー）', () => {
  test('sel: run が null なら from・to は 0。from≤to', () => {
    expect(parseSlideFrameMessage({ type: 'sel', nonce, seq: 3, run: 2, from: 0, to: 4 }, nonce, 3)).toEqual({
      type: 'sel',
      nonce,
      seq: 3,
      run: 2,
      from: 0,
      to: 4,
    })
    expect(parseSlideFrameMessage({ type: 'sel', nonce, seq: 3, run: null, from: 0, to: 0 }, nonce, 3)).toMatchObject({
      run: null,
    })
    expect(parseSlideFrameMessage({ type: 'sel', nonce, seq: 3, run: null, from: 1, to: 1 }, nonce, 3)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'sel', nonce, seq: 3, run: 2, from: 4, to: 1 }, nonce, 3)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'sel', nonce, seq: 3, run: 2, from: 0, to: 1 }, nonce, 4)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'sel', nonce, run: 2, from: 0, to: 1 }, nonce)).toBeNull()
  })
  test('構造のキーは seq つき。見せ方・取り消しのキーは今までどおり', () => {
    for (const key of STRUCT_KEYS) {
      expect(parseSlideFrameMessage({ type: 'key', nonce, seq: 3, key }, nonce, 3)).toEqual({
        type: 'key',
        nonce,
        seq: 3,
        key,
      })
      expect(parseSlideFrameMessage({ type: 'key', nonce, key }, nonce, 3)).toBeNull()
      expect(parseSlideFrameMessage({ type: 'key', nonce, seq: 2, key }, nonce, 3)).toBeNull()
    }
    expect(parseSlideFrameMessage({ type: 'key', nonce, key: 'undo' }, nonce, 3)).toEqual({
      type: 'key',
      nonce,
      key: 'undo',
    })
    expect(parseSlideFrameMessage({ type: 'key', nonce, seq: 3, key: 'paste' }, nonce, 3)).toBeNull()
  })
  test('TJ-9d: rule は構造のキー。paste は決まった鍵だけ（中身は本体が確かめる）', () => {
    expect(STRUCT_KEYS).toContain('rule')
    expect(parseSlideFrameMessage({ type: 'key', nonce, key: 'rule' }, nonce, 3)).toBeNull()
    const p = {
      type: 'paste' as const,
      nonce,
      seq: 3,
      plain: false,
      lossy: true,
      over: false,
      blocks: [{ k: 'p', inl: [{ t: 'x' }] }],
    }
    expect(parseSlideFrameMessage(p, nonce, 3)).toEqual(p)
    // 中身の形はここでは見ない（本体の validatePaste が見る）。鍵の名前・印・seq だけ。
    expect(parseSlideFrameMessage({ ...p, blocks: 'x' }, nonce, 3)).toMatchObject({ blocks: 'x' })
    expect(parseSlideFrameMessage({ ...p, html: '<b>' }, nonce, 3)).toBeNull()
    expect(parseSlideFrameMessage({ ...p, seq: 2 }, nonce, 3)).toBeNull()
    const { seq: _s, ...noSeq } = p
    expect(parseSlideFrameMessage(noSeq, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ ...p, nonce: '0'.repeat(32) }, nonce, 3)).toBeNull()
  })
})

describe('adjust: 枠 → 本体', () => {
  test('layout: ElBox を確かめて写す。番号の重なり・形の違いは捨てる', () => {
    expect(parseSlideFrameMessage({ type: 'layout', nonce, seq: 3, items: [{ ...box, extra: 1 }] }, nonce, 3)).toEqual({
      type: 'layout',
      nonce,
      seq: 3,
      items: [box],
    })
    expect(parseSlideFrameMessage({ type: 'layout', nonce, seq: 2, items: [box] }, nonce, 3)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'layout', nonce, seq: 3, items: [box, box] }, nonce)).toBeNull()
    const many = Array.from({ length: SLIDE_ADJUST_LIMITS.els + 1 }, (_, i) => ({ ...box, el: i }))
    expect(parseSlideFrameMessage({ type: 'layout', nonce, seq: 3, items: many }, nonce)).toBeNull()
    expect(parseSlideFrameMessage({ type: 'layout', nonce, seq: 3, items: many.slice(0, 400) }, nonce)).not.toBeNull()
  })
  test('parseElBox: 欄ごとの形', () => {
    expect(parseElBox(box)).toEqual(box)
    expect(parseElBox({ ...box, tr: null, z: -3, bg: null, up: null })).toMatchObject({ tr: null, z: -3, bg: null })
    for (const bad of [
      { el: 400 },
      { n: 0 },
      { up: 400 },
      { inside: Array.from({ length: 402 }, (_, i) => i) },
      { inside: [-1] },
      { x: 1e6 },
      { w: -1 },
      { d: 'flex' },
      { pos: 'x' },
      { pf: 'column' },
      { sx: -1 },
      { tr: [0] },
      { z: 1.5 },
      { c: 'red' },
      { c: '#FFF' },
      { bg: 'transparent' },
      { txt: 1 },
      { anch: 'no' },
    ])
      expect({ bad, out: parseElBox({ ...box, ...bad }) }).toEqual({ bad, out: null })
    const { anch: _a, ...noAnch } = box
    expect(parseElBox(noAnch)).toBeNull()
    expect(parseElBox(Object.create(box))).toBeNull()
  })
  test('hit・text_end', () => {
    expect(parseSlideFrameMessage({ type: 'hit', nonce, seq: 1, id: 9, els: [5, 2, 0] }, nonce, 1)).toEqual({
      type: 'hit',
      nonce,
      seq: 1,
      id: 9,
      els: [5, 2, 0],
    })
    expect(parseSlideFrameMessage({ type: 'hit', nonce, seq: 1, id: 9, els: [400] }, nonce)).toBeNull()
    expect(
      parseSlideFrameMessage(
        { type: 'hit', nonce, seq: 1, id: 9, els: Array.from({ length: 17 }, (_, i) => i) },
        nonce,
      ),
    ).toBeNull()
    expect(parseSlideFrameMessage({ type: 'text_end', nonce, seq: 1, x: 1 }, nonce, 1)).toEqual({
      type: 'text_end',
      nonce,
      seq: 1,
    })
    expect(parseSlideFrameMessage({ type: 'text_end', nonce, seq: 0 }, nonce, 1)).toBeNull()
  })
})

describe('adjust: translate の読み', () => {
  test('px 2つ。none は 0 0。% や 3D は読めない', () => {
    expect(parseTranslate('none')).toEqual([0, 0])
    expect(parseTranslate(undefined)).toEqual([0, 0])
    expect(parseTranslate('10px')).toEqual([10, 0])
    expect(parseTranslate('10.25px -3px')).toEqual([10.3, -3])
    expect(parseTranslate('1e2px 0px')).toEqual([100, 0])
    expect(parseTranslate('10%')).toBeNull()
    expect(parseTranslate('1px 2px 3px')).toBeNull()
    expect(parseTranslate('1e9px')).toBeNull()
  })
})
