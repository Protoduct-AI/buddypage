import { type MessageKey, t } from '@/i18n'

// 差し込み口の仮の中身。画面の作業（T1-5b、T1-6b、T1-9、T1-10 ほか）が、自分の画面に置き換える。
export function Placeholder({ screen }: { screen: MessageKey }) {
  return (
    <main
      className="flex min-h-[60vh] flex-col items-center justify-center gap-2 px-6 text-center"
      data-slot="placeholder"
    >
      <h1 className="text-h2">{t('placeholder.title', { screen: t(screen) })}</h1>
      <p className="text-muted-foreground text-small">{t('placeholder.body')}</p>
    </main>
  )
}
