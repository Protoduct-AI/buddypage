import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageZhHans: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': '页面',
  'approval.title.pageEdit': '智能体希望更改一个公开共享的页面',
  'approval.page.lead':
    '此页面已通过公开链接共享。如果您批准，知道链接的人将看到更改后的页面，其代码也会在他们那里运行。',
  'approval.page.binding':
    '如果在您批准之前共享或标题发生变更，此请求将无法再使用。如果要替换的文字不再恰好只出现在一处，也不会执行。',
  'approval.page.bindingVersion':
    '如果在您批准之前页面源代码或格式有任何变更，或者共享或标题发生变更，此请求将无法再使用。',
  'approval.page.create': '下方的格式和源代码将放入空白页面。',
  'approval.page.summary': '替换 {replaced} · 改写 {rewritten} · 格式 {format}',
  'approval.page.format': '格式：{before} → {after}',
  'approval.page.details': '更改的位置（{n}）',
  'approval.page.hunk': '位置 {n}',
  'approval.page.line': '从第 {line} 行开始',
  'approval.page.removed': '删除的文字',
  'approval.page.added': '添加的文字',
  'approval.page.context': '周围内容（未更改）',
  'approval.page.clipped': '…（已缩短）',
  'approval.page.empty': '（无）',
  'approval.page.coarse': '此位置范围太大，无法进一步缩小：删除和添加的文字中也包含未更改的文字。',
  'approval.page.spaces':
    '仅涉及空格的更改以及行尾的空格，将以“·”表示空格、“→”表示制表符、“↵”表示换行，其他空格（如不换行空格）以 ⟦U+00A0⟧ 的形式显示。',
  'approval.page.none': '源代码不会更改。',
  'approval.page.code':
    '源代码以文本形式显示，不会在此处运行。如果您批准，它将在打开该页面的人的屏幕上，在隔离的框架内运行。',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Mermaid 图表',
  'approval.state.approved.bodyPage': '页面已更改。',
  'approval.state.notCarriedOut.bodyPage':
    '已收到批准，但无法确认更改是否已完成。请打开页面查看；如果没有更改，请让智能体重新发出请求。',
  'approval.invalid.content_changed_page':
    '请求之后页面已被更改，因此无法再按请求应用更改（要替换的文字已不存在或现在出现在多处，或者源代码或格式已更改）。',
}
