// fontkit 3.0.0 は型を持たない。使う所（create）だけを名指しする。形は scripts/build-font-metrics.ts の FontkitFont。
declare module 'fontkit' {
  export function create(buffer: Uint8Array): unknown
}
