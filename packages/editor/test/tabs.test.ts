// タブの名前を整える（T2b-9）。
import { describe, expect, test } from 'bun:test'
import { cleanTabTitle, TAB_TITLE_MAX } from '../src/tabs'

describe('cleanTabTitle', () => {
  test('改行・制御文字は空白に、空白はまとめ、前後を除く。空は null', () => {
    expect(cleanTabTitle('  付録\nA\t B  ')).toBe('付録 A B')
    expect(cleanTabTitle(' \n\t ')).toBeNull()
    expect(cleanTabTitle(42)).toBeNull()
  })

  test('見えない字と、向きを変える字は落とす（下見で同じ名前・逆向きに見せない）', () => {
    expect(cleanTabTitle('付​録')).toBe('付録')
    expect(cleanTabTitle('abc‮dcba')).toBe('abcdcba')
    expect(cleanTabTitle('⁦名前⁩﻿')).toBe('名前')
    expect(cleanTabTitle('‎‏؜')).toBeNull()
    expect(cleanTabTitle('ㅤ')).toBeNull()
  })

  test('つないだ絵文字（ZWJ）と、漢字の異体字の印は残す', () => {
    const family = '\u{1f468}‍\u{1f469}‍\u{1f467}'
    expect(cleanTabTitle(family)).toBe(family)
    expect(cleanTabTitle('葛\u{e0100}城')).toBe('葛\u{e0100}城')
  })

  test(`${TAB_TITLE_MAX} 字で切る（サロゲートペアを割らない）`, () => {
    const long = '😀'.repeat(TAB_TITLE_MAX + 5)
    expect(Array.from(cleanTabTitle(long) as string)).toHaveLength(TAB_TITLE_MAX)
  })
})
