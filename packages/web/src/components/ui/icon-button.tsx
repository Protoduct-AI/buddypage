import type * as React from 'react'
import type { VariantProps } from 'class-variance-authority'
import { Button, type buttonVariants } from '@/components/ui/button'

// 絵だけのボタン（SPEC 4.2 の決まり2）。名前（`label`）を必ず受け取り、読み上げ用の名前（aria-label）と、
// 乗せたときに出る名前（title）の両方に入れる。型で名前を必須にしてあるので、名前の無い絵だけのボタンは
// 書けない。文字を横にいつも出すかは【後で確定】なので、`showLabel` で文字を出す形にも切り替えられる。
type Props = Omit<React.ComponentProps<'button'>, 'aria-label' | 'title'> &
  Pick<VariantProps<typeof buttonVariants>, 'variant'> & {
    /** ボタンの名前（必須）。読み上げと、乗せたときの名前に使う。 */
    label: string
    /** 大きさ。`icon` は 40px、`icon-sm` は 32px、`icon-big` は 44px（主なボタンの高さ）。 */
    size?: 'icon' | 'icon-sm' | 'icon-big'
    /** 絵の横に名前の文字も出す（設定で文字を出す案のため）。 */
    showLabel?: boolean
    asChild?: boolean
  }

function IconButton({ label, size = 'icon', variant = 'quiet', showLabel = false, children, ...props }: Props) {
  if (showLabel) {
    return (
      <Button variant={variant} title={label} {...props}>
        {children}
        <span>{label}</span>
      </Button>
    )
  }
  return (
    <Button variant={variant} size={size} aria-label={label} title={label} {...props}>
      {children}
    </Button>
  )
}

export { IconButton }
