import type { orgsJa } from '../ja/orgs'

export const orgsId: Partial<Record<keyof typeof orgsJa, string>> = {
  'org.switcher': 'Ganti organisasi (saat ini {name})',
  'org.menuTitle': 'Organisasi',
  'org.none': 'Tidak ada organisasi',
  'org.personal': 'Pribadi',
  'org.role.owner': 'Pemilik',
  'org.role.admin': 'Admin',
  'org.role.member': 'Anggota',
  'org.switched': 'Beralih ke {name}',
  'org.switchFailed': 'Kami tidak dapat mengganti organisasi. Silakan coba lagi.',
  'org.settings': 'Pengaturan organisasi',
  'org.create': 'Buat organisasi',
  'org.createTitle': 'Buat organisasi',
  'org.createLead':
    'Buat organisasi untuk tim Anda. Anda akan menjadi pemiliknya dan dapat mengundang orang dari Pengaturan.',
  'org.nameLabel': 'Nama organisasi',
  'org.createButton': 'Buat',
  'org.created': '{name} dibuat',
  'org.error.notAllowed':
    'Akun ini belum dapat membuat organisasi. Mintalah operator layanan ini untuk mengizinkannya.',
  'org.error.limit':
    'Anda dapat memiliki hingga 10 organisasi. Hapus satu yang tidak lagi Anda gunakan, lalu coba lagi.',
  'org.error.name': 'Gunakan 1 hingga 80 karakter dalam satu baris.',
  'org.error.generic': 'Kami tidak dapat membuat organisasi. Silakan coba lagi sebentar lagi.',
  'org.from': 'Dari {name}',
  'org.fromPersonal': 'Dari ruang pribadi',
  'org.rename': 'Ganti nama',
  'org.renameTitle': 'Ganti nama organisasi',
  'org.renamed': 'Nama diganti',
  'org.renameFailed': 'Kami tidak dapat mengganti namanya. {reason}',
  'org.delete': 'Hapus organisasi',
  'org.deleteTitle': 'Hapus “{name}”?',
  'org.deleteLead':
    'Hanya organisasi tanpa item (termasuk di Sampah) dan tanpa anggota lain yang dapat dihapus. Tindakan ini tidak dapat diurungkan. Undangan yang masih terbuka juga dibatalkan.',
  'org.deleteConfirm': 'Hapus',
  'org.deleted': 'Organisasi dihapus',
  'org.deleteFailed': 'Kami tidak dapat menghapus organisasi. {reason}',
  'org.error.notEmpty': 'Organisasi ini masih memiliki item (termasuk di Sampah) atau anggota lain.',
  'org.error.owner': 'Hanya pemilik yang dapat menghapus organisasi.',
  'org.error.notTeam': 'Ini hanya berfungsi di organisasi tim. Ruang pribadi Anda tetap milik Anda.',
  'org.membership.title': 'Keanggotaan Anda',
  'org.membership.lead': 'Peran Anda di organisasi ini: {role}.',
  'org.handOver': 'Serahkan kepemilikan',
  'org.handOverTitle': 'Serahkan “{name}”',
  'org.handOverLead':
    'Orang yang Anda pilih menjadi pemilik, dan Anda mengambil peran yang Anda pilih di bawah. Untuk menjadi pemilik lagi, Anda perlu meminta kepada pemilik baru.',
  'org.handOverTo': 'Pemilik baru',
  'org.handOverNone':
    'Tidak ada orang yang dapat menerimanya. Undang anggota terlebih dahulu (tamu tidak dapat menjadi pemilik).',
  'org.handOverKeep': 'Peran Anda setelahnya',
  'org.handOverConfirm': 'Serahkan',
  'org.handedOver': '{name} kini menjadi pemilik',
  'org.handOverFailed': 'Kami tidak dapat menyerahkannya. {reason}',
  'org.leave': 'Keluar dari organisasi ini',
  'org.leaveTitle': 'Keluar dari organisasi “{name}”?',
  'org.leaveLead':
    'Setelah keluar dari organisasi, Anda tidak dapat lagi membuka item organisasi ini. Untuk kembali, seseorang harus mengundang Anda lagi.',
  'org.leaveShares':
    'Item organisasi ini yang dibagikan kepada Anda secara nama ({count}) juga akan berhenti dibagikan.',
  'org.leaveKeys':
    'Kunci API dan agen yang terhubung milik Anda tetap berfungsi di organisasi Anda yang lain. Keduanya tidak lagi menjangkau organisasi ini.',
  'org.leaveLastOwner':
    'Anda satu-satunya pemilik organisasi ini. Serahkan kepada seseorang terlebih dahulu, lalu keluar dari organisasi.',
  'org.leaveOwned':
    'Anda memiliki item di sini ({count}, termasuk di Sampah). Pilih siapa yang akan mengambil alihnya.',
  'org.leaveNoRecipient':
    'Tidak ada orang yang dapat mengambil alihnya. Undang anggota terlebih dahulu, atau hapus item tersebut.',
  'org.leaveRecipient': 'Siapa yang mengambil alih',
  'org.leaveConfirm': 'Keluar dari organisasi',
  'org.left': 'Anda telah keluar dari organisasi “{name}”',
  'org.leaveFailed': 'Kami tidak dapat keluar dari organisasi. {reason}',
  'org.loading': 'Memuat…',
  'org.loadFailed': 'Kami tidak dapat memuat ini. Tutup lalu coba lagi.',
}
