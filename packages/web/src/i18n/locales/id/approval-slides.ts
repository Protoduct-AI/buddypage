import type { approvalSlidesJa } from '../ja/approval-slides'

export const approvalSlidesId: Partial<Record<keyof typeof approvalSlidesJa, string>> = {
  'approval.kind.slides': 'Slide',
  'approval.title.slidesEdit': 'Agen ingin mengubah slide yang dibagikan secara publik',
  'approval.slides.lead':
    'Slide ini dibagikan melalui tautan publik. Jika Anda menyetujui, orang yang memiliki tautan juga akan melihat slide yang diubah.',
  'approval.slides.binding':
    'Jika slide atau slot yang disebutnya, atau slide yang menjadi patokan penempatannya, berubah atau dihapus, atau pengaturan berbagi atau judul berubah sebelum Anda menyetujui, permintaan ini tidak dapat digunakan lagi.',
  'approval.slides.create': 'Semua slide di bawah diletakkan di dek kosong.',
  'approval.slides.summary': 'Tambah {added} · ubah {edited} · urutkan ulang {moved} · hapus {deleted}',
  'approval.slides.details': 'Slide yang berubah ({n})',
  'approval.slides.row': 'Perubahan slide {n}',
  'approval.slides.number': 'Slide {n}',
  'approval.slides.none': 'Tidak ada slide yang berubah.',
  'approval.slides.change.add': 'Tambah',
  'approval.slides.change.edit': 'Ubah',
  'approval.slides.change.move': 'Urutkan ulang',
  'approval.slides.change.delete': 'Hapus',
  'approval.slides.layoutChange': 'Tata letak: {before} → {after}',
  'approval.slides.moved': 'Posisinya dalam urutan berubah.',
  'approval.slides.empty': '(kosong)',
  'approval.slides.hiddenSlot':
    'Slot tersembunyi (tata letak ini tidak menampilkannya, tetapi isinya disimpan dan muncul saat tata letak berubah)',
  'approval.slides.slot.title': 'Judul',
  'approval.slides.slot.subtitle': 'Subjudul',
  'approval.slides.slot.body': 'Isi',
  'approval.slides.slot.body2': 'Isi (kanan)',
  'approval.slides.slot.image': 'Gambar',
  'approval.slides.slot.notes': 'Catatan pembicara',
  'approval.slides.chapter': 'Bab',
  'approval.slides.layout.title': 'Judul',
  'approval.slides.layout.section': 'Bagian',
  'approval.slides.layout.content': 'Judul dan isi',
  'approval.slides.layout.two_column': 'Dua kolom',
  'approval.slides.layout.image_left': 'Gambar di kiri',
  'approval.slides.layout.image_right': 'Gambar di kanan',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'Sumber HTML (yang berubah)',
  'approval.slides.deck': 'Seluruh dek (tema dan CSS bersama)',
  'approval.slides.css': 'CSS bersama (yang berubah)',
  'approval.slides.themeDefault': '(bawaan)',
  'approval.slides.theme.colors': 'Warna',
  'approval.slides.theme.fonts': 'Font',
  'approval.slides.theme.space': 'Jarak',
  'approval.slides.theme.radius': 'Kelengkungan sudut',
  'approval.state.approved.bodySlides': 'Slide telah diubah.',
  'approval.state.notCarriedOut.bodySlides':
    'Persetujuan telah diterima, tetapi kami tidak dapat memastikan perubahan telah dilakukan. Buka slide untuk memeriksa, dan jika tidak berubah, minta agen untuk mengajukannya lagi.',
  'approval.invalid.content_changed_slides':
    'Setelah permintaan, slide atau slot yang disebutnya, atau slide yang menjadi patokan penempatannya, telah ditulis ulang, dipindahkan, atau dihapus.',
  'approval.slides.layoutRemoved':
    'Permintaan ini menulis tata letak slide yang sudah tidak tersedia. Meskipun disetujui, permintaan ini tidak dapat dijalankan. Minta agen untuk mengajukan ulang permintaan dengan slide HTML.',
}
