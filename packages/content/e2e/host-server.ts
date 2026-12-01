// ブラウザーのテストの、作り物の本体（TP-1）。本物の手元のサーバーにする（Chromium は、route で返した殻から手元の
// 番地の枠を読むのを、ローカルネットワークの確かめで止めるため）。2つの番号で立てる:
//   APP_PORT:   本体役。殻の CSP の frame-src は中身のオリジン1つだけ（'self' なし。SPEC v07 4.2・P5）。
//   OTHER_PORT: ほかのサイト役（runner の frame-ancestors に無い）。CSP なし。
// どの道にも、同じ空の殻を返す（テストの中身は page.evaluate で入れる）。
const content = process.env.CONTENT_ORIGIN ?? ''
const appPort = Number(process.env.APP_PORT)
const otherPort = Number(process.env.OTHER_PORT)
if (!content || !appPort || !otherPort)
  throw new Error('host-server: CONTENT_ORIGIN, APP_PORT and OTHER_PORT are required')

const shell = (title: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body></body>`
// `?widen=<オリジン>`（TP-5 の対照だけ）: 殻の frame-src に、そのオリジンを1つ足す（v07 4.4 の 4。「本体の frame-src を
// 広げると、枠ごとの移動が外へ届く」ことを見るため）。足せるのは http の手元の番地だけ（ほかは足さない）。
const widenOf = (url: string) => {
  const w = new URL(url).searchParams.get('widen') ?? ''
  return /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(w) ? ` ${w}` : ''
}
Bun.serve({
  port: appPort,
  hostname: '127.0.0.1',
  fetch: (req) =>
    new Response(shell('host'), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; frame-src ${content}${widenOf(req.url)}; script-src 'none'; style-src 'unsafe-inline'`,
      },
    }),
})
Bun.serve({
  port: otherPort,
  hostname: '127.0.0.1',
  fetch: () => new Response(shell('other'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
})
console.log(`host-server: app ${appPort}, other ${otherPort}`)
