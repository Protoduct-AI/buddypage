// 足元の言語の切り替え（SPEC_i18n_v01 4.2 の A4）の React の形。中身の決まりは lib/language-footer.ts。

import { getLocale, t } from '@/i18n'
import { LANGUAGE_FOOTER_CLASS, languageChoices, switchLanguage } from '@/lib/language-footer'
import { cn } from '@/lib/utils'

export function LanguageFooter({ className }: { className?: string }) {
  const ui = getLocale()
  return (
    <footer className={cn(LANGUAGE_FOOTER_CLASS.footer, className)} data-slot="language-footer">
      <nav aria-label={t('nav.language')}>
        <ul className={LANGUAGE_FOOTER_CLASS.list}>
          {languageChoices(ui).map((choice) => (
            <li key={choice.code}>
              <button
                type="button"
                lang={choice.code}
                aria-current={choice.current ? 'true' : undefined}
                className={LANGUAGE_FOOTER_CLASS.button}
                onClick={() => switchLanguage(choice.code)}
              >
                {choice.name}
                {choice.beta ? (
                  <span lang={ui} className={LANGUAGE_FOOTER_CLASS.badge}>
                    {t('nav.language.beta')}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </footer>
  )
}
