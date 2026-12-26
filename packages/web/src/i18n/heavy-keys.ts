// 「重い文」の一覧（SPEC_i18n_v01 8.5）: 誤訳が、消す・外に出す・払う・許す、の取り違えになる文。
// キーの頭で書く。ベータの言語では、ここに当たる文は、コードレビュー（Opus）の訳し戻しの確かめを通し、
// locales/<印>/_review.json に記録する（出す前の検査 `bun run i18n:status --strict` が見る）。
// 文を足すときは、その意味でここに当たるかを見る。迷えば足す。

export const HEAVY_KEY_PREFIXES: readonly string[] = [
  // 完全に消す（ごみ箱から消す）・消す・版に戻す（今の中身を替える）
  'trash.purge',
  'toast.purged',
  'history.restore',
  'history.confirm',
  'sheet.delete.',
  'sheet.lines.delete',
  'doc.tabs.delete',
  'slides.delete',
  // 退会
  'account.',
  'app.deletionPending.',
  // 組織を消す・抜ける・渡す
  'org.delete',
  'org.leave',
  'org.handOver',
  // 共有と公開リンク
  'share.',
  'list.share.',
  // 組織の管理（外す・ゲストにする・持ち物を移す・止める・招待の決まり）と役割の名前（閲覧のみ／コメントできる）
  'settings.members.',
  'admin.',
  'frame.role.',
  'org.role.',
  // OAuth の許可の画面と、エージェント・API キー（許す・取り消す）
  'consent.',
  'settings.keys.',
  'settings.agents.',
  // 承認
  'approval.',
  // 請求
  'billing.',
  // 規約への同意
  'app.terms.',
  // 招待
  'invite.',
]

export const isHeavyKey = (key: string): boolean => HEAVY_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
