import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetId: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': 'Lembar',
  'approval.title.sheetEdit': 'Agen ingin mengubah lembar yang dibagikan secara publik',
  'approval.sheet.lead':
    'Lembar ini dibagikan melalui tautan publik. Jika Anda menyetujui, orang yang memiliki tautan juga akan melihat lembar yang diubah.',
  'approval.sheet.binding':
    'Jika sel yang ditulisnya, baris atau kolom lembar yang digunakannya, atau lembar yang diganti nama atau dihapusnya berubah, atau pengaturan berbagi atau judul berubah sebelum Anda menyetujui, permintaan ini tidak dapat digunakan lagi.',
  'approval.sheet.create': 'Semua yang di bawah diletakkan di lembar kosong.',
  'approval.sheet.summary':
    'Sel {cells} · format {formats} · baris +{rowsIn}/−{rowsOut} · kolom +{colsIn}/−{colsOut} · lembar +{sheetsIn}/ganti nama {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': 'Yang berubah ({n})',
  'approval.sheet.row': 'Perubahan {n}',
  'approval.sheet.none': 'Tidak ada yang berubah.',
  'approval.sheet.what.value': 'Isi sel',
  'approval.sheet.what.format': 'Format angka',
  'approval.sheet.what.style': 'Gaya sel',
  'approval.sheet.what.column_width': 'Lebar kolom',
  'approval.sheet.noStyle': 'Tanpa gaya',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': 'Gaya {styles} · lebar kolom {widths}',
  'approval.sheet.what.insert_rows': 'Sisipkan baris',
  'approval.sheet.what.delete_rows': 'Hapus baris',
  'approval.sheet.what.insert_columns': 'Sisipkan kolom',
  'approval.sheet.what.delete_columns': 'Hapus kolom',
  'approval.sheet.what.add_sheet': 'Tambahkan lembar',
  'approval.sheet.what.rename_sheet': 'Ganti nama lembar',
  'approval.sheet.what.delete_sheet': 'Hapus lembar',
  'approval.sheet.what.clear_marks': 'Hapus tanda “tidak dapat dihitung”',
  'approval.sheet.lost': '{n} sel berisi ikut terhapus.',
  'approval.sheet.marks': '{n} tanda',
  'approval.sheet.empty': '(kosong)',
  'approval.sheet.general': 'Umum',
  'approval.state.approved.bodySheet': 'Lembar telah diubah.',
  'approval.state.notCarriedOut.bodySheet':
    'Persetujuan telah diterima, tetapi kami tidak dapat memastikan perubahan telah dilakukan. Buka lembar untuk memeriksa, dan jika tidak berubah, minta agen untuk mengajukannya lagi.',
  'approval.invalid.content_changed_sheet':
    'Setelah permintaan, sel yang ditulisnya, baris atau kolom lembar yang digunakannya, atau lembar yang diganti nama atau dihapusnya telah berubah.',
}
