import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageId: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': 'Halaman',
  'approval.title.pageEdit': 'Agen ingin mengubah halaman yang dibagikan secara publik',
  'approval.page.lead':
    'Halaman ini dibagikan melalui tautan publik. Jika Anda menyetujui, orang yang memiliki tautan akan melihat halaman yang diubah, dan kodenya akan berjalan untuk mereka.',
  'approval.page.binding':
    'Jika pengaturan berbagi atau judul berubah sebelum Anda menyetujui, permintaan ini tidak dapat digunakan lagi. Permintaan ini juga tidak dijalankan jika teks yang diganti tidak lagi berada tepat di satu tempat.',
  'approval.page.bindingVersion':
    'Jika sumber atau format halaman berubah sedikit pun, atau pengaturan berbagi atau judul berubah, sebelum Anda menyetujui, permintaan ini tidak dapat digunakan lagi.',
  'approval.page.create': 'Format dan sumber di bawah dimasukkan ke halaman kosong.',
  'approval.page.summary': 'Ganti {replaced} · tulis ulang {rewritten} · format {format}',
  'approval.page.format': 'Format: {before} → {after}',
  'approval.page.details': 'Tempat yang berubah ({n})',
  'approval.page.hunk': 'Tempat {n}',
  'approval.page.line': 'Dari baris {line}',
  'approval.page.removed': 'Teks yang dihapus',
  'approval.page.added': 'Teks yang ditambahkan',
  'approval.page.context': 'Di sekitarnya (tidak berubah)',
  'approval.page.clipped': '… (dipersingkat)',
  'approval.page.empty': '(tidak ada)',
  'approval.page.coarse':
    'Tempat ini terlalu besar untuk dipersempit: teks yang dihapus dan ditambahkan juga berisi teks yang tidak berubah.',
  'approval.page.spaces':
    'Perubahan yang hanya berupa spasi, serta spasi di akhir baris, ditampilkan dengan “·” untuk spasi, “→” untuk tab, “↵” untuk ganti baris, dan spasi lain (seperti spasi tak terputus) dalam bentuk ⟦U+00A0⟧.',
  'approval.page.none': 'Sumbernya tidak berubah.',
  'approval.page.code':
    'Sumber ditampilkan sebagai teks dan tidak dijalankan di sini. Jika Anda menyetujui, sumber akan berjalan di dalam bingkai terisolasi di layar orang yang membuka halaman.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Diagram Mermaid',
  'approval.state.approved.bodyPage': 'Halaman telah diubah.',
  'approval.state.notCarriedOut.bodyPage':
    'Persetujuan telah diterima, tetapi kami tidak dapat memastikan perubahan telah dilakukan. Buka halaman untuk memeriksa; jika tidak berubah, minta agen untuk mengajukannya lagi.',
  'approval.invalid.content_changed_page':
    'Halaman diubah setelah permintaan, sehingga perubahan tidak dapat lagi diterapkan seperti yang diminta (teks yang akan diganti sudah tidak ada atau kini ada di lebih dari satu tempat, atau sumber atau format berubah).',
}
