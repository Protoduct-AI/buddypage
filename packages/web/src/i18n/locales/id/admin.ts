import type { adminJa } from '../ja/admin'

export const adminId: Partial<Record<keyof typeof adminJa, string>> = {
  'admin.title': 'Aturan organisasi',
  'admin.lead':
    'Admin memilih aturan yang berlaku bagi semua orang di organisasi. Perubahan langsung berlaku dan dicatat di log audit.',
  'admin.readOnly': 'Hanya admin organisasi yang dapat mengubah aturan ini.',
  'admin.on': 'Aktif',
  'admin.off': 'Nonaktif',
  'admin.saved': 'Disimpan',
  'admin.save': 'Simpan',
  'admin.saving': 'Menyimpan',
  'admin.externalSharing': 'Berbagi eksternal',
  'admin.externalSharingHelp':
    'Berbagi dengan orang di luar organisasi (tamu) dan tautan publik. Jika nonaktif, tamu tidak dapat membuka apa pun dan tautan publik berhenti. Mengaktifkannya lagi akan melanjutkannya.',
  'admin.publicLinks': 'Tautan publik',
  'admin.publicLinksHelp':
    'Tautan yang dapat dibaca siapa pun tanpa masuk. Jika nonaktif, tautan yang ada berhenti dan tautan baru tidak dapat dibuat. Tautan tetap disimpan; mengaktifkan ini lagi akan melanjutkan tautan yang sama.',
  'admin.pages': 'Halaman',
  'admin.pagesHelp':
    'Jenis yang menjalankan kode yang ditulis orang. Jika nonaktif, halaman baru tidak dapat dibuat dan tautan publik ke halaman berhenti. Halaman yang ada masih dapat dibuka dan diekspor.',
  'admin.agents': 'Agen (kunci API dan MCP)',
  'admin.agentsHelp':
    'Jika nonaktif, kunci API maupun agen yang terhubung tidak dapat menjangkau apa pun di organisasi ini. Kunci tetap disimpan dan berfungsi lagi saat ini diaktifkan.',
  'admin.invitePolicy': 'Siapa yang dapat mengundang orang ke organisasi',
  'admin.invitePolicyHelp': 'Jika anggota juga dapat mengundang, mereka hanya dapat mengundang orang sebagai anggota.',
  'admin.invitePolicy.admins': 'Hanya admin',
  'admin.invitePolicy.members': 'Anggota juga',
  'admin.domains': 'Domain email yang orangnya dapat diundang',
  'admin.domainsHelp':
    'Undangan email dan berbagi baru dengan orang di luar organisasi dibatasi pada domain ini. Kosong berarti tanpa batas. Satu per baris (misalnya example.com). Subdomain tidak termasuk.',
  'admin.domainsLabel': 'Domain (satu per baris)',
  'admin.domainsNone': 'Tanpa batas',
  'admin.domainsBroken':
    'Daftar domain yang tersimpan tidak dapat dibaca, jadi saat ini tidak ada yang dapat diundang. Simpan lagi.',
  'admin.report': 'Tempat melapor',
  'admin.reportHelp':
    'Menampilkan “Laporkan” di halaman tautan publik. Alamat yang diawali https, atau alamat email. Kosong akan menyembunyikannya.',
  'admin.reportLabel': 'Alamat laporan (URL atau email)',
  'admin.reportNone': 'Tidak ditampilkan',
  'admin.reportLink': 'Laporkan',
  'admin.error.invalid_setting': 'Nilainya tidak dalam format yang benar.',
  'admin.error.conflict': 'Admin lain mengubah ini pada saat yang sama. Muat ulang, lalu coba lagi.',
  'audit.title': 'Log audit',
  'audit.lead':
    'Siapa melakukan apa, dan kapan: berbagi, undangan, anggota, dan pengaturan. Judul dan konten dokumen tidak disertakan.',
  'audit.csv': 'Ekspor CSV',
  'audit.csvNote': 'CSV berisi hingga 10.000 entri terbaru.',
  'audit.more': 'Muat lebih banyak',
  'audit.empty': 'Belum ada yang dicatat',
  'audit.error': 'Log audit tidak dapat dimuat',
  'audit.col.time': 'Waktu',
  'audit.col.who': 'Siapa',
  'audit.col.action': 'Apa',
  'audit.col.target': 'Target',
  'audit.col.detail': 'Sebelum dan sesudah',
  'audit.who.system': 'Server',
  'audit.who.agent': 'Agen milik {name}',
  'audit.tableLabel': 'Tabel log audit',
}
