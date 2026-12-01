import { cn } from '@/lib/utils'

// 仮の印（T1-12）。文字の無い単純な形: 丸に、目のような2つの点。public/favicon.svg と同じ形。
// 色はトークンから引く（丸は主なボタンの色、目はその上の文字の色）ので、暗い画面では白黒が入れ替わる。
// 上流の会社の印や、ほかの製品の印には似せない。本物の印は、名前の本調査の後に決める。
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
      data-slot="brand-mark"
      className={cn('flex-none', className)}
    >
      <circle cx="16" cy="16" r="16" className="fill-(--color-ai)" />
      <circle cx="11.5" cy="15" r="2.75" className="fill-(--color-text-on-dark)" />
      <circle cx="20.5" cy="15" r="2.75" className="fill-(--color-text-on-dark)" />
    </svg>
  )
}
