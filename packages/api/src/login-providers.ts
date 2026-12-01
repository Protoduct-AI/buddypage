// ログインの出どころの値（データの値。`users.login_provider`・`oauth_consents.login_provider` の CHECK と同じ並び）。
// `'access'` は本体（Cloudflare Access）。もう1つは、差し込み口（slots.ts）で入るクラウド版のログインの値。
// 当てた移行は変えないので、値はここに残す（SPEC v08 の X1。scripts/oss-boundary.ts の許す一覧）。
// 何も読み込まない（workerd の上のテストも、このファイルを読む）。

export const LOGIN_PROVIDERS = ['access', 'clerk'] as const

/** ログインの提供元。1つの配置では片方だけ（LOGIN_PROVIDER）。 */
export type LoginProvider = (typeof LOGIN_PROVIDERS)[number]

/** 保存された値が、ログインの出どころの値か。 */
export const isLoginProvider = (value: unknown): value is LoginProvider =>
  typeof value === 'string' && (LOGIN_PROVIDERS as readonly string[]).includes(value)
