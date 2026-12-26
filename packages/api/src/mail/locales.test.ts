import { describe, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCALE_INFO, LOCALES, type Locale } from '@app/shared'
import { formatMailDate, mailLocaleOf, pageLocaleOf } from './locale'
import { MAIL_TEXTS, MAIL_TEXT_KEYS } from './locales'
import { parseMailSettingsChange } from './settings'
import { MAIL_TEMPLATES, type MailTemplate, renderMail } from './templates'

// メールの 10 の言語（SPEC_i18n_v01 4.5 M4・M6、8.5、9.2、9.4、S7）。
// api は web から import しない決まりなので、9.2 の検査は packages/web/src/i18n/checks.ts の、要る所だけを写した。

const ORIGIN = 'https://app.example.com'
const BETA = LOCALES.filter((l) => LOCALE_INFO[l].tier === 'beta')
const TEMPLATES = Object.keys(MAIL_TEMPLATES) as MailTemplate[]

// --- 9.2 の検査（web の checks.ts の写し。置き場所の印は `{name}` だけ。メールの文に数の形は無い） ---
const textHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12)
const UNSAFE_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
]
const hex4 = (n: number) => `\\u${n.toString(16).padStart(4, '0')}`
const UNSAFE = new RegExp(`[${UNSAFE_RANGES.map(([a, b]) => (a === b ? hex4(a) : `${hex4(a)}-${hex4(b)}`)).join('')}]`)
const URL_LIKE = /(https?:\/\/|www\.|javascript:)/gi
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

function checkMessage(key: string, text: string, english: string): string[] {
  const problems: string[] = []
  if (!text.trim()) problems.push(`${key}: empty`)
  if (UNSAFE.test(text)) problems.push(`${key}: control, direction or zero-width character`)
  if (/[{}]/.test(text.replace(/\{\w+\}/g, ''))) problems.push(`${key}: stray brace`)
  if (placeholders(text).join(',') !== placeholders(english).join(','))
    problems.push(`${key}: placeholders ${placeholders(text)} ≠ English ${placeholders(english)}`)
  for (const ch of ['<', '>']) if (text.includes(ch) && !english.includes(ch)) problems.push(`${key}: "${ch}"`)
  const englishUrls = new Set((english.match(URL_LIKE) ?? []).map((s) => s.toLowerCase()))
  for (const url of text.match(URL_LIKE) ?? [])
    if (!englishUrls.has(url.toLowerCase())) problems.push(`${key}: link-like "${url}"`)
  if ([...text].length > [...english].length * 3 + 20) problems.push(`${key}: longer than 3× English + 20`)
  return problems
}

describe('tables: all 10 languages, complete, safe, and not stale', () => {
  test('every language has every key (mail has no per-key English fallback)', () => {
    for (const locale of LOCALES) expect(Object.keys(MAIL_TEXTS[locale]).sort()).toEqual([...MAIL_TEXT_KEYS].sort())
  })

  test('the checker itself catches a link, a tag, a hidden character, a lost placeholder, and a long text', () => {
    expect(checkMessage('k', 'Open https://evil.example', 'Open')).toHaveLength(1)
    expect(checkMessage('k', '<b>x</b>', 'x')).toHaveLength(2)
    expect(checkMessage('k', `a${String.fromCharCode(0x202e)}b`, 'ab')).toHaveLength(1)
    expect(checkMessage('k', 'hello', 'hi {who}')).toHaveLength(1)
    expect(checkMessage('k', 'x'.repeat(30), 'ab')).toHaveLength(1)
    expect(checkMessage('k', 'javascript:alert(1)', 'go')).toHaveLength(1)
  })

  test('beta texts follow the 9.2 rules (Japanese is checked too)', () => {
    const problems: string[] = []
    for (const locale of [...BETA, 'ja' as Locale])
      for (const key of MAIL_TEXT_KEYS)
        problems.push(...checkMessage(`${locale}:${key}`, MAIL_TEXTS[locale][key], MAIL_TEXTS.en[key]))
    expect(problems).toEqual([])
  })

  test('_source.json has the hash of the English text each beta text was translated from (stale → fails)', () => {
    const sources = JSON.parse(readFileSync(join(import.meta.dir, 'locales/_source.json'), 'utf8')) as Record<
      string,
      Record<string, string>
    >
    expect(Object.keys(sources).sort()).toEqual([...BETA].sort())
    const stale: string[] = []
    for (const locale of BETA)
      for (const key of MAIL_TEXT_KEYS)
        if (sources[locale]?.[key] !== textHash(MAIL_TEXTS.en[key])) stale.push(`${locale}:${key}`)
    // 英語の文を変えたら、ベータの文を訳し直し、ここのハッシュを書き直す（SPEC 8.3・8.5）。
    expect(stale).toEqual([])
  })
})

