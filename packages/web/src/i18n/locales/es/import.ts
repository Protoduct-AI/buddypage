import type { importJa } from '../ja/import'

export const importEs: Partial<Record<keyof typeof importJa, string>> = {
  'import.tile': 'Importar',
  'import.tile.desc': 'Desde Markdown o Word',
  'import.menu': 'Importar desde un archivo…',
  'import.title': 'Importar desde un archivo',
  'import.desc': 'Cree un documento nuevo desde Markdown (.md) o Word (.docx). Hasta 5 MB.',
  'import.choose': 'Elegir un archivo',
  'import.drop': 'También puede soltar un archivo aquí',
  'import.formats': 'También funciona un paquete de Markdown exportado (.zip).',
  'import.reading': 'Leyendo el archivo…',
  'import.creating': 'Creando el documento…',
  'import.images': 'Subiendo imágenes ({done} / {total})…',
  'import.writing': 'Escribiendo el texto…',
  'import.done': 'Se creó “{title}”',
  'import.doneShort': 'Importado',
  'import.droppedHead': 'Esto no se pudo traer tal como estaba:',
  'import.open': 'Abrir el documento',
  'import.close': 'Cerrar',
  'import.again': 'Elegir otro archivo',
  'import.untitled': 'Documento sin título',
  'import.error.tooLarge': 'No se pueden importar archivos de más de 5 MB.',
  'import.error.unsupported': 'Este tipo de archivo no se puede importar. Elija Markdown (.md) o Word (.docx).',
  'import.error.broken': 'No se pudo leer el archivo. Puede estar dañado o tener otro formato.',
  'import.error.tooBigUnzipped':
    'Es demasiado grande una vez descomprimido (hasta 50 MB), así que no se puede importar.',
  'import.error.tooManyFiles': 'El archivo contiene demasiadas partes, así que no se puede importar.',
  'import.error.noMarkdownInZip': 'El zip debe contener exactamente un archivo Markdown.',
  'import.error.tooLong': 'El texto es demasiado largo (hasta 200.000 caracteres). Impórtelo por partes.',
  'import.error.forbidden': 'No puede crear documentos aquí.',
  'import.error.rateLimited': 'Demasiados cambios en poco tiempo. Espere un minuto y vuelva a intentarlo.',
  'import.error.failed': 'No se pudo importar. Vuelva a intentarlo.',
  'import.dropped.unknownPart':
    'Se quitó {count, plural, one {# parte desconocida} other {# partes desconocidas}} (scripts, contenido incrustado, formularios, etc.)',
  'import.dropped.unsafeLink':
    'Se quitó {count, plural, one {# enlace no seguro} other {# enlaces no seguros}} (se conservó el texto)',
  'import.dropped.wordPart':
    'No se pudo leer {count, plural, one {# estilo o parte de Word} other {# estilos o partes de Word}}',
  'import.dropped.block':
    'Se quitó {count, plural, one {# bloque} other {# bloques}} fuera de las reglas del documento (por ejemplo, anidado demasiado)',
  'import.dropped.mention': 'Se convirtió {count, plural, one {# mención} other {# menciones}} en el texto “@”',
  'import.dropped.imageExternal':
    'No se descargó {count, plural, one {# imagen} other {# imágenes}} de direcciones externas; se convirtieron en enlaces',
  'import.dropped.imageMissing':
    'Se omitió {count, plural, one {# imagen} other {# imágenes}} que no estaban en el archivo',
  'import.dropped.imageUnsupported':
    'Se omitió {count, plural, one {# imagen} other {# imágenes}} en formatos que no aceptamos (solo PNG, JPEG, GIF, WebP, AVIF)',
  'import.dropped.imageTooLarge': 'Se omitió {count, plural, one {# imagen} other {# imágenes}} de más de 10 MB',
  'import.dropped.imageTooMany':
    'Se omitió {count, plural, one {# imagen} other {# imágenes}}: hasta 100 por importación',
  'import.dropped.imageFailed': 'No se pudo subir {count, plural, one {# imagen} other {# imágenes}}',
  'import.dropped.converted':
    'Se convirtió en texto {count, plural, one {# elemento no compatible} other {# elementos no compatibles}} (HTML, notas al pie, etc.)',
}
