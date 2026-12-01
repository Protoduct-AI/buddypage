import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin, type PluginOption } from 'vite'
// この設定は Node が読む。ワークスペースの TypeScript（@app/shared）は、名前ではなく道で読み込む
// （道で書くと、Vite が設定と一緒に束ねる。名前で書くと、Node が TypeScript をそのまま読もうとして失敗する）。
import { PRODUCT } from '../shared/src/product'
import { type CspExtras, buildHeadersFile, parseContentOrigin } from '../shared/src/security-headers'
import { DEFAULT_THEME } from './src/tokens/theme'

// Plain Vite SPA (no @cloudflare/vite-plugin — it forces SSR, which we don't want).
// Build output (dist/) is served by the main worker via its `assets` config.
// Dev: proxy /api to the local main worker (wrangler dev on :8787).

/** index.html の %APP_NAME% と %APP_THEME% を、1か所の設定の値に置き換える。 */
function appHtml(): Plugin {
  return {
    name: 'app-html',
    transformIndexHtml: (html) => html.replaceAll('%APP_NAME%', PRODUCT.name).replaceAll('%APP_THEME%', DEFAULT_THEME),
  }
}

/** 静的ファイル用の安全のヘッダー（`_headers`）を、@app/shared の定義から作って dist に置く。
 *  配置ごとに足す先（例: クラウド版のログインの提供元）は、ビルドのときの環境変数 CSP_EXTRAS（JSON）で渡す。 */
function securityHeadersFile(): Plugin {
  return {
    name: 'app-security-headers',
    apply: 'build',
    generateBundle() {
      const extras = JSON.parse(process.env.CSP_EXTRAS ?? '{}') as CspExtras
      // 中身のオリジン（T2b-12）。本体の Worker の CONTENT_ORIGIN と同じ値を渡す（違うと、殻を静的ファイルから開いたときだけ
      // 図が描けない）。形が違えば、ビルドを止める（黙って枠を出せない殻にしない）。
      // 本体のオリジン（PUBLIC_ORIGIN。本体の Worker の vars と同じ値）と比べ、同じなら止める（frame-src が本体のオリジンに
      // なると、外した 'self' と同じ形に戻るため。v07 4.2・4.4 の9）。本体のオリジンが無いビルドでは、CONTENT_ORIGIN を使わせない。
      const raw = process.env.CONTENT_ORIGIN
      const appOrigin = process.env.PUBLIC_ORIGIN
      if (raw && !appOrigin) throw new Error('CONTENT_ORIGIN needs PUBLIC_ORIGIN (the app origin) at build time')
      const contentOrigin = raw ? parseContentOrigin(raw, appOrigin) : null
      if (raw && !contentOrigin)
        throw new Error(`CONTENT_ORIGIN is not a valid content origin, or is the app origin: ${raw}`)
      this.emitFile({ type: 'asset', fileName: '_headers', source: buildHeadersFile(extras, contentOrigin) })
    },
  }
}

export default defineConfig({
  // react() and @tailwindcss/vite resolve against slightly different vite type
  // identities under bun's hoisting; the cast keeps tsc happy (runtime is fine).
  plugins: [react(), tailwindcss(), appHtml(), securityHeadersFile()] as unknown as PluginOption[],
  resolve: {
    // ESM-safe alias (no __dirname in a type:module config).
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        // ボードの描く部品（Excalidraw 本体を含む、ボードの画面と公開リンクのボードが分け合う束）に、分かる名前を付ける
        // （T3a-5。束の大きさを報告で追うため。中身の分け方は変えない）。
        chunkFileNames: (chunk) =>
          chunk.moduleIds.some((id) => /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]index\.js$/.test(id))
            ? 'assets/excalidraw-[hash].js'
            : 'assets/[name]-[hash].js',
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      // ws: the room socket upgrades under /api; without this the upgrade is answered by vite itself.
      '/api': { target: 'http://localhost:8787', changeOrigin: true, ws: true },
      '/oauth': { target: 'http://localhost:8787', changeOrigin: true },
      '/mcp': { target: 'http://localhost:8787', changeOrigin: true },
    },
  },
})
