import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetZhHans: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': '表格',
  'approval.title.sheetEdit': '智能体希望更改一份公开共享的表格',
  'approval.sheet.lead': '此表格已通过公开链接共享。如果您批准，知道链接的人也会看到更改后的表格。',
  'approval.sheet.binding':
    '如果在您批准之前，它要写入的单元格、它使用的工作表的行或列、它要重命名或删除的工作表发生变更，或者共享或标题发生变更，此请求将无法再使用。',
  'approval.sheet.create': '下方的所有内容都将放入空白表格。',
  'approval.sheet.summary':
    '单元格 {cells} · 格式 {formats} · 行 +{rowsIn}/−{rowsOut} · 列 +{colsIn}/−{colsOut} · 工作表 +{sheetsIn}/重命名 {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': '更改内容（{n}）',
  'approval.sheet.row': '更改 {n}',
  'approval.sheet.none': '没有任何更改。',
  'approval.sheet.what.value': '单元格内容',
  'approval.sheet.what.format': '数字格式',
  'approval.sheet.what.style': '单元格样式',
  'approval.sheet.what.column_width': '列宽',
  'approval.sheet.noStyle': '无样式',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': '样式 {styles} · 列宽 {widths}',
  'approval.sheet.what.insert_rows': '插入行',
  'approval.sheet.what.delete_rows': '删除行',
  'approval.sheet.what.insert_columns': '插入列',
  'approval.sheet.what.delete_columns': '删除列',
  'approval.sheet.what.add_sheet': '添加工作表',
  'approval.sheet.what.rename_sheet': '重命名工作表',
  'approval.sheet.what.delete_sheet': '删除工作表',
  'approval.sheet.what.clear_marks': '移除“无法计算”标记',
  'approval.sheet.lost': '{n} 个有内容的单元格将随之删除。',
  'approval.sheet.marks': '{n} 个标记',
  'approval.sheet.empty': '（空）',
  'approval.sheet.general': '常规',
  'approval.state.approved.bodySheet': '表格已更改。',
  'approval.state.notCarriedOut.bodySheet':
    '已收到批准，但无法确认更改是否已完成。请打开表格查看；如果没有更改，请让智能体重新发出请求。',
  'approval.invalid.content_changed_sheet':
    '请求之后，它要写入的单元格、它使用的工作表的行或列、或它要重命名或删除的工作表发生了变更。',
}
