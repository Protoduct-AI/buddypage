// 言語の一覧（SPEC_i18n_v01 の 4.1）。画面・メール・LP・CLI・手引きの検査が、ここから読む。
// 言語を足すときは、この表に1行と、その場所の辞書（画面なら packages/web/src/i18n/locales/<印>/）を足す。
// 左から右に書く言語だけ（右から左の言語は 1版では入れない。3.2）。
// 4.1 の表の、申し込みの画面の言語の列は、課金の名前を OSS の側に置かない決まり（scripts/oss-boundary.ts）により、クラウド版の中に置く（TI-6）。

export const LOCALES = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'es', 'fr', 'de', 'pt-BR', 'id'] as const
export type Locale = (typeof LOCALES)[number]

/** 正本級（日本語・英語）か、ベータ（AI の訳。人は確かめていない）か。 */
export type LocaleTier = 'primary' | 'beta'

export interface LocaleInfo {
  /** BCP 47 の印。`<html lang>` に入れる値。 */
  code: Locale
  /** その言語で書いた、その言語の名前（言語のメニューに出す）。 */
  nativeName: string
  tier: LocaleTier
  /** LP の道（`/` は日本語）。 */
  landingPath: string
  /** Open Graph の `og:locale`（`言語_地域`）。 */
  ogLocale: string
  /** ボードの部品（Excalidraw）に渡す言語の印。 */
  excalidraw: string
}

export const LOCALE_INFO: Readonly<Record<Locale, LocaleInfo>> = {
  ja: {
    code: 'ja',
    nativeName: '日本語',
    tier: 'primary',
    landingPath: '/',
    ogLocale: 'ja_JP',
    excalidraw: 'ja-JP',
  },
  en: {
    code: 'en',
    nativeName: 'English',
    tier: 'primary',
    landingPath: '/en/',
    ogLocale: 'en_US',
    excalidraw: 'en',
  },
  'zh-Hans': {
    code: 'zh-Hans',
    nativeName: '简体中文',
    tier: 'beta',
    landingPath: '/zh-hans/',
    ogLocale: 'zh_CN',
    excalidraw: 'zh-CN',
  },
  'zh-Hant': {
    code: 'zh-Hant',
    nativeName: '繁體中文',
    tier: 'beta',
    landingPath: '/zh-hant/',
    ogLocale: 'zh_TW',
    excalidraw: 'zh-TW',
  },
  ko: {
    code: 'ko',
    nativeName: '한국어',
    tier: 'beta',
    landingPath: '/ko/',
    ogLocale: 'ko_KR',
    excalidraw: 'ko-KR',
  },
  es: {
    code: 'es',
    nativeName: 'Español',
    tier: 'beta',
    landingPath: '/es/',
    ogLocale: 'es_ES',
    excalidraw: 'es-ES',
  },
  fr: {
    code: 'fr',
    nativeName: 'Français',
    tier: 'beta',
    landingPath: '/fr/',
    ogLocale: 'fr_FR',
    excalidraw: 'fr-FR',
  },
  de: {
    code: 'de',
    nativeName: 'Deutsch',
    tier: 'beta',
    landingPath: '/de/',
    ogLocale: 'de_DE',
    excalidraw: 'de-DE',
  },
  'pt-BR': {
    code: 'pt-BR',
    nativeName: 'Português (Brasil)',
    tier: 'beta',
    landingPath: '/pt-br/',
    ogLocale: 'pt_BR',
    excalidraw: 'pt-BR',
  },
  id: {
    code: 'id',
    nativeName: 'Bahasa Indonesia',
    tier: 'beta',
    landingPath: '/id/',
    ogLocale: 'id_ID',
    excalidraw: 'id-ID',
  },
}

/** 英語の利用者がいちばん多いと見て、どれにも当たらないときは英語（4.2 A1 (3)）。 */
export const FALLBACK_LOCALE: Locale = 'en'

export const isLocale = (value: unknown): value is Locale => (LOCALES as readonly unknown[]).includes(value)

/**
 * ブラウザーなどの言語の印（`zh-TW`、`pt-PT`、`en-GB` …）を、一覧の言語に当てる（4.2 A2）。当たらなければ null。
 * ポルトガルの人にも、ブラジルの訳を出す。台湾・香港・マカオと `zh-Hant*` は繁体字、ほかの中国語は簡体字。
 */
export function matchLocale(tag: string): Locale | null {
  const lower = tag.trim().toLowerCase().replace(/_/g, '-')
  if (!lower) return null
  const [lang, ...rest] = lower.split('-')
  switch (lang) {
    case 'ja':
    case 'en':
    case 'ko':
    case 'es':
    case 'fr':
    case 'de':
    case 'id':
      return lang
    case 'in': // インドネシア語の古い印
      return 'id'
    case 'pt':
      return 'pt-BR'
    case 'zh': {
      // はっきり書いた字の印（Hans・Hant）が、地域の印より先。
      if (rest.includes('hant')) return 'zh-Hant'
      if (rest.includes('hans')) return 'zh-Hans'
      if (rest.some((part) => part === 'tw' || part === 'hk' || part === 'mo')) return 'zh-Hant'
      return 'zh-Hans'
    }
    default:
      return null
  }
}

/** 言語の並び（`navigator.languages`、`Accept-Language` の順）を頭から見て、`available` の中で最初に当たったもの。 */
export function pickLocale(tags: readonly string[], available: readonly Locale[] = LOCALES): Locale | null {
  for (const tag of tags) {
    const hit = matchLocale(tag)
    if (hit && available.includes(hit)) return hit
  }
  return null
}

/**
 * `Accept-Language` の値を、重みの高い順の印の並びにする（`*` と重み 0 は落とす）。読むだけで、どこにも残さない。
 * 壊れた値は、読める所だけ読む。
 */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return []
  const items: { tag: string; q: number; i: number }[] = []
  header
    .split(',')
    .slice(0, 32)
    .forEach((part, i) => {
      const [rawTag, ...params] = part.trim().split(';')
      const tag = (rawTag ?? '').trim()
      if (!tag || tag === '*' || !/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(tag)) return
      let q = 1
      for (const param of params) {
        const m = param.trim().match(/^q=([0-9.]+)$/)
        if (m) q = Number(m[1])
      }
      if (!(q > 0)) return
      items.push({ tag, q, i })
    })
  return items.sort((a, b) => b.q - a.q || a.i - b.i).map((item) => item.tag)
}

/** 規約・プライバシーポリシーなどの正本の言語（4.4 G1）。ほかの言語は参考訳。 */
export const TERMS_SOURCE_LOCALE: Locale = 'ja'

/** 訳の誤りを知らせる所（GitHub の Issue のひな形。4.2 A3、4.7）。 */
export const TRANSLATION_ISSUE_URL = 'https://github.com/Protoduct-AI/buddypage/issues/new?template=translation.yml'
