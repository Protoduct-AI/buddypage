// 画面の言語を、メールの言語としてサーバーに伝える（SPEC_i18n_v01 4.5 M2、5章「端末の保存」、9.4）。
//
// - 人ごと・端末ごとに、言語が変わったときだけ1回送る（`PUT /api/notifications/mail` に `{ "locale": … }`）。送れたら、
//   「サーバーに伝えた人と言語」の印（`<利用者の ID>:<言語>`）を localStorage に残す。印と今の人・言語が同じなら、何もしない。
//   同じ端末で別の人がログインしても、その人の分を送る（TI-5 のレビュー (a)）。だれかは、`GET /api/me` を読んだ所が渡す（ここでは読まない。ログインの無い画面で余計に頼まないため）。
// - 送る言語は、今の画面の言語（getLocale。M2）。
// - 失敗しても何も出さない（印を残さないので、次の起動でもう一度）。
// - 公開リンクの画面（`/s`、`/s/…`）はログインの無い人が開くので、送らない。
import { storageKey } from '@app/shared'
import { getLocale, type Locale } from '@/i18n'
import { api } from './api'

export const TOLD_KEY = storageKey('locale-told')

const isPublicPath = (path: string) => path === '/s' || path.startsWith('/s/')

export async function tellMailLocale(
  deps: {
    locale?: Locale
    path?: string
    /** 今ログインしている人の ID。`GET /api/me` を読んだ所（左のメニュー・外枠の上の帯）が渡す。 */
    me?: () => Promise<string | undefined>
    put?: (body: { locale: Locale }) => Promise<unknown>
    storage?: Pick<Storage, 'getItem' | 'setItem'>
  } = {},
): Promise<boolean> {
  try {
    const path = deps.path ?? window.location.pathname
    if (isPublicPath(path)) return false
    const storage = deps.storage ?? localStorage
    const locale = deps.locale ?? getLocale()
    const userId = await deps.me?.()
    if (!userId) return false
    const told = `${userId}:${locale}`
    if (storage.getItem(TOLD_KEY) === told) return false
    const put = deps.put ?? ((body) => api.put('/api/notifications/mail', body))
    await put({ locale })
    storage.setItem(TOLD_KEY, told)
    return true
  } catch {
    // 送れない・保存が使えない: 何も出さない。次の起動でもう一度。
    return false
  }
}
