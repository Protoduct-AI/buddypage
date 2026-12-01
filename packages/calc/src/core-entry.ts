// scripts/build-core.ts が包む入口。包みの関数の中の `__calcCoreOut` に、この呼び出しの中身を渡す（グローバルに置かない）。
import { core, setMemory } from './core'

declare const __calcCoreOut: (c: typeof core, setMem: typeof setMemory) => void
__calcCoreOut(core, setMemory)
