// PDF の枠のために配る、pdf.js の付属のファイルの一覧（SPEC_files_v02 の 8.3。TD-0 (1) の報告の 5章・8章の 6）。
// **配る道は、この一覧で固定する。** 中身の Worker は、ここに無い道を全部 404 にする（名前の形が合っても）。
//
// - `cmaps`: pdf.js の `cmaps/*.bcmap` の全部（書体を埋め込まない日本語・中国語・韓国語の PDF を描くのに要る）。
// - `standard_fonts`: **配らない**（TD-3 で Liberation の許諾を読んだ結果。NOTICE の 3.5）。LiberationSans は GPL-2.0 に
//   例外を足したもの（と Red Hat の使用許諾）で、この束に入れてよい許諾の一覧（scripts/bundle-licenses.ts の
//   BUNDLE_ALLOWED。コピーレフトは入れない）に合わず、GPL-2.0 の 3 条（配る時に元のファイルを付けるか、申し出を付ける）も
//   要る。8.3 の代わりの案のとおり、標準の書体は1つも配らず、枠の CSP は `font-src 'none'`、pdf.js に
//   `standardFontDataUrl` を渡さない（埋め込みでない標準の 14 書体は、システムの書体で描く。字の幅が PDF とずれることがある）。
//   一覧（PDFJS_STANDARD_FONTS）は、付属のファイルが変わったら気づくためだけに残す。
// - `wasm`: 絵の復号（JPEG 2000・JBIG2）と色の変換。**スクリプト用の `quickjs-eval.*` と、wasm の代わりの
//   `*_nowasm_fallback.js` は配らない**（後者は CSP の script-src でも止まる）。
// - ICC の見本（`iccs/`）は配らない（`iccUrl` を渡さない。pdf.js は自前の CMYK の変換を使う）。
//
// pdf.js の版を上げたら、build.ts（copyPdfjsAssets）が、付属のファイルとこの一覧が同じかを確かめる（増えた・減ったら落ちる）。

/** `/pdfjs/cmaps/<名前>.bcmap` の名前。 */
export const PDFJS_CMAPS: readonly string[] = [
  '78-EUC-H',
  '78-EUC-V',
  '78-H',
  '78-RKSJ-H',
  '78-RKSJ-V',
  '78-V',
  '78ms-RKSJ-H',
  '78ms-RKSJ-V',
  '83pv-RKSJ-H',
  '90ms-RKSJ-H',
  '90ms-RKSJ-V',
  '90msp-RKSJ-H',
  '90msp-RKSJ-V',
  '90pv-RKSJ-H',
  '90pv-RKSJ-V',
  'Add-H',
  'Add-RKSJ-H',
  'Add-RKSJ-V',
  'Add-V',
  'Adobe-CNS1-0',
  'Adobe-CNS1-1',
  'Adobe-CNS1-2',
  'Adobe-CNS1-3',
  'Adobe-CNS1-4',
  'Adobe-CNS1-5',
  'Adobe-CNS1-6',
  'Adobe-CNS1-UCS2',
  'Adobe-GB1-0',
  'Adobe-GB1-1',
  'Adobe-GB1-2',
  'Adobe-GB1-3',
  'Adobe-GB1-4',
  'Adobe-GB1-5',
  'Adobe-GB1-UCS2',
  'Adobe-Japan1-0',
  'Adobe-Japan1-1',
  'Adobe-Japan1-2',
  'Adobe-Japan1-3',
  'Adobe-Japan1-4',
  'Adobe-Japan1-5',
  'Adobe-Japan1-6',
  'Adobe-Japan1-UCS2',
  'Adobe-Korea1-0',
  'Adobe-Korea1-1',
  'Adobe-Korea1-2',
  'Adobe-Korea1-UCS2',
  'B5-H',
  'B5-V',
  'B5pc-H',
  'B5pc-V',
  'CNS-EUC-H',
  'CNS-EUC-V',
  'CNS1-H',
  'CNS1-V',
  'CNS2-H',
  'CNS2-V',
  'ETHK-B5-H',
  'ETHK-B5-V',
  'ETen-B5-H',
  'ETen-B5-V',
  'ETenms-B5-H',
  'ETenms-B5-V',
  'EUC-H',
  'EUC-V',
  'Ext-H',
  'Ext-RKSJ-H',
  'Ext-RKSJ-V',
  'Ext-V',
  'GB-EUC-H',
  'GB-EUC-V',
  'GB-H',
  'GB-V',
  'GBK-EUC-H',
  'GBK-EUC-V',
  'GBK2K-H',
  'GBK2K-V',
  'GBKp-EUC-H',
  'GBKp-EUC-V',
  'GBT-EUC-H',
  'GBT-EUC-V',
  'GBT-H',
  'GBT-V',
  'GBTpc-EUC-H',
  'GBTpc-EUC-V',
  'GBpc-EUC-H',
  'GBpc-EUC-V',
  'H',
  'HKdla-B5-H',
  'HKdla-B5-V',
  'HKdlb-B5-H',
  'HKdlb-B5-V',
  'HKgccs-B5-H',
  'HKgccs-B5-V',
  'HKm314-B5-H',
  'HKm314-B5-V',
  'HKm471-B5-H',
  'HKm471-B5-V',
  'HKscs-B5-H',
  'HKscs-B5-V',
  'Hankaku',
  'Hiragana',
  'KSC-EUC-H',
  'KSC-EUC-V',
  'KSC-H',
  'KSC-Johab-H',
  'KSC-Johab-V',
  'KSC-V',
  'KSCms-UHC-H',
  'KSCms-UHC-HW-H',
  'KSCms-UHC-HW-V',
  'KSCms-UHC-V',
  'KSCpc-EUC-H',
  'KSCpc-EUC-V',
  'Katakana',
  'NWP-H',
  'NWP-V',
  'RKSJ-H',
  'RKSJ-V',
  'Roman',
  'UniCNS-UCS2-H',
  'UniCNS-UCS2-V',
  'UniCNS-UTF16-H',
  'UniCNS-UTF16-V',
  'UniCNS-UTF32-H',
  'UniCNS-UTF32-V',
  'UniCNS-UTF8-H',
  'UniCNS-UTF8-V',
  'UniGB-UCS2-H',
  'UniGB-UCS2-V',
  'UniGB-UTF16-H',
  'UniGB-UTF16-V',
  'UniGB-UTF32-H',
  'UniGB-UTF32-V',
  'UniGB-UTF8-H',
  'UniGB-UTF8-V',
  'UniJIS-UCS2-H',
  'UniJIS-UCS2-HW-H',
  'UniJIS-UCS2-HW-V',
  'UniJIS-UCS2-V',
  'UniJIS-UTF16-H',
  'UniJIS-UTF16-V',
  'UniJIS-UTF32-H',
  'UniJIS-UTF32-V',
  'UniJIS-UTF8-H',
  'UniJIS-UTF8-V',
  'UniJIS2004-UTF16-H',
  'UniJIS2004-UTF16-V',
  'UniJIS2004-UTF32-H',
  'UniJIS2004-UTF32-V',
  'UniJIS2004-UTF8-H',
  'UniJIS2004-UTF8-V',
  'UniJISPro-UCS2-HW-V',
  'UniJISPro-UCS2-V',
  'UniJISPro-UTF8-V',
  'UniJISX0213-UTF32-H',
  'UniJISX0213-UTF32-V',
  'UniJISX02132004-UTF32-H',
  'UniJISX02132004-UTF32-V',
  'UniKS-UCS2-H',
  'UniKS-UCS2-V',
  'UniKS-UTF16-H',
  'UniKS-UTF16-V',
  'UniKS-UTF32-H',
  'UniKS-UTF32-V',
  'UniKS-UTF8-H',
  'UniKS-UTF8-V',
  'V',
  'WP-Symbol',
]

