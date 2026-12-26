import type { approvalSlidesJa } from '../ja/approval-slides'

export const approvalSlidesPtBr: Partial<Record<keyof typeof approvalSlidesJa, string>> = {
  'approval.kind.slides': 'Slides',
  'approval.title.slidesEdit': 'Um agente quer alterar uma apresentação compartilhada publicamente',
  'approval.slides.lead':
    'Esta apresentação é compartilhada por um link público. Se você aprovar, as pessoas com o link também verão os slides alterados.',
  'approval.slides.binding':
    'Se um slide ou espaço que ele indica, ou um slide depois do qual ele coloca algo, mudar ou for excluído, ou se o compartilhamento ou o título mudar antes de você aprovar, este pedido não poderá mais ser usado.',
  'approval.slides.create': 'Todos os slides abaixo são colocados na apresentação vazia.',
  'approval.slides.summary': 'Adicionar {added} · alterar {edited} · reordenar {moved} · excluir {deleted}',
  'approval.slides.details': 'Slides que mudam ({n})',
  'approval.slides.row': 'Alteração de slide {n}',
  'approval.slides.number': 'Slide {n}',
  'approval.slides.none': 'Nenhum slide muda.',
  'approval.slides.change.add': 'Adicionar',
  'approval.slides.change.edit': 'Alterar',
  'approval.slides.change.move': 'Reordenar',
  'approval.slides.change.delete': 'Excluir',
  'approval.slides.layoutChange': 'Layout: {before} → {after}',
  'approval.slides.moved': 'A posição dele na ordem muda.',
  'approval.slides.empty': '(vazio)',
  'approval.slides.hiddenSlot':
    'Espaço oculto (este layout não o mostra, mas o conteúdo é mantido e aparece quando o layout muda)',
  'approval.slides.slot.title': 'Título',
  'approval.slides.slot.subtitle': 'Subtítulo',
  'approval.slides.slot.body': 'Corpo',
  'approval.slides.slot.body2': 'Corpo (direita)',
  'approval.slides.slot.image': 'Imagem',
  'approval.slides.slot.notes': 'Anotações do apresentador',
  'approval.slides.chapter': 'Capítulo',
  'approval.slides.layout.title': 'Título',
  'approval.slides.layout.section': 'Seção',
  'approval.slides.layout.content': 'Título e corpo',
  'approval.slides.layout.two_column': 'Duas colunas',
  'approval.slides.layout.image_left': 'Imagem à esquerda',
  'approval.slides.layout.image_right': 'Imagem à direita',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'Código HTML (o que muda)',
  'approval.slides.deck': 'Apresentação inteira (tema e CSS compartilhado)',
  'approval.slides.css': 'CSS compartilhado (o que muda)',
  'approval.slides.themeDefault': '(padrão)',
  'approval.slides.theme.colors': 'Cores',
  'approval.slides.theme.fonts': 'Fontes',
  'approval.slides.theme.space': 'Espaçamento',
  'approval.slides.theme.radius': 'Arredondamento dos cantos',
  'approval.state.approved.bodySlides': 'A apresentação foi alterada.',
  'approval.state.notCarriedOut.bodySlides':
    'A aprovação foi recebida, mas não conseguimos confirmar que a alteração foi feita. Abra a apresentação para verificar e, se ela não mudou, peça ao agente para solicitar de novo.',
  'approval.invalid.content_changed_slides':
    'Depois do pedido, um slide ou espaço que ele indica, ou um slide depois do qual ele coloca algo, foi reescrito, movido ou excluído.',
  'approval.slides.layoutRemoved':
    'Este pedido grava layouts de slide que não existem mais. Mesmo aprovado, ele não pode ser realizado. Peça ao agente para refazer o pedido com slides HTML.',
}
