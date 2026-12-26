import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetKo: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': '시트',
  'approval.title.sheetEdit': '에이전트가 공개 공유된 시트를 변경하려고 합니다',
  'approval.sheet.lead':
    '이 시트는 공개 링크로 공유되어 있습니다. 승인하면 링크가 있는 사람에게도 변경된 시트가 표시됩니다.',
  'approval.sheet.binding':
    '승인하기 전에 요청이 쓰는 셀, 사용하는 시트의 행 또는 열, 이름을 바꾸거나 삭제하는 시트가 변경되거나, 공유 또는 제목이 변경되면 이 요청은 더 이상 사용할 수 없습니다.',
  'approval.sheet.create': '아래의 모든 내용이 빈 시트에 배치됩니다.',
  'approval.sheet.summary':
    '셀 {cells} · 서식 {formats} · 행 +{rowsIn}/−{rowsOut} · 열 +{colsIn}/−{colsOut} · 시트 +{sheetsIn}/이름 변경 {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': '변경 내용({n})',
  'approval.sheet.row': '변경 {n}',
  'approval.sheet.none': '변경되는 내용이 없습니다.',
  'approval.sheet.what.value': '셀 내용',
  'approval.sheet.what.format': '표시 형식',
  'approval.sheet.what.style': '셀 스타일',
  'approval.sheet.what.column_width': '열 너비',
  'approval.sheet.noStyle': '스타일 없음',
  'approval.sheet.px': '{n}px',
  'approval.sheet.summaryLooks': '스타일 {styles} · 열 너비 {widths}',
  'approval.sheet.what.insert_rows': '행 삽입',
  'approval.sheet.what.delete_rows': '행 삭제',
  'approval.sheet.what.insert_columns': '열 삽입',
  'approval.sheet.what.delete_columns': '열 삭제',
  'approval.sheet.what.add_sheet': '시트 추가',
  'approval.sheet.what.rename_sheet': '시트 이름 변경',
  'approval.sheet.what.delete_sheet': '시트 삭제',
  'approval.sheet.what.clear_marks': '“계산할 수 없음” 표시 제거',
  'approval.sheet.lost': '내용이 있는 셀 {n}개가 함께 삭제됩니다.',
  'approval.sheet.marks': '표시 {n}개',
  'approval.sheet.empty': '(비어 있음)',
  'approval.sheet.general': '일반',
  'approval.state.approved.bodySheet': '시트가 변경되었습니다.',
  'approval.state.notCarriedOut.bodySheet':
    '승인을 받았지만 변경이 이루어졌는지 확인할 수 없습니다. 시트를 열어 확인하고, 변경되지 않았다면 에이전트에게 다시 요청해 달라고 하세요.',
  'approval.invalid.content_changed_sheet':
    '요청 후에 요청이 쓰는 셀, 사용하는 시트의 행 또는 열, 이름을 바꾸거나 삭제하는 시트가 변경되었습니다.',
}
