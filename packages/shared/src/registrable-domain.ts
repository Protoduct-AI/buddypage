// ホストの登録ドメインの荒い見方（Public Suffix List の全部は持たない）。最初の設定（scripts/setup.ts）と、クラウド版の
// 出し方の確かめ（packages/cloud/scripts/release.ts）が使う。

/** 2段の接尾辞（Public Suffix List にあるもののうち、よく使うもの）。この下は、後ろの3つのラベルが登録ドメイン。
 *  workers.dev もここに入る: 同じアカウントの `<名前>.<アカウント>.workers.dev` どうしは、同じサイト（SPEC v07 の V5）。 */
export const TWO_LEVEL_SUFFIXES = new Set([
  'workers.dev',
  'pages.dev',
  'r2.dev',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'go.jp',
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'co.nz',
  'com.br',
  'com.cn',
  'com.tw',
  'co.kr',
])

/** ホストの登録ドメイン（荒い見方。上の一覧の下は後ろの3つ、ほかは後ろの2つのラベル）。 */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split('.')
  const n = TWO_LEVEL_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2
  return labels.slice(-n).join('.')
}
