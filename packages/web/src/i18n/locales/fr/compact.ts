import type { compactJa } from '../ja/compact'

export const compactFr: Partial<Record<keyof typeof compactJa, string>> = {
  'compact.button': 'Compacter',
  'compact.hint':
    'Supprime l’historique des modifications et ne garde que le contenu actuel. Le contenu antérieur reste dans Versions.',
  'compact.busy': 'Compactage…',
  'compact.done': 'Compacté. Le contenu actuel n’a pas changé.',
  'compact.tooSoon': 'Le compactage vient d’avoir lieu. Patientez un peu, puis réessayez.',
  'compact.nothing': 'Il n’y a encore rien ici.',
  'compact.failed': 'Le compactage a échoué. Rien n’a été modifié.',
  'compact.rebased.title': 'Certaines modifications n’ont pas pu être réappliquées',
  'compact.rebased.body':
    'Pendant le compactage, {count} de vos modifications (insertion ou suppression de lignes et de colonnes, écriture à des endroits qui n’existent plus, etc.) n’ont pas pu être réappliquées. Refaites-les si nécessaire.',
  'compact.dismiss': 'Fermer',
  'compact.slides.near':
    'L’historique des modifications de ces diapositives devient volumineux. Compactez pour ne garder que le contenu actuel.',
  'compact.slides.full':
    'L’historique des modifications de ces diapositives est plein. Compactez, ou faites une copie, pour continuer.',
}
