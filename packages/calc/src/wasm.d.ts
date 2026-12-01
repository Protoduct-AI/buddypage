// wrangler は .wasm の読み込みを、組み立て済みの WebAssembly.Module にする（既定の決まり CompiledWasm）。
declare module '*.wasm' {
  const module: WebAssembly.Module
  export default module
}