describe('S7: user text never becomes HTML, in any language', () => {
  const HOSTILE_NAME = '<img src=x onerror=alert(1)>"\'&'
  const HOSTILE_TITLE = '</td><script>alert(1)</script>{who}'

  test('names and titles are escaped (or replaced), the HTML has the right lang, links are ours', () => {
    for (const locale of LOCALES)
      for (const template of TEMPLATES) {
        const m = renderMail({
          template,
          locale,
          actorName: HOSTILE_NAME,
          title: HOSTILE_TITLE,
          artifactKind: 'sheet',
          openUrl: `${ORIGIN}/t/1`,
          unsubscribeUrl: `${ORIGIN}/mail/unsubscribe?m=1&t=2&l=${locale}`,
        })
        expect(m.html).toContain(`<html lang="${locale}">`)
        expect(m.html).not.toContain('<img')
        expect(m.html).not.toContain('<script')
        expect(m.html).not.toContain('onerror=alert(1)>')
        // 題に入れた `{who}` は、もう一度替えない。
        if (MAIL_TEMPLATES[template].kind === 'notify') expect(m.text).toContain('{who}')
        // 招待は題を入れない。
        if (MAIL_TEMPLATES[template].kind === 'invite') expect(m.text).not.toContain('script')
        for (const href of m.html.matchAll(/href="([^"]*)"/g)) expect(href[1]?.startsWith(`${ORIGIN}/`)).toBe(true)
        expect(m.subject).not.toMatch(/[\r\n]/)
        expect(m.text).toContain(`${ORIGIN}/t/1`)
      }
  })

  test('a name that looks like a link is replaced by the fixed word in every language', () => {
    for (const locale of LOCALES) {
      const m = renderMail({
        template: 'invite.org',
        locale,
        actorName: 'Free money at evil.com',
        openUrl: `${ORIGIN}/invite`,
        unsubscribeUrl: `${ORIGIN}/mail/unsubscribe?m=1&t=2`,
      })
      expect(m.text).not.toContain('evil')
      expect(m.subject).toContain(MAIL_TEXTS[locale].someone.split(' ')[0] as string)
    }
  })

  test('each language uses its own words (kind, agent) and leaves no placeholder unfilled', () => {
    for (const locale of LOCALES) {
      const w = MAIL_TEXTS[locale]
      const invite = renderMail({
        template: 'invite.artifact',
        locale,
        actorName: 'Ana',
        artifactKind: 'doc',
        openUrl: `${ORIGIN}/invite`,
        unsubscribeUrl: `${ORIGIN}/u`,
      })
      expect(invite.subject).toContain(w['kind.doc'])
      expect(invite.subject).toContain('Ana')
      const agent = renderMail({
        template: 'notify.approval',
        locale,
        actorName: null,
        actorIsAgent: true,
        title: 'Plan',
        openUrl: `${ORIGIN}/d/1`,
        unsubscribeUrl: `${ORIGIN}/u`,
      })
      expect(agent.text).toContain(w.agent)
      expect(agent.text).toContain('Plan')
      for (const m of [invite, agent]) expect(`${m.subject}${m.text}`).not.toMatch(/\{\w+\}/)
    }
  })
})

describe('M3: invitations add one English line when the language is not English', () => {
  test('not English → the English line (who, open link); English → no extra line', () => {
    for (const locale of LOCALES) {
      const m = renderMail({
        template: 'invite.artifact',
        locale,
        actorName: 'Ana',
        artifactKind: 'board',
        openUrl: `${ORIGIN}/invite#abc`,
        unsubscribeUrl: `${ORIGIN}/u`,
      })
      const line = 'Ana shared a board with you. Open: https://app.example.com/invite#abc'
      if (locale === 'en') {
        expect(m.text).not.toContain(line)
        expect(m.html).not.toContain('<td lang="en"')
      } else {
        expect(m.text).toContain(line)
        expect(m.html).toContain('<td lang="en"')
        expect(m.html).toContain('Ana shared a board with you.')
      }
    }
    // 通知には付けない。
    const notice = renderMail({
      template: 'notify.comment',
      locale: 'ja',
      actorName: 'Ana',
      title: 'T',
      openUrl: `${ORIGIN}/d/1`,
      unsubscribeUrl: `${ORIGIN}/u`,
    })
    expect(notice.text).not.toContain('commented')
  })
})

describe('language values (M1, M2, M6, 9.4)', () => {
  test('missing → English; unknown → English with one log line (the value is not logged)', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(mailLocaleOf(undefined, 'x')).toBe('en')
      expect(mailLocaleOf(null, 'x')).toBe('en')
      expect(warn).not.toHaveBeenCalled()
      expect(mailLocaleOf('zh-Hant', 'x')).toBe('zh-Hant')
      expect(mailLocaleOf('xx-secret', 'deliver')).toBe('en')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).not.toContain('xx-secret')
    } finally {
      warn.mockRestore()
    }
    expect(pageLocaleOf('ko')).toBe('ko')
    expect(pageLocaleOf('<script>')).toBe('en')
    expect(pageLocaleOf(undefined)).toBe('en')
  })

  test('the settings endpoint body accepts the 10 languages and refuses others', () => {
    for (const locale of LOCALES) expect(parseMailSettingsChange({ locale })).toEqual({ locale })
    for (const bad of ['xx', 'EN', 'zh', 'pt', 1, null])
      expect(typeof parseMailSettingsChange({ locale: bad })).toBe('string')
  })

  test('dates go through Intl with the mail language', () => {
    const at = Date.UTC(2026, 10, 28, 12)
    const seen = new Set<string>()
    for (const locale of LOCALES) {
      const text = formatMailDate(at, locale)
      expect(text).toMatch(/2026/)
      seen.add(text)
    }
    expect(formatMailDate(at, 'en')).toBe('November 28, 2026')
    expect(formatMailDate(at, 'ja')).toBe('2026年11月28日')
    expect(seen.size).toBeGreaterThan(5)
  })
})
