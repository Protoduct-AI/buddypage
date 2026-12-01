// S12: 版をそろえる。IronCalc の版の固定、wasm の hash、wasm が JS から借りる関数の一覧、持つのはこのパッケージだけ、
// `@app/sheet` の入口は IronCalc を読まない（S2）、NOTICE に IronCalc の THIRD-PARTY-NOTICES が載っている。
import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ironcalcPackageDir, wasmPath } from '../src/engine/node'
import {
  IRONCALC_VERSION,
  IRONCALC_WASM_SHA256,
  SHEET_RULES,
  SHEET_RULES_ENGINE,
  SHEET_RULES_TARGET,
  sheetRulesStamp,
} from '../src/version'

const PKG_DIR = resolve(import.meta.dir, '..')
const ROOT = resolve(PKG_DIR, '..', '..')

/**
 * IronCalc 0.9.1 の wasm が JS から借りる関数（53）。名前の後ろの hash は wasm-bindgen が付けるもの。
 * **これが変わったら、版を上げたということ。** 新しく借りる関数に、通信（fetch・XMLHttpRequest・WebSocket など）や、
 * 時刻・乱数のほかに全員で値が違いうるもの（地域、画面の大きさなど）が無いかを読んでから、一覧を直す。
 */
const EXPECTED_IMPORTS = [
  './snippets/ironcalc_base-2500202885b2b58f/inline0.js:ic_tz_all',
  './wasm_bg.js:__wbg_Error_30c8987f7c2ed4e2',
  './wasm_bg.js:__wbg_Number_14af1003b8dd5ead',
  './wasm_bg.js:__wbg_String_8564e559799eccda',
  './wasm_bg.js:__wbg___wbindgen_bigint_get_as_i64_a2383202b9353e4c',
  './wasm_bg.js:__wbg___wbindgen_boolean_get_5b446f51afd21013',
  './wasm_bg.js:__wbg___wbindgen_debug_string_4687d8d8c2017d52',
  './wasm_bg.js:__wbg___wbindgen_in_92f62ee1427d9e49',
  './wasm_bg.js:__wbg___wbindgen_is_bigint_b123553bed3bb382',
  './wasm_bg.js:__wbg___wbindgen_is_function_1f9d30630b8b1d3d',
  './wasm_bg.js:__wbg___wbindgen_is_object_3c45d4f2dde4e749',
  './wasm_bg.js:__wbg___wbindgen_is_string_90b56bc79aad6f6c',
  './wasm_bg.js:__wbg___wbindgen_is_undefined_8865fb403f8fe9d8',
  './wasm_bg.js:__wbg___wbindgen_jsval_eq_02babf21faa37971',
  './wasm_bg.js:__wbg___wbindgen_jsval_loose_eq_677f21e468d6b461',
  './wasm_bg.js:__wbg___wbindgen_number_get_2e0e7dee9f701a71',
  './wasm_bg.js:__wbg___wbindgen_string_get_0380ccaa2f57f0d9',
  './wasm_bg.js:__wbg___wbindgen_throw_41e9ee4f547fc59a',
  './wasm_bg.js:__wbg_call_6137034ef55c9d0f',
  './wasm_bg.js:__wbg_done_b41a1d26cdb37fb6',
  './wasm_bg.js:__wbg_entries_fb6397112b1de25f',
  './wasm_bg.js:__wbg_get_658f6698067d9515',
  './wasm_bg.js:__wbg_get_6c896e0571ddae51',
  './wasm_bg.js:__wbg_get_unchecked_288889d017702237',
  './wasm_bg.js:__wbg_get_with_ref_key_6412cf3094599694',
  './wasm_bg.js:__wbg_ic_tz_parts_f3f361a1bfbc291f',
  './wasm_bg.js:__wbg_ic_tz_validate_0ae59f9591df766a',
  './wasm_bg.js:__wbg_instanceof_ArrayBuffer_a99f175873e5d9b8',
  './wasm_bg.js:__wbg_instanceof_Map_b2611749102d7ba3',
  './wasm_bg.js:__wbg_instanceof_Uint8Array_828cef2aaacafc31',
  './wasm_bg.js:__wbg_isArray_e15a2ff68ffdbef2',
  './wasm_bg.js:__wbg_isSafeInteger_717808ad6a54bd9e',
  './wasm_bg.js:__wbg_iterator_e3c31c892080e444',
  './wasm_bg.js:__wbg_length_7f3c00c40364105e',
  './wasm_bg.js:__wbg_length_d4bdea10311bd9cf',
  './wasm_bg.js:__wbg_new_1dbf7428bba60a42',
  './wasm_bg.js:__wbg_new_28744009d011f847',
  './wasm_bg.js:__wbg_new_617a8cdb8bb1130e',
  './wasm_bg.js:__wbg_new_ee2291f50781bf1d',
  './wasm_bg.js:__wbg_next_33784799010f1bbe',
  './wasm_bg.js:__wbg_next_f4aac29c42af995c',
  './wasm_bg.js:__wbg_now_aa4ccb83129e9e55',
  './wasm_bg.js:__wbg_prototypesetcall_bc27214492979395',
  './wasm_bg.js:__wbg_random_5a4cafd2f02395ff',
  './wasm_bg.js:__wbg_set_6ae97e73113c4f0b',
  './wasm_bg.js:__wbg_set_6be42768c690e380',
  './wasm_bg.js:__wbg_set_bea140a88be9b277',
  './wasm_bg.js:__wbg_value_f3c585ee8f5ba40c',
  './wasm_bg.js:__wbindgen_generic_0000000000000001',
  './wasm_bg.js:__wbindgen_generic_0000000000000002',
  './wasm_bg.js:__wbindgen_generic_0000000000000003',
  './wasm_bg.js:__wbindgen_generic_0000000000000004',
  './wasm_bg.js:__wbindgen_init_externref_table',
]

