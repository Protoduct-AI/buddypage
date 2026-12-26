import type { importJa } from '../ja/import'

export const importEn: Record<keyof typeof importJa, string> = {
  'import.tile': 'Import',
  'import.tile.desc': 'From Markdown or Word',
  'import.menu': 'Import from a file…',
  'import.title': 'Import from a file',
  'import.desc': 'Make a new document from Markdown (.md) or Word (.docx). Up to 5 MB.',
  'import.choose': 'Choose a file',
  'import.drop': 'You can also drop a file here',
  'import.formats': 'An exported Markdown bundle (.zip) also works.',
  'import.reading': 'Reading the file…',
  'import.creating': 'Creating the document…',
  'import.images': 'Uploading images ({done} / {total})…',
  'import.writing': 'Writing the text…',
  'import.done': 'Created “{title}”',
  'import.doneShort': 'Imported',
  'import.droppedHead': 'These could not be brought in as they were:',
  'import.open': 'Open the document',
  'import.close': 'Close',
  'import.again': 'Choose another file',
  'import.untitled': 'Untitled document',
  'import.error.tooLarge': 'Files over 5 MB cannot be imported.',
  'import.error.unsupported': 'This kind of file cannot be imported. Choose Markdown (.md) or Word (.docx).',
  'import.error.broken': 'Could not read the file. It may be damaged or in another format.',
  'import.error.tooBigUnzipped': 'It is too large once unpacked (up to 50 MB), so it cannot be imported.',
  'import.error.tooManyFiles': 'The file holds too many parts, so it cannot be imported.',
  'import.error.noMarkdownInZip': 'The zip must hold exactly one Markdown file.',
  'import.error.tooLong': 'The text is too long (up to 200,000 characters). Import it in parts.',
  'import.error.forbidden': 'You cannot create documents here.',
  'import.error.rateLimited': 'Too many changes in a short time. Wait about a minute, then try again.',
  'import.error.failed': 'Could not import. Please try again.',
  'import.dropped.unknownPart':
    'Removed {count, plural, one {# unknown part} other {# unknown parts}} (scripts, embeds, forms and so on)',
  'import.dropped.unsafeLink':
    'Removed {count, plural, one {# unsafe link} other {# unsafe links}} (the text was kept)',
  'import.dropped.wordPart':
    'Could not read {count, plural, one {# Word style or part} other {# Word styles or parts}}',
  'import.dropped.block':
    'Removed {count, plural, one {# block} other {# blocks}} outside the document rules (nested too deeply, for example)',
  'import.dropped.mention': 'Turned {count, plural, one {# mention} other {# mentions}} into the text “@”',
  'import.dropped.imageExternal':
    'Did not fetch {count, plural, one {# image} other {# images}} from outside addresses; made them links',
  'import.dropped.imageMissing': 'Left out {count, plural, one {# image} other {# images}} that were not in the file',
  'import.dropped.imageUnsupported':
    'Left out {count, plural, one {# image} other {# images}} in formats we do not accept (PNG, JPEG, GIF, WebP, AVIF only)',
  'import.dropped.imageTooLarge': 'Left out {count, plural, one {# image} other {# images}} over 10 MB',
  'import.dropped.imageTooMany': 'Left out {count, plural, one {# image} other {# images}}: up to 100 per import',
  'import.dropped.imageFailed': 'Could not upload {count, plural, one {# image} other {# images}}',
  'import.dropped.converted':
    'Turned {count, plural, one {# unsupported piece} other {# unsupported pieces}} (HTML, footnotes and so on) into text',
}
