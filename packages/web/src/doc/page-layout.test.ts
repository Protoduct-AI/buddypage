// 紙の置き方（T2b-13。D10・D22）の計算。幅 360〜1920 px で、本文・カード・アイコンが画面の外に出ず、重ならないこと。
import { describe, expect, test } from 'bun:test'
import { PAGE_WIDTHS } from '@app/shared'
import { CARD_GAP_PX, CARD_PX, ICON_COLUMN_PX, PAGE_PAD_PX, TAB_RAIL_PX, pageLayout } from './page-layout'

const WIDTHS = [360, 390, 414, 600, 768, 820, 1024, 1080, 1152, 1280, 1320, 1366, 1440, 1536, 1680, 1920]

describe('pageLayout', () => {
  test('a reader who cannot see comments gets no margin; the body keeps the chosen width', () => {
    expect(pageLayout({ container: 1440, width: 'normal', tabs: false, comments: false, hasMarks: true })).toEqual({
      placement: 'none',
      articleMax: 720 + 48,
      articleLeft: null,
      padEnd: PAGE_PAD_PX,
      body: 720,
    })
    expect(pageLayout({ container: 1440, width: 'wide', tabs: false, comments: false, hasMarks: false }).body).toBe(960)
    expect(pageLayout({ container: 1440, width: 'full', tabs: false, comments: false, hasMarks: false })).toMatchObject(
      {
        articleMax: null,
        body: 1440 - 48,
      },
    )
  })

  test('cards appear once a body of at least 640 px and the card column fit; below that, icons', () => {
    const at = (container: number, width: 'normal' | 'wide' | 'full', tabs = false) =>
      pageLayout({ container, width, tabs, comments: true, hasMarks: true })
    for (const width of PAGE_WIDTHS) {
      expect(at(999, width).placement).toBe('icons')
      expect(at(1000, width).placement).toBe('cards')
      expect(at(1000, width).body).toBe(640)
    }
    expect(at(1080, 'normal').body).toBe(720)
    expect(at(1320, 'wide').body).toBe(960)
    expect(at(1280, 'wide').body).toBe(1280 - 48 - 312)
    // 左のタブの欄（1152px から）: 1280px でも、本文を少し狭めてカード。1152px はアイコン。
    expect(at(1152, 'normal', true).placement).toBe('icons')
    expect(at(1280, 'normal', true)).toMatchObject({
      placement: 'cards',
      body: 1280 - 224 - 48 - 312,
      articleLeft: 224,
    })
    expect(at(360, 'normal').placement).toBe('icons')
  })

  test('with room on both sides the body stays centred; otherwise the body and cards are centred together', () => {
    const wide = pageLayout({ container: 1920, width: 'normal', tabs: false, comments: true, hasMarks: true })
    expect(wide.articleLeft).toBe((1920 - 768) / 2)
    const tight = pageLayout({ container: 1200, width: 'normal', tabs: false, comments: true, hasMarks: true })
    expect(tight.articleLeft).toBe(Math.floor((1200 - (768 + CARD_PX + CARD_GAP_PX)) / 2))
  })

  test('a document without comments in the text keeps the plain layout, even on wide screens', () => {
    expect(pageLayout({ container: 1920, width: 'normal', tabs: false, comments: true, hasMarks: false })).toEqual({
      placement: 'icons',
      articleMax: 768,
      articleLeft: null,
      padEnd: PAGE_PAD_PX,
      body: 720,
    })
  })

  test('icons widen the right padding only when the document has comments in the text', () => {
    const none = pageLayout({ container: 390, width: 'normal', tabs: false, comments: true, hasMarks: false })
    const some = pageLayout({ container: 390, width: 'normal', tabs: false, comments: true, hasMarks: true })
    expect(none.padEnd).toBe(PAGE_PAD_PX)
    expect(some.padEnd).toBe(PAGE_PAD_PX + ICON_COLUMN_PX)
    expect(some.body).toBe(390 - 48 - ICON_COLUMN_PX)
  })

  test('nothing leaves the screen or covers the tab rail, at every width from 360 to 1920', () => {
    for (const container of WIDTHS) {
      for (const width of PAGE_WIDTHS) {
        for (const tabs of [false, true]) {
          for (const comments of [false, true]) {
            const l = pageLayout({ container, width, tabs, comments, hasMarks: true })
            const left = l.articleLeft ?? Math.max(0, (container - (l.articleMax ?? container)) / 2)
            const outer = Math.min(l.articleMax ?? Number.POSITIVE_INFINITY, container - left)
            const label = `${container} ${width} tabs=${tabs} comments=${comments}`
            expect(left + outer, label).toBeLessThanOrEqual(container)
            expect(l.body, label).toBeGreaterThan(0)
            // 本文と右の列（カード・アイコン）が紙の中に入る。
            expect(l.body + PAGE_PAD_PX + l.padEnd, label).toBeLessThanOrEqual(outer + 0.5)
            if (tabs && container >= 1152) expect(left, label).toBeGreaterThanOrEqual(TAB_RAIL_PX)
            if (l.placement === 'cards') expect(l.padEnd, label).toBe(PAGE_PAD_PX + CARD_GAP_PX + CARD_PX)
          }
        }
      }
    }
  })
})
