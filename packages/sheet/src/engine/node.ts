// bun・Node で IronCalc を読み込む（テストと手元の道具用）。workerd と画面は、組み立て済みの Module を `initEngine` に渡す。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { initEngine } from './index'

const require = createRequire(import.meta.url)

/** 入っている IronCalc の wasm の置き場。 */
export function wasmPath(): string {
  return require.resolve('@ironcalc/wasm/wasm_bg.wasm')
}

/** 入っている IronCalc の package.json の置き場。 */
export function ironcalcPackageDir(): string {
  return wasmPath().replace(/[\\/]wasm_bg\.wasm$/, '')
}

export function initEngineFromNode(): void {
  initEngine(readFileSync(wasmPath()))
}
