import type { importJa } from '../ja/import'

export const importFr: Partial<Record<keyof typeof importJa, string>> = {
  'import.tile': 'Importer',
  'import.tile.desc': 'Depuis Markdown ou Word',
  'import.menu': 'Importer depuis un fichier…',
  'import.title': 'Importer depuis un fichier',
  'import.desc': 'Créez un nouveau document à partir de Markdown (.md) ou Word (.docx). Jusqu’à 5 Mo.',
  'import.choose': 'Choisir un fichier',
  'import.drop': 'Vous pouvez aussi déposer un fichier ici',
  'import.formats': 'Un lot Markdown exporté (.zip) fonctionne aussi.',
  'import.reading': 'Lecture du fichier…',
  'import.creating': 'Création du document…',
  'import.images': 'Envoi des images ({done} / {total})…',
  'import.writing': 'Écriture du texte…',
  'import.done': '« {title} » créé',
  'import.doneShort': 'Importé',
  'import.droppedHead': 'Ces éléments n’ont pas pu être importés tels quels :',
  'import.open': 'Ouvrir le document',
  'import.close': 'Fermer',
  'import.again': 'Choisir un autre fichier',
  'import.untitled': 'Document sans titre',
  'import.error.tooLarge': 'Les fichiers de plus de 5 Mo ne peuvent pas être importés.',
  'import.error.unsupported': 'Ce type de fichier ne peut pas être importé. Choisissez Markdown (.md) ou Word (.docx).',
  'import.error.broken': 'Impossible de lire le fichier. Il est peut-être endommagé ou dans un autre format.',
  'import.error.tooBigUnzipped':
    'Il est trop volumineux une fois décompressé (jusqu’à 50 Mo), il ne peut donc pas être importé.',
  'import.error.tooManyFiles': 'Le fichier contient trop d’éléments, il ne peut donc pas être importé.',
  'import.error.noMarkdownInZip': 'Le zip doit contenir exactement un fichier Markdown.',
  'import.error.tooLong': 'Le texte est trop long (jusqu’à 200 000 caractères). Importez-le en plusieurs parties.',
  'import.error.forbidden': 'Vous ne pouvez pas créer de documents ici.',
  'import.error.rateLimited': 'Trop de modifications en peu de temps. Patientez environ une minute, puis réessayez.',
  'import.error.failed': 'Impossible d’importer. Veuillez réessayer.',
  'import.dropped.unknownPart':
    '{count, plural, one {# élément inconnu retiré} other {# éléments inconnus retirés}} (scripts, intégrations, formulaires, etc.)',
  'import.dropped.unsafeLink':
    '{count, plural, one {# lien non sûr retiré} other {# liens non sûrs retirés}} (le texte a été conservé)',
  'import.dropped.wordPart':
    'Impossible de lire {count, plural, one {# style ou élément Word} other {# styles ou éléments Word}}',
  'import.dropped.block':
    '{count, plural, one {# bloc retiré} other {# blocs retirés}} car hors des règles du document (imbrication trop profonde, par exemple)',
  'import.dropped.mention':
    '{count, plural, one {# mention transformée} other {# mentions transformées}} en texte « @ »',
  'import.dropped.imageExternal':
    '{count, plural, one {# image non récupérée} other {# images non récupérées}} depuis des adresses externes ; remplacées par des liens',
  'import.dropped.imageMissing':
    '{count, plural, one {# image absente du fichier ignorée} other {# images absentes du fichier ignorées}}',
  'import.dropped.imageUnsupported':
    '{count, plural, one {# image ignorée} other {# images ignorées}} dans des formats non acceptés (PNG, JPEG, GIF, WebP, AVIF uniquement)',
  'import.dropped.imageTooLarge':
    '{count, plural, one {# image de plus de 10 Mo ignorée} other {# images de plus de 10 Mo ignorées}}',
  'import.dropped.imageTooMany':
    '{count, plural, one {# image ignorée} other {# images ignorées}} : 100 au maximum par importation',
  'import.dropped.imageFailed': 'Impossible d’envoyer {count, plural, one {# image} other {# images}}',
  'import.dropped.converted':
    '{count, plural, one {# élément non pris en charge transformé} other {# éléments non pris en charge transformés}} en texte (HTML, notes de bas de page, etc.)',
}
