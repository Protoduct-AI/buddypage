import type { exportJa } from '../ja/export'

export const exportId: Partial<Record<keyof typeof exportJa, string>> = {
  'export.menu': 'Ekspor',
  'export.markdown': 'Ekspor sebagai Markdown',
  'export.word': 'Ekspor sebagai Word',
  'export.pdf': 'Cetak ke PDF',
  'export.notReady': 'Anda dapat mengekspor setelah dokumen selesai dimuat',
  'export.working': 'Mengekspor…',
  'export.done': 'Diekspor: {file}',
  'export.failed': 'Tidak dapat mengekspor. Silakan coba lagi.',
  'export.imagesSkipped':
    '{count, plural, other {# gambar tidak dapat disertakan (tidak dapat dibaca, atau terlalu besar). Deskripsinya ditulis sebagai gantinya.}}',
  'export.imageMissing': '(Gambar: {alt})',
  'export.imageMissingNoAlt': '(Gambar)',
  'export.untitled': 'Dokumen tanpa judul',
}
