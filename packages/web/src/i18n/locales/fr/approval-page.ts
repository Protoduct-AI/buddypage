import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageFr: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': 'Page',
  'approval.title.pageEdit': 'Un agent souhaite modifier une page partagée publiquement',
  'approval.page.lead':
    'Cette page est partagée par un lien public. Si vous approuvez, les personnes disposant du lien verront la page modifiée, et son code s’exécutera chez elles.',
  'approval.page.binding':
    'Si le partage ou le titre change avant votre approbation, cette demande ne peut plus être utilisée. Elle n’est pas non plus exécutée si un texte qu’elle remplace ne se trouve plus à exactement un seul endroit.',
  'approval.page.bindingVersion':
    'Si la source ou le format de la page change si peu que ce soit, ou si le partage ou le titre change, avant votre approbation, cette demande ne peut plus être utilisée.',
  'approval.page.create': 'Le format et la source ci-dessous sont placés dans la page vide.',
  'approval.page.summary': 'Remplacer {replaced} · réécrire {rewritten} · format {format}',
  'approval.page.format': 'Format : {before} → {after}',
  'approval.page.details': 'Endroits modifiés ({n})',
  'approval.page.hunk': 'Endroit {n}',
  'approval.page.line': 'À partir de la ligne {line}',
  'approval.page.removed': 'Texte retiré',
  'approval.page.added': 'Texte ajouté',
  'approval.page.context': 'Autour (inchangé)',
  'approval.page.clipped': '… (raccourci)',
  'approval.page.empty': '(aucun)',
  'approval.page.coarse':
    'Cet endroit est trop grand pour être précisé : le texte retiré et le texte ajouté contiennent aussi du texte inchangé.',
  'approval.page.spaces':
    'Les modifications portant uniquement sur des espaces, et les espaces en fin de ligne, sont affichées avec « · » pour une espace, « → » pour une tabulation, « ↵ » pour un saut de ligne, et les autres espaces (comme les espaces insécables) sous la forme ⟦U+00A0⟧.',
  'approval.page.none': 'La source ne change pas.',
  'approval.page.code':
    'La source est affichée en texte et n’est pas exécutée ici. Si vous approuvez, elle s’exécute dans un cadre isolé sur l’écran des personnes qui ouvrent la page.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Diagramme Mermaid',
  'approval.state.approved.bodyPage': 'La page a été modifiée.',
  'approval.state.notCarriedOut.bodyPage':
    'L’approbation a été reçue, mais nous n’avons pas pu confirmer que la modification a été effectuée. Ouvrez la page pour vérifier ; si elle n’a pas changé, demandez à l’agent de refaire la demande.',
  'approval.invalid.content_changed_page':
    'La page a été modifiée après la demande, la modification ne peut donc plus être appliquée comme demandé (un texte à remplacer a disparu ou se trouve maintenant à plusieurs endroits, ou la source ou le format a changé).',
}
