// Vite の `?url`（静的ファイルの URL を返す読み込み）の型。wasm-url.ts だけが使う。
declare module '*?url' {
  const url: string
  export default url
}
