import type { approvalSlidesJa } from '../ja/approval-slides'

export const approvalSlidesFr: Partial<Record<keyof typeof approvalSlidesJa, string>> = {
  'approval.kind.slides': 'Diapositives',
  'approval.title.slidesEdit': 'Un agent souhaite modifier une présentation partagée publiquement',
  'approval.slides.lead':
    'Cette présentation est partagée par un lien public. Si vous approuvez, les personnes disposant du lien verront aussi les diapositives modifiées.',
  'approval.slides.binding':
    'Si une diapositive ou un emplacement qu’elle désigne, ou une diapositive après laquelle elle place des éléments, change ou est supprimé, ou si le partage ou le titre change avant votre approbation, cette demande ne peut plus être utilisée.',
  'approval.slides.create': 'Toutes les diapositives ci-dessous sont placées dans la présentation vide.',
  'approval.slides.summary': 'Ajouter {added} · modifier {edited} · réordonner {moved} · supprimer {deleted}',
  'approval.slides.details': 'Diapositives modifiées ({n})',
  'approval.slides.row': 'Modification de diapositive {n}',
  'approval.slides.number': 'Diapositive {n}',
  'approval.slides.none': 'Aucune diapositive ne change.',
  'approval.slides.change.add': 'Ajouter',
  'approval.slides.change.edit': 'Modifier',
  'approval.slides.change.move': 'Réordonner',
  'approval.slides.change.delete': 'Supprimer',
  'approval.slides.layoutChange': 'Disposition : {before} → {after}',
  'approval.slides.moved': 'Sa position dans l’ordre change.',
  'approval.slides.empty': '(vide)',
  'approval.slides.hiddenSlot':
    'Emplacement masqué (cette disposition ne l’affiche pas, mais son contenu est conservé et s’affiche si la disposition change)',
  'approval.slides.slot.title': 'Titre',
  'approval.slides.slot.subtitle': 'Sous-titre',
  'approval.slides.slot.body': 'Corps',
  'approval.slides.slot.body2': 'Corps (droite)',
  'approval.slides.slot.image': 'Image',
  'approval.slides.slot.notes': 'Notes du présentateur',
  'approval.slides.chapter': 'Chapitre',
  'approval.slides.layout.title': 'Titre',
  'approval.slides.layout.section': 'Section',
  'approval.slides.layout.content': 'Titre et corps',
  'approval.slides.layout.two_column': 'Deux colonnes',
  'approval.slides.layout.image_left': 'Image à gauche',
  'approval.slides.layout.image_right': 'Image à droite',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'Source HTML (ce qui change)',
  'approval.slides.deck': 'Toute la présentation (thème et CSS partagé)',
  'approval.slides.css': 'CSS partagé (ce qui change)',
  'approval.slides.themeDefault': '(par défaut)',
  'approval.slides.theme.colors': 'Couleurs',
  'approval.slides.theme.fonts': 'Polices',
  'approval.slides.theme.space': 'Espacement',
  'approval.slides.theme.radius': 'Arrondi des coins',
  'approval.state.approved.bodySlides': 'La présentation a été modifiée.',
  'approval.state.notCarriedOut.bodySlides':
    'L’approbation a été reçue, mais nous n’avons pas pu confirmer que la modification a été effectuée. Ouvrez la présentation pour vérifier et, si elle n’a pas changé, demandez à l’agent de refaire la demande.',
  'approval.invalid.content_changed_slides':
    'Après la demande, une diapositive ou un emplacement qu’elle désigne, ou une diapositive après laquelle elle place des éléments, a été réécrit, déplacé ou supprimé.',
  'approval.slides.layoutRemoved':
    'Cette demande écrit des mises en page de diapositive qui n’existent plus. Même approuvée, elle ne peut pas être exécutée. Demandez à l’agent de refaire la demande avec des diapositives HTML.',
}
