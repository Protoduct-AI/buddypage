import type { compactJa } from '../ja/compact'

export const compactPtBr: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': 'Compactar',
  'compact.hint':
    'Descarta o histórico de edição e mantém só o que está aqui agora. O conteúdo anterior continua em Versões.',
  'compact.busy': 'Compactando…',
  'compact.done': 'Compactado. O que está aqui agora não mudou.',
  'compact.tooSoon': 'Isto foi compactado há pouco. Aguarde um pouco e tente novamente.',
  'compact.nothing': 'Ainda não há nada aqui.',
  'compact.failed': 'Não foi possível compactar. Nada foi alterado.',
  'compact.rebased.title': 'Algumas alterações não puderam ser reaplicadas',
  'compact.rebased.body':
    'Enquanto isto era compactado, {count} das suas alterações (inserir ou excluir linhas e colunas, escrever em lugares que não existem mais etc.) não puderam ser reaplicadas. Faça-as de novo se precisar delas.',
  'compact.dismiss': 'Fechar',
  'compact.slides.near':
    'O histórico de edição destes slides está ficando grande. Compacte para manter só o que está aqui agora.',
  'compact.slides.full': 'O histórico de edição destes slides está cheio. Compacte ou faça uma cópia para continuar.',
}
