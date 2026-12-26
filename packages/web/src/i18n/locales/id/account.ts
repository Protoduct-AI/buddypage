import type { accountJa } from '../ja/account'

export const accountId: Partial<Record<keyof typeof accountJa, string>> = {
  'account.title': 'Akun',
  'account.lead':
    'Jika Anda menghapus akun, Anda langsung keluar akun, dan setelah {days} hari semua milik Anda dihapus selamanya.',
  'account.delete': 'Hapus akun',
  'account.deleteTitle': 'Hapus akun Anda?',
  'account.deleteLead':
    'Setelah Anda meminta, Anda tidak dapat lagi masuk untuk menggunakan aplikasi. Selama {days} hari Anda dapat masuk dan membatalkan. Setelah itu tidak dapat diurungkan.',
  'account.goes': 'Yang dihapus',
  'account.goes.personal': '{count} dokumen dan item lain di ruang pribadi Anda (beserta versi, gambar, dan Sampah)',
  'account.goes.keys': '{keys} kunci API dan {agents} agen yang terhubung',
  'account.goes.profile': 'Nama, alamat email, foto, dan akun masuk Anda',
  'account.goes.mail': 'Catatan email, undangan, dan notifikasi dalam aplikasi',
  'account.goes.links': 'Tautan publik (tetap terbuka selama masa tenggang dan tidak berfungsi lagi setelah dihapus)',
  'account.moves':
    '{count} item milik Anda di organisasi tim orang lain dipindahkan ke pemilik organisasi tersebut (atau admin atau anggota jika tidak ada pemilik).',
  'account.stays': 'Yang tetap ada',
  'account.stays.comments':
    'Komentar yang Anda tulis di organisasi orang lain tetap ada, ditampilkan sebagai dari akun yang dihapus.',
  'account.stays.audit': 'Log audit hanya menyimpan ID Anda (tanpa nama atau alamat email).',
  'account.stays.billing': 'Catatan penagihan tetap disimpan oleh perusahaan pembayaran, sesuai ketentuan pajak.',
  'account.stays.consent': 'Catatan persetujuan ketentuan Anda (teks mana, versinya, waktunya, dan ID Anda) tetap ada.',
  'account.orgs': 'Organisasi tim yang hanya Anda miliki sendiri',
  'account.orgs.lead':
    'Serahkan masing-masing terlebih dahulu di pengaturan organisasi tersebut, atau pilih untuk menghapusnya di sini.',
  'account.orgs.deleteWith': 'Hapus “{name}” bersama akun saya ({others} anggota lain, {items} item)',
  'account.blocked.subscription':
    'Organisasi milik Anda masih memiliki paket berbayar. Hentikan paket terlebih dahulu, lalu hapus akun Anda.',
  'account.blocked.other': 'Akun tidak dapat dihapus saat ini. Tunggu sebentar lalu coba lagi.',
  'account.confirm': 'Saya mengerti bahwa setelah {days} hari ini dihapus selamanya',
  'account.deleteConfirm': 'Hapus akun saya',
  'account.failed': 'Akun tidak dapat dihapus. {reason}',
  'account.error.orgs': 'Ada organisasi tim lain yang hanya Anda miliki sendiri. Buka jendela ini lagi.',
  'account.error.notActive': 'Akun ini sudah dijadwalkan untuk dihapus. Muat ulang halaman.',
  'account.loading': 'Memuat…',
  'account.loadFailed': 'Ini tidak dapat dimuat. Silakan coba lagi.',
  'app.deletionPending.title': 'Akun ini dijadwalkan untuk dihapus',
  'app.deletionPending.body':
    'Pada {date}, semua yang ada di akun ini akan dihapus. Batalkan untuk tetap menggunakannya seperti sebelumnya.',
  'app.deletionPending.cancel': 'Batalkan penghapusan',
  'app.deletionPending.signOut': 'Keluar akun',
  'app.deletionPending.failed': 'Penghapusan tidak dapat dibatalkan. Silakan coba lagi.',
}
