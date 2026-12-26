import type { diagramJa } from '../ja/diagram'

export const diagramId: Partial<Record<keyof typeof diagramJa, string>> = {
  'diagram.kind.mermaid': 'Diagram',
  'diagram.kind.chart': 'Grafik',
  'diagram.loading': 'Menggambar diagram…',
  'diagram.showSource': 'Tampilkan sumber',
  'diagram.hideSource': 'Sembunyikan sumber',
  'diagram.retry': 'Gambar ulang',
  'diagram.empty': 'Tulis sumber diagram di kotak di bawah, dan diagram akan digambar di sini.',
  'diagram.off':
    'Deployment ini tidak memiliki tempat untuk menggambar diagram (content origin), jadi sumbernya ditampilkan sebagai teks.',
  'diagram.failed': 'Tidak dapat menggambar diagram: {reason}',
  'diagram.timeout': 'Penggambaran terlalu lama dan dihentikan. Persingkat sumbernya atau gambar ulang.',
  'diagram.moved': 'Bingkai diagram mencoba berpindah ke tempat lain, jadi dihentikan.',
  'diagram.noPicture': 'Tidak ada gambar yang dikembalikan.',
  'diagram.unknown': 'Alasan tidak diketahui.',
  'diagram.alt.mermaid': 'Diagram ({type})',
  'diagram.chart.bar': 'Diagram batang',
  'diagram.chart.line': 'Diagram garis',
  'diagram.chart.pie': 'Diagram lingkaran',
  'diagram.chart.noValue': '(tanpa nilai)',
  'diagram.chart.skipped': '{count} sel yang bukan angka dilewati.',
  'diagram.chart.dropped': '{count} baris atau kolom yang melebihi batas (100 baris, 8 seri) tidak digambar.',
  'diagram.chart.empty':
    'Tidak ada tabel. Letakkan judul kolom di baris pertama dan “item | angka | angka…” mulai baris kedua.',
  'diagram.chart.no_numbers': 'Tidak ada angka untuk digambar. Letakkan angka mulai kolom kedua.',
  'diagram.chart.too_large': 'Sumbernya terlalu panjang (maksimal 100.000 karakter).',
  'diagram.chart.unknown_type': 'Gunakan bar, line, atau pie sebagai jenis.',
}
