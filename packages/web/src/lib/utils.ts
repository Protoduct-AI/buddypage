import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'
import { TYPE_ROLES } from '@/tokens/type-roles'

// tailwind-merge only knows Tailwind's stock font sizes, so it reads the type roles (text-ui,
// text-small, …) as text COLOURS and silently drops them beside text-foreground. Register every
// role as a size; the list comes from the tokens folder, so it can't drift.
const twMerge = extendTailwindMerge({ extend: { theme: { text: [...TYPE_ROLES] } } })

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
