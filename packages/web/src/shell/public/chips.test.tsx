// 読むだけの描き方（公開リンクと前の版）のチップ（T2b-7）。
// 公開リンク: メンションは「@メンバー」（名前も ID も出さない。サーバーも ID を返さない）。前の版: 名前は渡された分
// （今見られる人）だけ。ほかは「見られない人」。日付は見る人の言葉で。
import { beforeEach, expect, test } from 'bun:test'
import { render } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { ChipNamesContext, PublicBlocks, type PublicNode } from './blocks'

beforeEach(() => setLocale('ja'))

const para = (...content: PublicNode[]): PublicNode => ({ type: 'paragraph', content })

test('公開リンク: メンションは @メンバー。ID や名前に見える値があっても出さない', () => {
  const nodes = [
    para(
      { type: 'text', text: '担当 ' },
      { type: 'mention', attrs: { person: 'u-secret' } },
      { type: 'text', text: ' 締切 ' },
      { type: 'date', attrs: { date: '2026-12-01' } },
    ),
  ]
  const { container } = render(<PublicBlocks nodes={nodes} imageUrl={() => null} />)
  expect(container.querySelector('.chip-mention')?.textContent).toBe('@メンバー')
  expect(container.innerHTML).not.toContain('u-secret')
  expect(container.querySelector('.chip-date')?.textContent).toBe('2026/12/01')
})

test('前の版: 今見られる人は名前、ほかは「見られない人」。暦に無い日の日付は描かない', () => {
  const nodes = [
    para(
      { type: 'mention', attrs: { person: 'u1' } },
      { type: 'mention', attrs: { person: 'u-gone' } },
      { type: 'date', attrs: { date: '2026-02-30' } },
    ),
  ]
  const { container } = render(
    <ChipNamesContext.Provider value={new Map([['u1', '梅野']])}>
      <PublicBlocks nodes={nodes} imageUrl={() => null} />
    </ChipNamesContext.Provider>,
  )
  expect([...container.querySelectorAll('.chip-mention')].map((c) => c.textContent)).toEqual(['@梅野', '@見られない人'])
  expect(container.querySelector('.chip-date')).toBeNull()
})
