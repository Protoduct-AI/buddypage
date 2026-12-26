// 配置の外へのリンク（差し込み口 `links`。クラウド版の、運営のお知らせ・コミュニティの入口など）。
//
// - 本体（OSS 版）は、どこへのリンクも持たない。差し込みが無い・null を返す・リンクが1つも通らないときは、何も出さない。
// - 文字は React の文字として出す（HTML にしない）。href は `https:` で、利用者名・パスワードの無いものだけ通す。
// - 外のサイトなので、新しいタブで開き、開いた先にこの画面を触らせない（noopener）、参照元も渡さない（noreferrer）。
import { ExternalLink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { getLocale } from '@/i18n'
import { type LoginConfig, login } from '@/lib/login'
import { type WebLinksSection, type WebLinksSlot, webSlots } from '@/slots'
import { Section } from './parts'

/** 出してよい href か（https だけ。形が違えば null）。 */
export function safeExternalHref(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

const readConfig = () => login.config()

export function LinksSection({
  slot = webSlots().links,
  config = readConfig,
}: {
  slot?: WebLinksSlot
  config?: () => Promise<LoginConfig>
} = {}) {
  const [section, setSection] = useState<WebLinksSection | null>(null)
  useEffect(() => {
    if (!slot) return
    let live = true
    config().then(
      (value) => {
        if (!live) return
        try {
          setSection(slot.settings(value, getLocale()))
        } catch {
          setSection(null)
        }
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [slot, config])
  if (!section) return null
  const links = section.links.flatMap((link) => {
    const href = safeExternalHref(link.href)
    return href && link.label ? [{ ...link, href }] : []
  })
  if (links.length === 0) return null
  return (
    <Section id="settings-links" title={section.title} lead={section.lead}>
      <ul className="grid gap-3">
        {links.map((link) => (
          <li key={link.href} className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Button asChild variant="outline">
              <a href={link.href} target="_blank" rel="noopener noreferrer">
                {link.label}
                <ExternalLink className="size-4" aria-hidden="true" />
                <span className="sr-only"> ({section.newTab})</span>
              </a>
            </Button>
            {link.help ? <span className="text-small text-(--color-text-sub)">{link.help}</span> : null}
          </li>
        ))}
      </ul>
    </Section>
  )
}
