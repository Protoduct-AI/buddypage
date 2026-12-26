// 同意の画面（T1-8a1。SPEC 4.1・7.3）。見た目 C の見本（共有のメニュー U-C_10 の、白い札・行・黒い主ボタン）に合わせる。
//
// 決まり:
// - クライアントが言ってきた名前・ホストは、**文字として**出す（HTML として出さない。サーバーで無害にもしてある）。
// - 出すもの: クライアントの名前（確かめたドメインがあれば、それも）、許可を送る先のホスト、権限、ログイン中の人。
// - 「読む」は外せない（`/mcp` は、読む権限の無い券を通さない）。印を消せない形にし、隠した欄で送る。
// - 「共有を変える」（sharing:write。外の人への共有）は、頼まれても既定で印なし。人が印を付けたときだけ送る
//   （2026-12-06。サーバーは送られた範囲だけを許す）。ほかの範囲は既定で印あり。
// - フォームは、ふつうの POST（`/oauth/authorize`）。サーバーが、許可ならクライアントへ、断りならクライアントへ
//   `access_denied` を付けて、送り返す。

import type { OAuthScope } from '@app/shared'
import { LanguageFooter } from '@/components/language-footer'
import { Button } from '@/components/ui/button'
import { type MessageKey, t } from '@/i18n'
import { login } from '@/lib/login'
import type { ConsentView } from './view'

const READ: OAuthScope = 'artifacts:read'
const WRITE: OAuthScope = 'artifacts:write'
const SHARE: OAuthScope = 'sharing:write'

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main
      className="flex min-h-screen flex-col items-center justify-start bg-background px-4 pt-12 pb-4 sm:justify-center"
      data-slot="consent"
    >
      <section className="flex w-full max-w-md flex-col gap-6 rounded-(--radius-card) bg-card p-8 shadow-(--shadow-card)">
        {children}
      </section>
      <LanguageFooter className="mt-4" />
    </main>
  )
}

function Message({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <Frame>
      <h1 className="font-display text-h2">{title}</h1>
      <p className="text-body text-muted-foreground">{body}</p>
      {action}
    </Frame>
  )
}

// 「ログインする」の行き先は、配置のログインの提供元が決める（lib/login.ts。Access はこの道を守ってログインの画面を
// 出し、差し込んだログインは、そのログインの画面へ）。終わったら、この画面へ戻る。
const signInHere = () => {
  login.signIn().catch(() => window.location.reload())
}

export function ConsentScreen({ view, onSignIn = signInHere }: { view: ConsentView | null; onSignIn?: () => void }) {
  if (!view) return <Message title={t('consent.error.title')} body={t('consent.error.missing')} />
  if (view.kind === 'signin') {
    return (
      <Message
        title={t('consent.signin.title')}
        body={t('consent.signin.body')}
        action={
          <Button type="button" size="lg" className="self-start" onClick={onSignIn}>
            {t('consent.signin.action')}
          </Button>
        }
      />
    )
  }
  if (view.kind === 'error') {
    // 登録の上限（TU-6）は、起動の画面と同じ文（lib/startup.ts）。
    if (view.code === 'signup_limited') {
      return <Message title={t('app.signupLimited.title')} body={t('app.signupLimited.body')} />
    }
    return <Message title={t('consent.error.title')} body={t(`consent.error.${view.code}` as MessageKey)} />
  }

  const who = view.person.name ?? view.person.email ?? ''
  const initial = [...who][0]?.toUpperCase() ?? '?'
  return (
    <Frame>
      <header className="flex flex-col gap-2">
        <h1 className="font-display text-h2 break-words">{t('consent.title', { client: view.client.name })}</h1>
        <p className="text-body text-muted-foreground">{t('consent.lead')}</p>
        {/* 許可は人に結びつき、組織には結びつかない（SPEC v03 7.3）。届く広さを、同意の前に言う。 */}
        <p className="text-body" data-slot="reach">
          {t('consent.reach')}
        </p>
        <p className="text-small text-muted-foreground" data-slot="client-origin">
          {view.client.domain ? t('consent.verified', { domain: view.client.domain }) : t('consent.unverified')}
        </p>
      </header>

      <div className="flex items-center gap-3 rounded-(--radius-row) bg-muted p-3" data-slot="person">
        <span
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-(--radius-full) bg-primary text-ui text-primary-foreground"
        >
          {initial}
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="text-caption text-muted-foreground">{t('consent.signedInAs')}</span>
          {view.person.name && <span className="truncate text-ui">{view.person.name}</span>}
          {view.person.email && <span className="truncate text-small text-muted-foreground">{view.person.email}</span>}
        </div>
      </div>

      <form method="post" action="/oauth/authorize" className="flex flex-col gap-6">
        <input type="hidden" name="handle" value={view.handle} />
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-2 text-small text-muted-foreground">{t('consent.scopesTitle')}</legend>
          {view.scopes.map((scope) => {
            const required = scope === READ
            return (
              <label
                key={scope}
                className="flex cursor-pointer items-start gap-3 rounded-(--radius-row) p-3 hover:bg-accent has-[:disabled]:cursor-default"
              >
                <input
                  type="checkbox"
                  name={required ? undefined : 'scope'}
                  value={scope}
                  defaultChecked={scope !== SHARE}
                  disabled={required}
                  className="mt-1 size-4 shrink-0 accent-primary"
                />
                {required && <input type="hidden" name="scope" value={scope} />}
                <span className="flex flex-col">
                  <span className="text-ui">
                    {t(`consent.scope.${scope}` as MessageKey)}
                    {required && (
                      <span className="ml-2 text-caption text-muted-foreground">{t('consent.required')}</span>
                    )}
                  </span>
                  <span className="text-small text-muted-foreground">
                    {t(`consent.scope.${scope}.detail` as MessageKey)}
                  </span>
                  {/* 本文を書ける範囲の注意（T2b-2。SPEC v05 3章「送られた対応の権限の読み方」、v06 T2b-2 の (2)）。 */}
                  {scope === WRITE && (
                    <span
                      className="mt-2 rounded-(--radius-box) bg-(--color-warn-wash) p-3 text-small"
                      role="note"
                      data-slot="write-warning"
                    >
                      {t('consent.scope.artifacts:write.warning')}
                    </span>
                  )}
                </span>
              </label>
            )
          })}
        </fieldset>

        <div className="flex flex-col gap-2">
          <p className="text-small text-muted-foreground break-words" data-slot="redirect">
            {t('consent.sendTo', { host: view.redirectHost })}
          </p>
          {view.redirectIsLoopback && (
            <p className="rounded-(--radius-box) bg-(--color-warn-wash) p-3 text-small" role="note">
              {t('consent.loopback')}
            </p>
          )}
        </div>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="submit" name="decision" value="deny" variant="outline" size="lg">
            {t('consent.deny')}
          </Button>
          <Button type="submit" name="decision" value="approve" size="lg">
            {t('consent.approve')}
          </Button>
        </div>
      </form>
      <p className="text-caption text-muted-foreground">{t('consent.revokeLater')}</p>
    </Frame>
  )
}
