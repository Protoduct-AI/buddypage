import type { compactJa } from '../ja/compact'

export const compactZhHant: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': '壓縮',
  'compact.hint': '丟棄編輯紀錄，只保留目前內容。之前的內容會保留在「版本」中。',
  'compact.busy': '正在壓縮…',
  'compact.done': '已壓縮。目前內容沒有變化。',
  'compact.tooSoon': '剛剛已壓縮過。請稍等片刻後重試。',
  'compact.nothing': '這裡還沒有任何內容。',
  'compact.failed': '無法壓縮。未做任何變更。',
  'compact.rebased.title': '部分變更無法重新套用',
  'compact.rebased.body':
    '在壓縮期間，您的 {count} 項變更（插入或刪除列和欄、寫入已不存在的位置等）無法重新套用。如有需要，請重新進行這些變更。',
  'compact.dismiss': '關閉',
  'compact.slides.near': '此簡報的編輯紀錄越來越大。壓縮後只保留目前內容。',
  'compact.slides.full': '此簡報的編輯紀錄已滿。請壓縮或建立副本以繼續。',
}
