// 規約などへの同意の画面（TK-6。規約などの下書き v01 の K5・K7・K8・K10）。
//
// 起動（lib/startup.ts）で、ログイン済みの人に `GET /api/terms` を1回読み、まだ同意していない文があれば、殻を描かずに
// この画面を出す。同意したら、殻を描く（道は変えないので、招待のリンクから来た人は、そのまま招待の受け取りへ進む。K8）。
//
// - 文は「{文の名前}を読み、同意します」。チェックは初めから入れない。入れるまで「同意して進む」は押せない（K5）。
// - 同意しない人は、ログアウトだけできる（K5）。
// - 版が上がったとき（`updated`）は、変わった所のまとめを出す（K7）。
// - 日本語の画面は今のまま（正本の題と「変わった所」）。ほかの言語の画面では、題と「変わった所」を英語の参考訳から出し、
//   「英語は参考訳で、日本語が正本です」と、両方へのリンクを出す（i18n の仕様 4.2 A10）。参考訳の無い文は、正本の題と
//   「文は日本語だけです」の1行。記録する版は、どの画面でも正本（日本語）の版。
// - サーバーの答えは形を確かめ直す。文字は textContent だけで出す（HTML として読ませない）。リンクは同じオリジンの道だけ。
// - React が動かない場合も出せるように、起動の失敗の画面（startup.ts）と同じく素の DOM で描く。

import { buttonVariants } from '@/components/ui/button'
import { TERMS_SOURCE_LOCALE as TERMS_LOCALE } from '@app/shared'
import { getLocale, t } from '@/i18n'
import { languageFooter } from './language-footer'

export const TERMS_GATE_ID = 'terms-gate'

/** 英語の参考訳（A10）。 */
export interface TermsReference {
  title: string
  url: string
  changes: string | null
}

export interface TermsDocument {
  kind: string
  title: string
  /** 正本の版（記録するのはいつもこれ）。 */
  version: string
  url: string
  changes: string | null
  /** 英語の参考訳。無ければ null。 */
  reference: TermsReference | null
  state: 'first' | 'updated'
}

/** まだ同意していない文がある（殻を描かずに、同意の画面を出す）。 */
export class TermsRequiredError extends Error {
  constructor(readonly pending: TermsDocument[]) {
    super('terms agreement required')
    this.name = 'TermsRequiredError'
  }
}

const KIND_RE = /^[a-z][a-z0-9_-]{0,31}$/
const VERSION_RE = /^\d{4}-\d{2}-\d{2}$/
const URL_RE = /^\/legal\/[a-z0-9][a-z0-9-]{0,63}$/
const REFERENCE_URL_RE = /^\/legal\/en\/[a-z0-9][a-z0-9-]{0,63}$/

/** 参考訳を読む。無ければ null、形が違えば false。 */
function parseReference(raw: unknown): TermsReference | null | false {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object') return false
  const r = raw as Record<string, unknown>
  if (typeof r.title !== 'string' || !r.title.trim() || r.title.length > 100) return false
  if (typeof r.url !== 'string' || !REFERENCE_URL_RE.test(r.url) || r.url.includes('..')) return false
  if (!(r.changes === null || r.changes === undefined || (typeof r.changes === 'string' && r.changes.length <= 500)))
    return false
  return { title: r.title, url: r.url, changes: typeof r.changes === 'string' ? r.changes : null }
}

/** `{ pending: [...] }` を読む。形が違えば null。 */
export function parsePending(body: unknown): TermsDocument[] | null {
  if (typeof body !== 'object' || body === null) return null
  const list = (body as { pending?: unknown }).pending
  if (!Array.isArray(list) || list.length > 8) return null
  const out: TermsDocument[] = []
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) return null
    const d = raw as Record<string, unknown>
    if (typeof d.kind !== 'string' || !KIND_RE.test(d.kind)) return null
    if (typeof d.title !== 'string' || !d.title.trim() || d.title.length > 100) return null
    if (typeof d.version !== 'string' || !VERSION_RE.test(d.version)) return null
    if (typeof d.url !== 'string' || !URL_RE.test(d.url) || d.url.includes('..')) return null
    if (!(d.changes === null || (typeof d.changes === 'string' && d.changes.length <= 500))) return null
    if (d.state !== 'first' && d.state !== 'updated') return null
    const reference = parseReference(d.reference)
    if (reference === false) return null
    out.push({
      kind: d.kind,
      title: d.title,
      version: d.version,
      url: d.url,
      changes: d.changes,
      reference,
      state: d.state,
    })
  }
  return out
}

