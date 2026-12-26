import type { importJa } from '../ja/import'

export const importPtBr: Partial<Record<keyof typeof importJa, string>> = {
  'import.tile': 'Importar',
  'import.tile.desc': 'De Markdown ou Word',
  'import.menu': 'Importar de um arquivo…',
  'import.title': 'Importar de um arquivo',
  'import.desc': 'Crie um novo documento a partir de Markdown (.md) ou Word (.docx). Até 5 MB.',
  'import.choose': 'Escolher um arquivo',
  'import.drop': 'Você também pode soltar um arquivo aqui',
  'import.formats': 'Um pacote Markdown exportado (.zip) também funciona.',
  'import.reading': 'Lendo o arquivo…',
  'import.creating': 'Criando o documento…',
  'import.images': 'Enviando imagens ({done} / {total})…',
  'import.writing': 'Escrevendo o texto…',
  'import.done': '“{title}” criado',
  'import.doneShort': 'Importado',
  'import.droppedHead': 'Estes itens não puderam ser trazidos como estavam:',
  'import.open': 'Abrir o documento',
  'import.close': 'Fechar',
  'import.again': 'Escolher outro arquivo',
  'import.untitled': 'Documento sem título',
  'import.error.tooLarge': 'Não é possível importar arquivos com mais de 5 MB.',
  'import.error.unsupported': 'Este tipo de arquivo não pode ser importado. Escolha Markdown (.md) ou Word (.docx).',
  'import.error.broken': 'Não foi possível ler o arquivo. Ele pode estar danificado ou em outro formato.',
  'import.error.tooBigUnzipped':
    'Ele fica grande demais ao ser descompactado (até 50 MB), por isso não pode ser importado.',
  'import.error.tooManyFiles': 'O arquivo contém partes demais, por isso não pode ser importado.',
  'import.error.noMarkdownInZip': 'O zip deve conter exatamente um arquivo Markdown.',
  'import.error.tooLong': 'O texto é longo demais (até 200.000 caracteres). Importe-o em partes.',
  'import.error.forbidden': 'Você não pode criar documentos aqui.',
  'import.error.rateLimited': 'Muitas alterações em pouco tempo. Aguarde cerca de um minuto e tente novamente.',
  'import.error.failed': 'Não foi possível importar. Tente novamente.',
  'import.dropped.unknownPart':
    '{count, plural, one {# parte desconhecida removida} other {# partes desconhecidas removidas}} (scripts, incorporações, formulários etc.)',
  'import.dropped.unsafeLink':
    '{count, plural, one {# link inseguro removido} other {# links inseguros removidos}} (o texto foi mantido)',
  'import.dropped.wordPart':
    'Não foi possível ler {count, plural, one {# estilo ou parte do Word} other {# estilos ou partes do Word}}',
  'import.dropped.block':
    '{count, plural, one {# bloco removido} other {# blocos removidos}} por estar fora das regras do documento (aninhamento profundo demais, por exemplo)',
  'import.dropped.mention': '{count, plural, one {# menção convertida} other {# menções convertidas}} no texto “@”',
  'import.dropped.imageExternal':
    '{count, plural, one {# imagem de endereço externo não foi baixada e virou link} other {# imagens de endereços externos não foram baixadas e viraram links}}',
  'import.dropped.imageMissing':
    '{count, plural, one {# imagem que não estava no arquivo ficou de fora} other {# imagens que não estavam no arquivo ficaram de fora}}',
  'import.dropped.imageUnsupported':
    '{count, plural, one {# imagem em formato não aceito ficou de fora} other {# imagens em formatos não aceitos ficaram de fora}} (só PNG, JPEG, GIF, WebP, AVIF)',
  'import.dropped.imageTooLarge':
    '{count, plural, one {# imagem com mais de 10 MB ficou de fora} other {# imagens com mais de 10 MB ficaram de fora}}',
  'import.dropped.imageTooMany':
    '{count, plural, one {# imagem ficou de fora} other {# imagens ficaram de fora}}: até 100 por importação',
  'import.dropped.imageFailed': 'Não foi possível enviar {count, plural, one {# imagem} other {# imagens}}',
  'import.dropped.converted':
    '{count, plural, one {# parte não suportada convertida} other {# partes não suportadas convertidas}} em texto (HTML, notas de rodapé etc.)',
}
