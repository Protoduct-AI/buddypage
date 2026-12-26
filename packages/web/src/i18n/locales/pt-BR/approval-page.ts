import type { approvalPageJa } from '../ja/approval-page'

export const approvalPagePtBr: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': 'Página',
  'approval.title.pageEdit': 'Um agente quer alterar uma página compartilhada publicamente',
  'approval.page.lead':
    'Esta página é compartilhada por um link público. Se você aprovar, as pessoas com o link verão a página alterada, e o código dela será executado para elas.',
  'approval.page.binding':
    'Se o compartilhamento ou o título mudar antes de você aprovar, este pedido não poderá mais ser usado. Ele também não é executado se um texto que ele substitui não estiver mais em exatamente um lugar.',
  'approval.page.bindingVersion':
    'Se o código ou o formato da página mudar de qualquer forma, ou se o compartilhamento ou o título mudar antes de você aprovar, este pedido não poderá mais ser usado.',
  'approval.page.create': 'O formato e o código abaixo são colocados na página vazia.',
  'approval.page.summary': 'Substituir {replaced} · reescrever {rewritten} · formato {format}',
  'approval.page.format': 'Formato: {before} → {after}',
  'approval.page.details': 'Lugares alterados ({n})',
  'approval.page.hunk': 'Lugar {n}',
  'approval.page.line': 'A partir da linha {line}',
  'approval.page.removed': 'Texto removido',
  'approval.page.added': 'Texto adicionado',
  'approval.page.context': 'Ao redor (sem alteração)',
  'approval.page.clipped': '… (encurtado)',
  'approval.page.empty': '(nenhum)',
  'approval.page.coarse':
    'Este lugar é grande demais para ser detalhado: o texto removido e o adicionado também contêm texto sem alteração.',
  'approval.page.spaces':
    'Alterações que são só espaços, e espaços no fim das linhas, são mostrados com “·” para um espaço, “→” para uma tabulação, “↵” para uma quebra de linha, e outros espaços (como espaços não separáveis) no formato ⟦U+00A0⟧.',
  'approval.page.none': 'O código não muda.',
  'approval.page.code':
    'O código é mostrado como texto e não é executado aqui. Se você aprovar, ele será executado dentro de uma área isolada nas telas das pessoas que abrirem a página.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Diagrama Mermaid',
  'approval.state.approved.bodyPage': 'A página foi alterada.',
  'approval.state.notCarriedOut.bodyPage':
    'A aprovação foi recebida, mas não conseguimos confirmar que a alteração foi feita. Abra a página para verificar; se ela não mudou, peça ao agente para solicitar de novo.',
  'approval.invalid.content_changed_page':
    'A página foi alterada depois do pedido, por isso a alteração não pode mais ser aplicada como solicitado (um texto a substituir sumiu ou agora está em mais de um lugar, ou o código ou o formato mudou).',
}