describe('IronCalc の版の固定（S12）', () => {
  test('package.json は版を固定して持つ（^ や ~ が無い）', () => {
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'))
    expect(pkg.dependencies['@ironcalc/wasm']).toBe(IRONCALC_VERSION)
  })

  test('入っている版が固定の版と同じ', () => {
    const installed = JSON.parse(readFileSync(join(ironcalcPackageDir(), 'package.json'), 'utf8'))
    expect(installed.version).toBe(IRONCALC_VERSION)
    expect(installed.license).toBe('MIT OR Apache-2.0')
  })

  test('wasm の SHA-256 が固定の値と同じ', () => {
    const hash = createHash('sha256').update(readFileSync(wasmPath())).digest('hex')
    expect(hash).toBe(IRONCALC_WASM_SHA256)
  })

  test('決まりの版は IronCalc の版を持つ。今の版の IronCalc は固定の版', () => {
    expect(SHEET_RULES_TARGET).toBe(SHEET_RULES.styles)
    expect(SHEET_RULES_ENGINE[SHEET_RULES_TARGET]).toBe(IRONCALC_VERSION)
    expect(sheetRulesStamp()).toEqual({ rules: 3, engine: '0.9.1' })
    // 版は足すだけ（古い版の IronCalc の版を書き換えない）。
    for (const v of Object.values(SHEET_RULES)) expect(typeof SHEET_RULES_ENGINE[v]).toBe('string')
  })

  test('wasm が JS から借りる関数の一覧が変わっていない（53）。通信の類が無い', () => {
    const mod = new WebAssembly.Module(readFileSync(wasmPath()))
    const imports = WebAssembly.Module.imports(mod)
    expect(imports.every((i) => i.kind === 'function')).toBe(true)
    const names = imports.map((i) => `${i.module}:${i.name}`).sort()
    expect(names).toEqual([...EXPECTED_IMPORTS].sort())
    expect(names.length).toBe(53)
    const net = /fetch|xhr|xmlhttp|websocket|socket|request|response|url|navigator|location|import|eval|worker/i
    expect(names.filter((n) => net.test(n.split(':')[1]))).toEqual([])
  })

  test('借りる関数の中身: 時刻は Date.now、乱数は Math.random だけを読む（差し替えが効く）', () => {
    const js = readFileSync(join(ironcalcPackageDir(), 'wasm.js'), 'utf8')
    const body = (name: string) => {
      const at = js.indexOf(`${name}: function`)
      expect(at).toBeGreaterThan(0)
      return js.slice(at, js.indexOf('},', at))
    }
    expect(body('__wbg_now_aa4ccb83129e9e55')).toContain('Date.now()')
    expect(body('__wbg_random_5a4cafd2f02395ff')).toContain('Math.random()')
    // 時間帯は Intl の表だけを使う（通信しない）。
    const snippet = readFileSync(
      join(ironcalcPackageDir(), 'snippets/ironcalc_base-2500202885b2b58f/inline0.js'),
      'utf8',
    )
    expect(snippet).not.toMatch(/fetch|XMLHttpRequest|WebSocket|import\(/)
  })
})

describe('IronCalc を持つのはこのパッケージだけ。入口は IronCalc を読まない（S2）', () => {
  test('ほかのパッケージの package.json に @ironcalc が無い', () => {
    const offenders: string[] = []
    const files = [
      join(ROOT, 'package.json'),
      ...readdirSync(join(ROOT, 'packages')).map((d) => join(ROOT, 'packages', d, 'package.json')),
    ]
    for (const f of files) {
      if (!existsSync(f) || dirname(f) === PKG_DIR) continue
      const text = readFileSync(f, 'utf8')
      if (text.includes('@ironcalc/')) offenders.push(f)
    }
    expect(offenders).toEqual([])
  })

  test('`@app/sheet` の入口から読むファイルに、IronCalc と engine/ が無い', () => {
    const seen = new Set<string>()
    const bad: string[] = []
    const walk = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
        const spec = m[1]
        if (spec.startsWith('@ironcalc') || spec.includes('engine')) bad.push(`${file} → ${spec}`)
        if (spec.startsWith('.')) {
          const base = resolve(dirname(file), spec)
          const next = [`${base}.ts`, join(base, 'index.ts')].find((p) => existsSync(p))
          if (next) walk(next)
        }
      }
    }
    walk(join(PKG_DIR, 'src', 'index.ts'))
    expect(bad).toEqual([])
    expect(seen.size).toBeGreaterThan(5)
  })
})

describe('NOTICE（ライセンス）', () => {
  test('NOTICE に IronCalc の THIRD-PARTY-NOTICES.md が、そのまま載っている', () => {
    const notice = readFileSync(join(ROOT, 'NOTICE'), 'utf8')
    const third = readFileSync(join(ironcalcPackageDir(), 'THIRD-PARTY-NOTICES.md'), 'utf8')
    expect(notice).toContain('@ironcalc/wasm 0.9.1')
    expect(notice.includes(third.trim())).toBe(true)
  })
})
