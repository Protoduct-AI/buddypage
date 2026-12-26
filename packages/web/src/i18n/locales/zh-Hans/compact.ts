import type { compactJa } from '../ja/compact'

export const compactZhHans: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': '压缩',
  'compact.hint': '丢弃编辑记录，只保留当前内容。之前的内容会保留在“版本”中。',
  'compact.busy': '正在压缩…',
  'compact.done': '已压缩。当前内容没有变化。',
  'compact.tooSoon': '刚刚已压缩过。请稍等片刻后重试。',
  'compact.nothing': '这里还没有任何内容。',
  'compact.failed': '无法压缩。未做任何更改。',
  'compact.rebased.title': '部分更改无法重新应用',
  'compact.rebased.body':
    '在压缩期间，您的 {count} 项更改（插入或删除行和列、写入已不存在的位置等）无法重新应用。如有需要，请重新进行这些更改。',
  'compact.dismiss': '关闭',
  'compact.slides.near': '这些幻灯片的编辑记录越来越大。压缩后只保留当前内容。',
  'compact.slides.full': '这些幻灯片的编辑记录已满。请压缩或创建副本以继续。',
}
