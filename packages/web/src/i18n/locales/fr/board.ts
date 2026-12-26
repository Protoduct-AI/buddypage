import type { boardJa } from '../ja/board'

export const boardFr: Partial<Record<keyof typeof boardJa, string>> = {
  'board.canvas.loading': 'Préparation du tableau blanc…',
  'board.canvas.failed': 'Le tableau blanc n’a pas pu être chargé.',
  'board.canvas.retry': 'Recharger',
  'board.notice.unsupported':
    'Les contenus intégrés et les images ne peuvent pas encore être placés sur un tableau blanc. Ils ont été retirés.',
  'board.notice.invalid':
    'Une modification n’a pas pu être enregistrée (par exemple, elle était trop volumineuse) et a donc été défaite.',
  'board.notice.linkRemoved': 'Les liens autres que http, https et mailto ont été retirés.',
  'board.unsent.title': 'Certaines modifications n’ont pas été enregistrées',
  'board.unsent.body':
    '{count, plural, one {# modification n’est pas parvenue à la salle, le tableau blanc est donc revenu à l’état de la salle. Le texte qu’elle contenait est conservé ci-dessous.} other {# modifications ne sont pas parvenues à la salle, le tableau blanc est donc revenu à l’état de la salle. Le texte qu’elles contenaient est conservé ci-dessous.}}',
  'board.unsent.label': 'Texte non enregistré',
  'board.unsent.dismiss': 'Fermer',
  'board.public.label': 'Tableau blanc (lecture seule)',
  'board.toolbar.label': 'Outils du tableau blanc',
  'board.toolbar.hint': 'Passez d’un outil à l’autre avec les flèches gauche et droite. Esc revient au tableau blanc.',
  'board.tool.selection': 'Sélectionner',
  'board.tool.hand': 'Main (déplacer le tableau blanc)',
  'board.tool.text': 'Texte',
  'board.tool.frame': 'Cadre (section)',
  'board.tool.note': 'Note adhésive',
  'board.tool.freedraw': 'Stylo',
  'board.tool.shape': 'Forme ({shape})',
  'board.tool.shapeMenu': 'Choisir une forme',
  'board.tool.arrow': 'Flèche',
  'board.shape.rectangle': 'Rectangle',
  'board.shape.ellipse': 'Ellipse',
  'board.shape.diamond': 'Losange',
  'board.empty.title': 'Ce tableau blanc est vide',
  'board.empty.body':
    'Choisissez une note adhésive ou une forme dans la barre ci-dessous, puis cliquez à l’endroit voulu. Un agent peut aussi organiser des éléments ici pour vous.',
  'board.agent.writing': '{name} est en train d’écrire',
  'board.agent.done': 'Terminé',
  'board.agent.doneLong': '{name} a fini d’écrire',
  'board.agent.unnamed': 'Agent',
  'board.capacity.nearTitle': 'Ce tableau blanc est presque plein',
  'board.capacity.nearBody':
    'Son historique de modifications a atteint 80 % de la limite. Compactez-le pour ne garder que son contenu actuel et continuer à dessiner (il est aussi compacté automatiquement quand personne ne dessine).',
  'board.capacity.fullTitle': 'Ce tableau blanc est plein',
  'board.capacity.fullBody':
    'Plus rien ne peut y être écrit. Compactez-le ou dupliquez-le pour continuer à dessiner à partir de son contenu actuel.',
  'board.capacity.duplicate': 'Dupliquer et continuer',
  'board.capacity.dismiss': 'Fermer',
  'board.capacity.failed': 'Le tableau blanc n’a pas pu être dupliqué. Patientez un instant et réessayez.',
  'board.comments.add': 'Ajouter un commentaire',
  'board.comments.addHint':
    'Sur l’élément sélectionné ; sans sélection, là où vous cliquez (au clavier, au centre de la vue). Ctrl/⌘+Alt+M',
  'board.comments.pick': 'Cliquez sur l’élément ou l’endroit à commenter. Appuyez sur Esc pour arrêter.',
  'board.comments.pin': '{count, plural, one {# commentaire} other {# commentaires}} : {author} « {text} »',
  'board.comments.pinNoText': '{count, plural, one {# commentaire} other {# commentaires}}',
}
