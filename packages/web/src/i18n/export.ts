// 文書の書き出し（doc/export。T2b-10）の言葉。ja.ts・en.ts が、この2つを広げて読み込む。キーは `export.` で始める。

export const exportJa = {
  'export.menu': '書き出す',
  'export.markdown': 'Markdown で書き出す',
  'export.word': 'Word で書き出す',
  'export.pdf': 'PDF に印刷する',
  'export.notReady': '本文を読み込んでから書き出せます',
  'export.working': '書き出しています…',
  'export.done': '書き出しました: {file}',
  'export.failed': '書き出せませんでした。もう一度お試しください。',
  'export.imagesSkipped':
    '画像 {count} 枚を入れられませんでした（読み込めない、または大きすぎる）。代わりに説明の文字を入れました。',
  'export.imageMissing': '（画像: {alt}）',
  'export.imageMissingNoAlt': '（画像）',
  'export.untitled': '無題の文書',
}

export const exportEn: Record<keyof typeof exportJa, string> = {
  'export.menu': 'Export',
  'export.markdown': 'Export as Markdown',
  'export.word': 'Export as Word',
  'export.pdf': 'Print to PDF',
  'export.notReady': 'You can export once the document has loaded',
  'export.working': 'Exporting…',
  'export.done': 'Exported: {file}',
  'export.failed': 'Could not export. Please try again.',
  'export.imagesSkipped':
    '{count} image(s) could not be included (could not be read, or too large). Their descriptions were written instead.',
  'export.imageMissing': '(Image: {alt})',
  'export.imageMissingNoAlt': '(Image)',
  'export.untitled': 'Untitled document',
}