/** 起動のときに読む。差し込みの無い配置（404）・読めない・つながらないときは空（各画面が案内を出す）。 */
export async function readPendingTerms(fetcher: typeof fetch = fetch): Promise<TermsDocument[]> {
  const res = await fetcher('/api/terms', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
  if (!res.ok) return []
  return parsePending(await res.json().catch(() => null)) ?? []
}

export type AcceptAnswer = { ok: true; pending: TermsDocument[] } | { ok: false; reason: 'outdated' | 'failed' }

/** 同意を送る。 */
export async function acceptTerms(docs: TermsDocument[], fetcher: typeof fetch = fetch): Promise<AcceptAnswer> {
  try {
    const res = await fetcher('/api/terms/accept', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ accepted: docs.map((d) => ({ kind: d.kind, version: d.version })) }),
    })
    if (res.status === 409) return { ok: false, reason: 'outdated' }
    if (!res.ok) return { ok: false, reason: 'failed' }
    const pending = parsePending(await res.json().catch(() => null))
    return pending ? { ok: true, pending } : { ok: false, reason: 'failed' }
  } catch {
    return { ok: false, reason: 'failed' }
  }
}

export interface TermsGateDeps {
  /** 同意を送る（テストが差し替える）。 */
  accept(docs: TermsDocument[]): Promise<AcceptAnswer>
  /** 今の版を読み直す（開いている間に版が上がったとき）。 */
  reload(): Promise<TermsDocument[]>
  /** ログアウト。 */
  signOut(): void
  /** 全部に同意した後（画面を外し、殻を描く）。 */
  done(): void
}

/** 画面に出す題と「変わった所」（日本語でない画面で、参考訳があればそちら。A10）。 */
export function shownTerms(d: TermsDocument): { title: string; changes: string | null; reference: boolean } {
  if (getLocale() !== TERMS_LOCALE && d.reference)
    return { title: d.reference.title, changes: d.reference.changes, reference: true }
  return { title: d.title, changes: d.changes, reference: false }
}

/** 文の名前をつないだ同意の文（「利用規約とプライバシーポリシーを読み、同意します」）。 */
export function agreeText(docs: TermsDocument[]): string {
  return t('app.terms.agree', { titles: docs.map((d) => shownTerms(d).title).join(t('app.terms.agree.join')) })
}

function newTabLink(doc: Document, href: string, text: string, className: string, lang?: string): HTMLAnchorElement {
  const link = doc.createElement('a')
  link.href = href
  link.target = '_blank'
  link.rel = 'noopener'
  link.className = className
  if (lang) link.hreflang = lang
  link.textContent = text
  const hint = doc.createElement('span')
  hint.className = 'sr-only'
  hint.textContent = t('app.terms.opensNewTab')
  link.append(hint)
  return link
}

