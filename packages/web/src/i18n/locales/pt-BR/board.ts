import type { boardJa } from '../ja/board'

export const boardPtBr: Partial<Record<keyof typeof boardJa, string>> = {
  'board.canvas.loading': 'Preparando o quadro branco…',
  'board.canvas.failed': 'Não foi possível carregar o quadro branco.',
  'board.canvas.retry': 'Carregar novamente',
  'board.notice.unsupported': 'Incorporações e imagens ainda não podem ir para um quadro branco. Elas foram retiradas.',
  'board.notice.invalid':
    'Não foi possível salvar uma alteração (por exemplo, era grande demais), por isso ela foi desfeita.',
  'board.notice.linkRemoved': 'Links que não são http, https ou mailto foram retirados.',
  'board.unsent.title': 'Algumas alterações não foram salvas',
  'board.unsent.body':
    '{count, plural, one {# alteração não chegou à sala, por isso o quadro branco voltou ao que a sala tem. As palavras dela estão guardadas abaixo.} other {# alterações não chegaram à sala, por isso o quadro branco voltou ao que a sala tem. As palavras delas estão guardadas abaixo.}}',
  'board.unsent.label': 'Palavras que não foram salvas',
  'board.unsent.dismiss': 'Fechar',
  'board.public.label': 'Quadro branco (somente leitura)',
  'board.toolbar.label': 'Ferramentas do quadro branco',
  'board.toolbar.hint':
    'Passe de uma ferramenta a outra com as setas para a esquerda e para a direita. Esc volta ao quadro branco.',
  'board.tool.selection': 'Selecionar',
  'board.tool.hand': 'Mão (mover o quadro branco)',
  'board.tool.text': 'Texto',
  'board.tool.frame': 'Moldura (seção)',
  'board.tool.note': 'Nota adesiva',
  'board.tool.freedraw': 'Caneta',
  'board.tool.shape': 'Forma ({shape})',
  'board.tool.shapeMenu': 'Escolher uma forma',
  'board.tool.arrow': 'Seta',
  'board.shape.rectangle': 'Retângulo',
  'board.shape.ellipse': 'Elipse',
  'board.shape.diamond': 'Losango',
  'board.empty.title': 'Este quadro branco está vazio',
  'board.empty.body':
    'Escolha uma nota adesiva ou uma forma na barra abaixo e clique onde ela deve ficar. Um agente também pode organizar as coisas aqui para você.',
  'board.agent.writing': '{name} está escrevendo',
  'board.agent.done': 'Concluído',
  'board.agent.doneLong': '{name} terminou de escrever',
  'board.agent.unnamed': 'Agente',
  'board.capacity.nearTitle': 'Este quadro branco está quase cheio',
  'board.capacity.nearBody':
    'O histórico de edição chegou a 80 % do limite. Compacte-o para manter só o que está aqui agora e continuar desenhando (ele também é compactado automaticamente quando ninguém está desenhando).',
  'board.capacity.fullTitle': 'Este quadro branco está cheio',
  'board.capacity.fullBody':
    'Não é possível escrever mais nada nele. Compacte-o ou duplique-o para continuar desenhando a partir do que está aqui agora.',
  'board.capacity.duplicate': 'Duplicar e continuar',
  'board.capacity.dismiss': 'Fechar',
  'board.capacity.failed': 'Não foi possível duplicar o quadro branco. Aguarde um momento e tente novamente.',
  'board.comments.add': 'Adicionar um comentário',
  'board.comments.addHint':
    'No elemento selecionado; sem nada selecionado, onde você clicar (com o teclado, no meio da visualização). Ctrl/⌘+Alt+M',
  'board.comments.pick': 'Clique no elemento ou no ponto a comentar. Pressione Esc para parar.',
  'board.comments.pin': '{count, plural, one {# comentário} other {# comentários}}: {author} “{text}”',
  'board.comments.pinNoText': '{count, plural, one {# comentário} other {# comentários}}',
}
