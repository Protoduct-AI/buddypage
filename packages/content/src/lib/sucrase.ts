// Sucrase の束（JSX・TypeScript・import を、枠の中で変換する）。runner が React の形のときだけ読む。
import { transform } from 'sucrase'

;(globalThis as Record<string, unknown>).__bp_sucrase = { transform }
