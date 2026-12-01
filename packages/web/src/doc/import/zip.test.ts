// zip を上限つきで開く（T2b-11。SPEC v08 2a 章 X14）。見本は、テストの中でメモリーに作る（ディスクに書かない）。
import { describe, expect, test } from 'bun:test'
import { deflateSync, zipSync } from 'fflate'
import { readZip, ZipError } from './zip'

const LIMITS = { maxBytes: 50 * 1024 * 1024, maxEntries: 2_000 }
const enc = (s: string) => new TextEncoder().encode(s)

const problem = (fn: () => unknown) => {
  try {
    fn()
  } catch (err) {
    return err instanceof ZipError ? err.problem : `other: ${String(err)}`
  }
  return 'none'
}

/** 中央の目録を手で書く zip（同じ縮めた中身を、たくさんの項目が指す「重なりの zip 爆弾」を作るため）。 */
function overlappingBomb(entries: number, rawSize: number): Uint8Array {
  const data = deflateSync(new Uint8Array(rawSize))
  const name = (i: number) => enc(`f${i}`)
  const local = new Uint8Array(30 + 2 + data.length)
  const dv = new DataView(local.buffer)
  dv.setUint32(0, 0x04034b50, true)
  dv.setUint16(8, 8, true)
  dv.setUint32(18, data.length, true)
  dv.setUint32(22, rawSize, true)
  dv.setUint16(26, 2, true)
  local.set(enc('f0'), 30)
  local.set(data, 32)
  const cds: Uint8Array[] = []
  for (let i = 0; i < entries; i++) {
    const n = name(i)
    const cd = new Uint8Array(46 + n.length)
    const v = new DataView(cd.buffer)
    v.setUint32(0, 0x02014b50, true)
    v.setUint16(10, 8, true)
    v.setUint32(20, data.length, true)
    // 申告の大きさは小さくうそをつく（信じないことを確かめる）。
    v.setUint32(24, 1, true)
    v.setUint16(28, n.length, true)
    v.setUint32(42, 0, true)
    cd.set(n, 46)
    cds.push(cd)
  }
  const cdSize = cds.reduce((s, c) => s + c.length, 0)
  const end = new Uint8Array(22)
  const e = new DataView(end.buffer)
  e.setUint32(0, 0x06054b50, true)
  e.setUint16(8, entries, true)
  e.setUint16(10, entries, true)
  e.setUint32(12, cdSize, true)
  e.setUint32(16, local.length, true)
  const out = new Uint8Array(local.length + cdSize + 22)
  out.set(local, 0)
  let at = local.length
  for (const c of cds) {
    out.set(c, at)
    at += c.length
  }
  out.set(end, at)
  return out
}

describe('readZip', () => {
  test('ふつうの zip を読む（縮めた・縮めない、フォルダの見出しは残さない）', () => {
    const z = zipSync({
      'a.txt': enc('あいう'),
      'dir/': new Uint8Array(0),
      'dir/b.bin': [new Uint8Array([1, 2]), { level: 0 }],
    })
    const files = readZip(z, LIMITS)
    expect(new TextDecoder().decode(files.get('a.txt'))).toBe('あいう')
    expect([...files.get('dir/b.bin')!]).toEqual([1, 2])
    expect(files.has('dir/')).toBe(false)
  })

  test('展開した大きさが上限を越えたら、途中で止める（1つのファイル。縮めると 60 KiB ほど）', () => {
    const big = zipSync({ 'zero.bin': new Uint8Array(60 * 1024 * 1024) })
    expect(big.length).toBeLessThan(200 * 1024)
    const started = performance.now()
    expect(problem(() => readZip(big, LIMITS))).toBe('tooBig')
    // 上限に着いた所で止める（全部を展開しない）。
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  test('重なりの zip 爆弾（同じ中身を 2,000 の項目が指す。申告の大きさはうそ）も、合計で止める', () => {
    const bomb = overlappingBomb(2_000, 1024 * 1024)
    expect(bomb.length).toBeLessThan(200 * 1024)
    expect(problem(() => readZip(bomb, LIMITS))).toBe('tooBig')
  })

  test('中のファイルが 2,000 を越えたら、展開の前に断る', () => {
    const many: Record<string, Uint8Array> = {}
    for (let i = 0; i < 2_001; i++) many[`f${i}`] = enc('x')
    expect(problem(() => readZip(zipSync(many), LIMITS))).toBe('tooManyFiles')
    // ちょうど 2,000 は通る。
    delete many.f0
    expect(readZip(zipSync(many), LIMITS).size).toBe(2_000)
  })

  test('壊れた zip は broken（途中で切れた、頭だけ、でたらめ、暗号、ZIP64、名前の重なり）', () => {
    const z = zipSync({ 'a.txt': enc('hello world hello world') })
    expect(problem(() => readZip(z.subarray(0, z.length - 10), LIMITS))).toBe('broken')
    expect(problem(() => readZip(enc('PK\u0003\u0004'), LIMITS))).toBe('broken')
    const junk = new Uint8Array(4096).map((_, i) => (i * 7919) & 0xff)
    junk.set([0x50, 0x4b, 0x03, 0x04])
    expect(problem(() => readZip(junk, LIMITS))).toBe('broken')
    // 暗号の印（bit 0）を、目録に立てる。
    const enc1 = z.slice()
    const cd = findSig(enc1, 0x02014b50)
    enc1[cd + 8] = (enc1[cd + 8] ?? 0) | 1
    expect(problem(() => readZip(enc1, LIMITS))).toBe('broken')
    // ZIP64 の目印（終わりの記録の数が 0xFFFF）。
    const z64 = z.slice()
    const end = findSig(z64, 0x06054b50)
    z64[end + 10] = 0xff
    z64[end + 11] = 0xff
    z64[end + 8] = 0xff
    z64[end + 9] = 0xff
    expect(problem(() => readZip(z64, LIMITS))).toBe('broken')
    // 縮め方が deflate 以外（ここでは 99）。
    const m = z.slice()
    m[cd + 10] = 99
    expect(problem(() => readZip(m, LIMITS))).toBe('broken')
  })

  test('縮めた中身が壊れていたら broken（例外の種類は外に出さない）', () => {
    const z = zipSync({ 'a.txt': enc('x'.repeat(10_000)) })
    const local = findSig(z, 0x04034b50)
    const start = local + 30 + (z[local + 26] ?? 0)
    const bad = z.slice()
    for (let i = start; i < start + 8; i++) bad[i] = 0xff
    expect(problem(() => readZip(bad, LIMITS))).toBe('broken')
  })
})

function findSig(b: Uint8Array, sig: number): number {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let i = b.length - 4; i >= 0; i--) if (dv.getUint32(i, true) === sig) return i
  throw new Error('no signature')
}