/** 同意の画面を出す。`#root` は隠し、隣に置く（同意した後に外して戻す）。 */
export function showTermsGate(pending: TermsDocument[], deps: TermsGateDeps, doc: Document = document): void {
  doc.getElementById(TERMS_GATE_ID)?.remove()
  const root = doc.getElementById('root')
  if (root) root.hidden = true

  const main = doc.createElement('main')
  main.id = TERMS_GATE_ID
  main.className = 'flex min-h-screen flex-col items-center justify-center px-6 py-12'
  const box = doc.createElement('div')
  box.className = 'w-full max-w-120'

  const updated = pending.length > 0 && pending.every((d) => d.state === 'updated')
  const title = doc.createElement('h1')
  title.className = 'text-h2 outline-none'
  title.tabIndex = -1
  title.textContent = t(updated ? 'app.terms.title.updated' : 'app.terms.title.first')
  const body = doc.createElement('p')
  body.className = 'mt-3 text-muted-foreground'
  body.textContent = t(updated ? 'app.terms.body.updated' : 'app.terms.body.first')
  box.append(title, body)

  const list = doc.createElement('ul')
  list.className = 'mt-6 flex flex-col gap-3'
  let anyReference = false
  let anyJapaneseOnly = false
  for (const d of pending) {
    const shown = shownTerms(d)
    const item = doc.createElement('li')
    item.className = 'rounded-(--radius-card) bg-secondary px-5 py-4'
    const link = newTabLink(
      doc,
      shown.reference && d.reference ? d.reference.url : d.url,
      shown.title,
      'font-semibold underline underline-offset-4',
      shown.reference ? 'en' : undefined,
    )
    if (shown.reference) link.lang = 'en'
    const version = doc.createElement('p')
    version.className = 'mt-1 text-muted-foreground'
    // 版は正本の版（同意を記録する版。参考訳もこの版から訳したもの）。
    version.textContent = t('app.terms.version', { version: d.version })
    item.append(link, version)
    if (shown.reference) {
      anyReference = true
      // 正本（日本語）へのリンク（A10。両方へのリンク）。
      const original = doc.createElement('p')
      original.className = 'mt-1'
      original.append(newTabLink(doc, d.url, t('app.terms.original'), 'underline underline-offset-4', TERMS_LOCALE))
      item.append(original)
    } else if (getLocale() !== TERMS_LOCALE) anyJapaneseOnly = true
    if (d.state === 'updated' && shown.changes) {
      const changes = doc.createElement('p')
      changes.className = 'mt-2'
      changes.textContent = t('app.terms.changes', { changes: shown.changes })
      item.append(changes)
    }
    list.append(item)
  }
  box.append(list)

  // 正本は日本語。参考訳を出したら「英語は参考訳で、日本語が正本です」。参考訳の無い文があれば「日本語だけです」（A10）。
  for (const [shown, key] of [
    [anyReference, 'app.terms.referenceNote'],
    [anyJapaneseOnly, 'app.terms.japaneseOnly'],
  ] as const) {
    if (!shown) continue
    const note = doc.createElement('p')
    note.className = 'mt-3 text-muted-foreground'
    note.lang = getLocale()
    note.textContent = t(key)
    box.append(note)
  }

  const label = doc.createElement('label')
  label.className = 'mt-6 flex items-start gap-3'
  const check = doc.createElement('input')
  check.type = 'checkbox'
  check.id = 'terms-gate-agree'
  check.className = 'mt-1 size-5 shrink-0 accent-(--color-ai)'
  // 初めからは入れない（K5）。
  check.checked = false
  const labelText = doc.createElement('span')
  labelText.textContent = agreeText(pending)
  label.append(check, labelText)
  box.append(label)

  const error = doc.createElement('p')
  error.className = 'mt-3 text-destructive'
  error.setAttribute('role', 'alert')
  box.append(error)

  const actions = doc.createElement('div')
  actions.className = 'mt-6 flex flex-wrap gap-3'
  const accept = doc.createElement('button')
  accept.type = 'button'
  accept.className = buttonVariants({ size: 'big' })
  accept.textContent = t('app.terms.continue')
  accept.disabled = true
  const signOut = doc.createElement('button')
  signOut.type = 'button'
  signOut.className = buttonVariants({ size: 'big', variant: 'ghost' })
  signOut.textContent = t('app.terms.signOut')
  actions.append(accept, signOut)
  box.append(actions)

  check.addEventListener('change', () => {
    accept.disabled = !check.checked
  })
  signOut.addEventListener('click', () => deps.signOut())
  let busy = false
  accept.addEventListener('click', async () => {
    if (busy || !check.checked) return
    busy = true
    accept.disabled = true
    error.textContent = ''
    const answer = await deps.accept(pending)
    busy = false
    if (answer.ok && answer.pending.length === 0) {
      main.remove()
      if (root) root.hidden = false
      deps.done()
      return
    }
    if (answer.ok || answer.reason === 'outdated') {
      // 開いている間に版が上がった（または、まだ残る文がある）。今の版で描き直す。
      const next = answer.ok ? answer.pending : await deps.reload().catch(() => pending)
      showTermsGate(next, deps, doc)
      const again = doc.getElementById(TERMS_GATE_ID)?.querySelector('[role="alert"]')
      if (again) again.textContent = t('app.terms.outdated')
      return
    }
    error.textContent = t('app.terms.failed')
    accept.disabled = !check.checked
  })

  main.append(box, languageFooter(doc))
  doc.body.append(main)
  title.focus()
}
