import type { approvalMoveJa } from '../ja/approval-move'

export const approvalMoveId: Partial<Record<keyof typeof approvalMoveJa, string>> = {
  'approval.title.move': 'Agen ingin memindahkan item ke proyek bersama',
  'approval.move.lead': 'Jika Anda menyetujui, semua orang di proyek ini dapat membukanya.',
  'approval.move.details': 'Pemindahan',
  'approval.move.destination': 'Tujuan',
  'approval.move.members': '{count, plural, other {# anggota}}',
  'approval.move.guests': 'Orang di luar organisasi juga dapat melihatnya',
  'approval.move.hidden': 'Anda tidak dapat melihat tujuan saat ini.',
  'approval.move.binding':
    'Berdasarkan nomor {n}. Jika lokasi, berbagi, atau judul item berubah setelah ini, permintaan menjadi tidak berlaku.',
  'approval.state.approved.bodyMove': 'Item telah dipindahkan.',
}
