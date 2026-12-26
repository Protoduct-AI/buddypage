// 浮かぶ窓（Dialog・AlertDialog・Sheet）は、画面より長くても中でスクロールして最後まで届く（2026-12-06 本人の報告）。
// 実際の届き方は e2e/settings.spec.ts の低い画面のテストで確かめる。ここは3つの部品が同じ決まりを持ち続けるかだけ。
import { afterEach, expect, test } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from './alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from './sheet'

afterEach(cleanup)

const classes = (slot: string) => (document.querySelector(`[data-slot="${slot}"]`)?.className ?? '').split(/\s+/)

test('Dialog stays inside the screen height and scrolls inside', () => {
  render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>t</DialogTitle>
        <DialogDescription>d</DialogDescription>
      </DialogContent>
    </Dialog>,
  )
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(classes('dialog-content')).toContain('max-h-[calc(100dvh-2rem)]')
  expect(classes('dialog-content')).toContain('overflow-y-auto')
})

test('AlertDialog stays inside the screen height and scrolls inside', () => {
  render(
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogTitle>t</AlertDialogTitle>
        <AlertDialogDescription>d</AlertDialogDescription>
      </AlertDialogContent>
    </AlertDialog>,
  )
  expect(classes('alert-dialog-content')).toContain('max-h-[calc(100dvh-2rem)]')
  expect(classes('alert-dialog-content')).toContain('overflow-y-auto')
})

for (const side of ['top', 'bottom', 'left'] as const) {
  test(`Sheet (${side}) scrolls inside and does not grow past the screen`, () => {
    render(
      <Sheet open>
        <SheetContent side={side}>
          <SheetTitle>t</SheetTitle>
          <SheetDescription>d</SheetDescription>
        </SheetContent>
      </Sheet>,
    )
    const c = classes('sheet-content')
    expect(c).toContain('overflow-y-auto')
    expect(c.some((x) => x === 'max-h-dvh' || x === 'h-full')).toBe(true)
  })
}
