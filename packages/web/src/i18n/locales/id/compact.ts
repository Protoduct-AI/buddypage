import type { compactJa } from '../ja/compact'

export const compactId: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': 'Ringkaskan',
  'compact.hint':
    'Membuang riwayat edit dan hanya menyimpan apa yang ada sekarang. Konten sebelumnya tetap ada di Versi.',
  'compact.busy': 'Meringkaskan…',
  'compact.done': 'Selesai diringkaskan. Apa yang ada sekarang tidak berubah.',
  'compact.tooSoon': 'Ini baru saja diringkaskan. Tunggu sebentar, lalu coba lagi.',
  'compact.nothing': 'Belum ada apa pun di sini.',
  'compact.failed': 'Tidak dapat diringkaskan. Tidak ada yang diubah.',
  'compact.rebased.title': 'Beberapa perubahan tidak dapat diterapkan ulang',
  'compact.rebased.body':
    'Saat ini sedang diringkaskan, {count} perubahan Anda (menyisipkan atau menghapus baris dan kolom, menulis ke tempat yang sudah tidak ada, dan sebagainya) tidak dapat diterapkan ulang. Buat lagi jika Anda memerlukannya.',
  'compact.dismiss': 'Tutup',
  'compact.slides.near': 'Riwayat edit slide ini semakin besar. Ringkaskan agar hanya menyimpan apa yang ada sekarang.',
  'compact.slides.full': 'Riwayat edit slide ini sudah penuh. Ringkaskan, atau buat salinan, untuk melanjutkan.',
}
