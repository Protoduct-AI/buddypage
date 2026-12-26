import type { boardJa } from '../ja/board'

export const boardId: Partial<Record<keyof typeof boardJa, string>> = {
  'board.canvas.loading': 'Menyiapkan papan tulis…',
  'board.canvas.failed': 'Papan tulis tidak dapat dimuat.',
  'board.canvas.retry': 'Muat ulang',
  'board.notice.unsupported': 'Sematan dan gambar belum dapat diletakkan di papan tulis. Semuanya telah dilepas.',
  'board.notice.invalid':
    'Sebuah perubahan tidak dapat disimpan (misalnya, terlalu besar), jadi perubahan itu dibatalkan.',
  'board.notice.linkRemoved': 'Tautan selain http, https, dan mailto telah dilepas.',
  'board.unsent.title': 'Beberapa perubahan tidak tersimpan',
  'board.unsent.body':
    '{count} perubahan tidak masuk ke ruang, jadi papan tulis kembali ke isi yang ada di ruang. Kata-kata di dalamnya disimpan di bawah.',
  'board.unsent.label': 'Kata-kata yang tidak tersimpan',
  'board.unsent.dismiss': 'Tutup',
  'board.public.label': 'Papan tulis (hanya baca)',
  'board.toolbar.label': 'Alat papan tulis',
  'board.toolbar.hint': 'Berpindah antar-alat dengan panah kiri dan kanan. Esc kembali ke papan tulis.',
  'board.tool.selection': 'Pilih',
  'board.tool.hand': 'Tangan (geser papan tulis)',
  'board.tool.text': 'Teks',
  'board.tool.frame': 'Bingkai (bagian)',
  'board.tool.note': 'Catatan tempel',
  'board.tool.freedraw': 'Pena',
  'board.tool.shape': 'Bentuk ({shape})',
  'board.tool.shapeMenu': 'Pilih bentuk',
  'board.tool.arrow': 'Panah',
  'board.shape.rectangle': 'Persegi panjang',
  'board.shape.ellipse': 'Elips',
  'board.shape.diamond': 'Belah ketupat',
  'board.empty.title': 'Papan tulis ini kosong',
  'board.empty.body':
    'Pilih catatan tempel atau bentuk di bilah bawah, lalu klik tempat untuk meletakkannya. Agen juga dapat menata isinya di sini untuk Anda.',
  'board.agent.writing': '{name} sedang menulis',
  'board.agent.done': 'Selesai',
  'board.agent.doneLong': '{name} selesai menulis',
  'board.agent.unnamed': 'Agen',
  'board.capacity.nearTitle': 'Papan tulis ini hampir penuh',
  'board.capacity.nearBody':
    'Riwayat editnya telah mencapai 80 % dari batas. Ringkas untuk menyimpan hanya isi saat ini dan terus menggambar (papan tulis juga diringkas otomatis saat tidak ada yang menggambar).',
  'board.capacity.fullTitle': 'Papan tulis ini penuh',
  'board.capacity.fullBody':
    'Tidak ada lagi yang dapat ditulis di sini. Ringkas atau duplikat untuk terus menggambar dari isi saat ini.',
  'board.capacity.duplicate': 'Duplikat dan lanjutkan',
  'board.capacity.dismiss': 'Tutup',
  'board.capacity.failed': 'Papan tulis tidak dapat diduplikat. Tunggu sebentar lalu coba lagi.',
  'board.comments.add': 'Tambahkan komentar',
  'board.comments.addHint':
    'Pada elemen yang dipilih; jika tidak ada yang dipilih, di tempat Anda mengklik (dengan keyboard, di tengah tampilan). Ctrl/⌘+Alt+M',
  'board.comments.pick': 'Klik elemen atau titik yang ingin dikomentari. Tekan Esc untuk berhenti.',
  'board.comments.pin': '{count} komentar: {author} “{text}”',
  'board.comments.pinNoText': '{count} komentar',
}
