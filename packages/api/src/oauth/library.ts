// `@cloudflare/workers-oauth-provider`（1.3.0 に完全に固定。MIT、Copyright (c) 2025 Cloudflare, Inc.。NOTICE）の読み込み口。
//
// ライブラリは workerd にしか無いモジュール（`cloudflare:workers`）を読む。本体のアプリ（app.ts）を読み込む
// bun のテストが、それで落ちないように、**使うときに初めて読み込む**（型は `import type` だけ）。Worker の束ね
// （wrangler）では、同じ束の中に入る。OAuth のテストは、`cloudflare:workers` を偽物に差し替えてから使う。

import type * as Library from '@cloudflare/workers-oauth-provider'

export type OAuthLibrary = typeof Library

let loading: Promise<OAuthLibrary> | null = null

export function oauthLibrary(): Promise<OAuthLibrary> {
  if (!loading) {
    loading = import('@cloudflare/workers-oauth-provider').catch((error: unknown) => {
      loading = null
      throw error
    })
  }
  return loading
}
