// 画面（Vite）が IronCalc の wasm を自分の所の静的ファイルとして配るための入口（TS-4）。
// S12: `@ironcalc/wasm` を持つのは packages/sheet だけ。画面は、これを読む（Vite が wasm を写して、URL を返す）。
// 計算の Web Worker（packages/web/src/sheet/calc/calc.worker.ts）だけが読む。部屋と本体の Worker は読まない。
import url from '@ironcalc/wasm/wasm_bg.wasm?url'

export default url
