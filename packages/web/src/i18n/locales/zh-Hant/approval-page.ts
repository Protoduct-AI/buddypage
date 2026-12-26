import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageZhHant: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': '頁面',
  'approval.title.pageEdit': '代理程式希望變更一個公開共用的頁面',
  'approval.page.lead':
    '此頁面已透過公開連結共用。如果您核准，知道連結的人將看到變更後的頁面，其程式碼也會在他們的裝置上執行。',
  'approval.page.binding':
    '如果在您核准之前共用或標題發生變更，此要求將無法再使用。如果要替換的文字不再恰好只出現在一處，也不會執行。',
  'approval.page.bindingVersion':
    '如果在您核准之前頁面原始碼或格式有任何變更，或者共用或標題發生變更，此要求將無法再使用。',
  'approval.page.create': '下方的格式和原始碼將放入空白頁面。',
  'approval.page.summary': '替換 {replaced} · 改寫 {rewritten} · 格式 {format}',
  'approval.page.format': '格式：{before} → {after}',
  'approval.page.details': '變更的位置（{n}）',
  'approval.page.hunk': '位置 {n}',
  'approval.page.line': '從第 {line} 行開始',
  'approval.page.removed': '刪除的文字',
  'approval.page.added': '新增的文字',
  'approval.page.context': '周圍內容（未變更）',
  'approval.page.clipped': '…（已縮短）',
  'approval.page.empty': '（無）',
  'approval.page.coarse': '此位置範圍太大，無法進一步縮小：刪除和新增的文字中也包含未變更的文字。',
  'approval.page.spaces':
    '僅涉及空格的變更以及行尾的空格，將以「·」表示空格、「→」表示 Tab 字元、「↵」表示換行，其他空格（如不換行空格）以 ⟦U+00A0⟧ 的形式顯示。',
  'approval.page.none': '原始碼不會變更。',
  'approval.page.code':
    '原始碼以文字形式顯示，不會在此處執行。如果您核准，它將在開啟該頁面的人的螢幕上，在隔離的框架內執行。',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Mermaid 圖表',
  'approval.state.approved.bodyPage': '頁面已變更。',
  'approval.state.notCarriedOut.bodyPage':
    '已收到核准，但無法確認變更是否已完成。請開啟頁面查看；如果沒有變更，請讓代理程式重新提出要求。',
  'approval.invalid.content_changed_page':
    '要求之後頁面已被變更，因此無法再按要求套用變更（要替換的文字已不存在或現在出現在多處，或者原始碼或格式已變更）。',
}
