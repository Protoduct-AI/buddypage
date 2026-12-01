// Mermaid の束。runner が Mermaid の形のときだけ読む（大きいため）。
// ELK の配置は入れない（build.ts が、Mermaid の ELK の塊を、エラーを出すだけの部品に差し替える。SPEC v07 4.8 の P6）。
import mermaid from 'mermaid'

;(globalThis as Record<string, unknown>).__bp_mermaid = mermaid
