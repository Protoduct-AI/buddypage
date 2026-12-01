import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'

import { cn } from '@/lib/utils'

// 見た目はトークンから引く（丸み --radius-btn、高さ --size-ctl、色は tailwind.css の割り当て）。
// 影は付けない（影は、浮く物のためのもの）。
// 焦点の輪は、見本 C（U-C_17）のとおり、部品の丸みに沿う 3px の輪を 2px 離して描く（outline。丸みに沿う）。
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-(--radius-btn) text-ui [transition:color_var(--motion-fast),background-color_var(--motion-fast),border-color_var(--motion-fast)] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:outline-solid focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-(--color-focus) aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: 'bg-(--color-ai) text-(--color-text-on-dark) font-semibold hover:bg-(--color-ai-hover)',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
        outline: 'border border-(--color-line-btn) bg-(--color-btn-fill) text-foreground hover:bg-accent',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        /** 絵だけのボタンの既定（見本の .ibtn）。地は無く、乗せると面が出る。 */
        quiet: 'text-(--color-text-sub) hover:bg-accent',
      },
      size: {
        default: 'h-(--size-ctl) px-4 has-[>svg]:px-3',
        sm: 'h-(--size-hit) gap-1.5 px-3 has-[>svg]:px-2.5',
        lg: 'h-(--size-hit-main) px-6 has-[>svg]:px-4',
        /** 主なボタン（見本の .btn.primary.big。高さ 44px）。 */
        big: 'h-(--size-hit-main) px-5',
        icon: 'size-(--size-ctl)',
        /** 小さな絵だけのボタン（カードの ⋯ など。32px）。 */
        'icon-sm': 'size-8',
        /** 主なボタンの高さの絵だけのボタン（狭い幅の「新しく作る」）。 */
        'icon-big': 'size-(--size-hit-main)',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'
  return (
    <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />
  )
}

export { Button, buttonVariants }
