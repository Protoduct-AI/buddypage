import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'

// 知らない道のとき。Glance の routes/not-found.tsx を元に、言葉を i18n に移した。
export function Component() {
  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <h1 className="text-h2">{t('app.notFound.title')}</h1>
      <p className="mt-3 text-muted-foreground">{t('app.notFound.body')}</p>
      <Button asChild className="mt-6">
        <Link to="/">{t('app.notFound.back')}</Link>
      </Button>
    </main>
  )
}