/** pdf.js の付属の `standard_fonts/<名前>`（**配らない**。版を上げて増えた・減ったら、build.ts が止める）。 */
export const PDFJS_STANDARD_FONTS: readonly string[] = [
  'FoxitDingbats.pfb',
  'FoxitFixed.pfb',
  'FoxitFixedBold.pfb',
  'FoxitFixedBoldItalic.pfb',
  'FoxitFixedItalic.pfb',
  'FoxitSerif.pfb',
  'FoxitSerifBold.pfb',
  'FoxitSerifBoldItalic.pfb',
  'FoxitSerifItalic.pfb',
  'FoxitSymbol.pfb',
  'LiberationSans-Bold.ttf',
  'LiberationSans-BoldItalic.ttf',
  'LiberationSans-Italic.ttf',
  'LiberationSans-Regular.ttf',
]

/** `/pdfjs/wasm/<名前>`。 */
export const PDFJS_WASM: readonly string[] = ['openjpeg.wasm', 'jbig2.wasm', 'qcms_bg.wasm']

/** 配らないと決めた、付属のファイル（テストが、配っていないことを確かめる）。 */
export const PDFJS_NOT_SERVED: readonly string[] = [
  ...PDFJS_STANDARD_FONTS.map((n) => `standard_fonts/${n}`),
  'wasm/quickjs-eval.wasm',
  'wasm/quickjs-eval.js',
  'wasm/openjpeg_nowasm_fallback.js',
  'wasm/jbig2_nowasm_fallback.js',
]

/** 付属のファイルの置き場（中身のオリジンの道の頭）。 */
export const PDFJS_BASE = '/pdfjs/'
export const PDFJS_CMAP_DIR = '/pdfjs/cmaps/'
export const PDFJS_WASM_DIR = '/pdfjs/wasm/'

/** 付属のファイルの、中身のオリジンの道の全部。 */
export function pdfjsAssetPaths(): string[] {
  return [...PDFJS_CMAPS.map((n) => `${PDFJS_CMAP_DIR}${n}.bcmap`), ...PDFJS_WASM.map((n) => `${PDFJS_WASM_DIR}${n}`)]
}

/** 付属のファイルの Content-Type（道の終わりで決める。一覧にある道だけに使う）。 */
export function pdfjsContentType(path: string): string {
  if (path.endsWith('.wasm')) return 'application/wasm'
  return 'application/octet-stream'
}
