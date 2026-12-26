import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetZhHant: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': '試算表',
  'approval.title.sheetEdit': '代理程式希望變更一份公開共用的試算表',
  'approval.sheet.lead': '此試算表已透過公開連結共用。如果您核准，知道連結的人也會看到變更後的試算表。',
  'approval.sheet.binding':
    '如果在您核准之前，它要寫入的儲存格、它使用的工作表的列或欄、它要重新命名或刪除的工作表發生變更，或者共用或標題發生變更，此要求將無法再使用。',
  'approval.sheet.create': '下方的所有內容都將放入空白試算表。',
  'approval.sheet.summary':
    '儲存格 {cells} · 格式 {formats} · 列 +{rowsIn}/−{rowsOut} · 欄 +{colsIn}/−{colsOut} · 工作表 +{sheetsIn}/重新命名 {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': '變更內容（{n}）',
  'approval.sheet.row': '變更 {n}',
  'approval.sheet.none': '沒有任何變更。',
  'approval.sheet.what.value': '儲存格內容',
  'approval.sheet.what.format': '數字格式',
  'approval.sheet.what.style': '儲存格樣式',
  'approval.sheet.what.column_width': '欄寬',
  'approval.sheet.noStyle': '無樣式',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': '樣式 {styles} · 欄寬 {widths}',
  'approval.sheet.what.insert_rows': '插入列',
  'approval.sheet.what.delete_rows': '刪除列',
  'approval.sheet.what.insert_columns': '插入欄',
  'approval.sheet.what.delete_columns': '刪除欄',
  'approval.sheet.what.add_sheet': '新增工作表',
  'approval.sheet.what.rename_sheet': '重新命名工作表',
  'approval.sheet.what.delete_sheet': '刪除工作表',
  'approval.sheet.what.clear_marks': '移除「無法計算」標記',
  'approval.sheet.lost': '{n} 個有內容的儲存格將隨之刪除。',
  'approval.sheet.marks': '{n} 個標記',
  'approval.sheet.empty': '（空）',
  'approval.sheet.general': '一般',
  'approval.state.approved.bodySheet': '試算表已變更。',
  'approval.state.notCarriedOut.bodySheet':
    '已收到核准，但無法確認變更是否已完成。請開啟試算表查看；如果沒有變更，請讓代理程式重新提出要求。',
  'approval.invalid.content_changed_sheet':
    '要求之後，它要寫入的儲存格、它使用的工作表的列或欄、或它要重新命名或刪除的工作表發生了變更。',
}
