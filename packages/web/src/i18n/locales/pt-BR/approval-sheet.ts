import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetPtBr: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': 'Planilha',
  'approval.title.sheetEdit': 'Um agente quer alterar uma planilha compartilhada publicamente',
  'approval.sheet.lead':
    'Esta planilha é compartilhada por um link público. Se você aprovar, as pessoas com o link também verão a planilha alterada.',
  'approval.sheet.binding':
    'Se uma célula que ele escreve, as linhas ou colunas de uma planilha que ele usa, ou uma planilha que ele renomeia ou exclui mudar, ou se o compartilhamento ou o título mudar antes de você aprovar, este pedido não poderá mais ser usado.',
  'approval.sheet.create': 'Tudo o que está abaixo é colocado na planilha vazia.',
  'approval.sheet.summary':
    'Células {cells} · formatos {formats} · linhas +{rowsIn}/−{rowsOut} · colunas +{colsIn}/−{colsOut} · planilhas +{sheetsIn}/renomeadas {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': 'O que muda ({n})',
  'approval.sheet.row': 'Alteração {n}',
  'approval.sheet.none': 'Nada muda.',
  'approval.sheet.what.value': 'Conteúdo da célula',
  'approval.sheet.what.format': 'Formato de número',
  'approval.sheet.what.style': 'Estilo da célula',
  'approval.sheet.what.column_width': 'Largura da coluna',
  'approval.sheet.noStyle': 'Sem estilo',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': 'Estilos {styles} · larguras de coluna {widths}',
  'approval.sheet.what.insert_rows': 'Inserir linhas',
  'approval.sheet.what.delete_rows': 'Excluir linhas',
  'approval.sheet.what.insert_columns': 'Inserir colunas',
  'approval.sheet.what.delete_columns': 'Excluir colunas',
  'approval.sheet.what.add_sheet': 'Adicionar uma planilha',
  'approval.sheet.what.rename_sheet': 'Renomear uma planilha',
  'approval.sheet.what.delete_sheet': 'Excluir uma planilha',
  'approval.sheet.what.clear_marks': 'Remover as marcas “não é possível calcular”',
  'approval.sheet.lost': '{n} células com conteúdo são excluídas junto.',
  'approval.sheet.marks': '{n} marcas',
  'approval.sheet.empty': '(vazio)',
  'approval.sheet.general': 'Geral',
  'approval.state.approved.bodySheet': 'A planilha foi alterada.',
  'approval.state.notCarriedOut.bodySheet':
    'A aprovação foi recebida, mas não conseguimos confirmar que a alteração foi feita. Abra a planilha para verificar e, se ela não mudou, peça ao agente para solicitar de novo.',
  'approval.invalid.content_changed_sheet':
    'Depois do pedido, uma célula que ele escreve, as linhas ou colunas de uma planilha que ele usa, ou uma planilha que ele renomeia ou exclui foi alterada.',
}
