import type { diagramJa } from '../ja/diagram'

export const diagramFr: Partial<Record<keyof typeof diagramJa, string>> = {
  'diagram.kind.mermaid': 'Diagramme',
  'diagram.kind.chart': 'Graphique',
  'diagram.loading': 'Dessin du diagramme…',
  'diagram.showSource': 'Afficher la source',
  'diagram.hideSource': 'Masquer la source',
  'diagram.retry': 'Redessiner',
  'diagram.empty': 'Écrivez la source du diagramme dans la zone ci-dessous et il sera dessiné ici.',
  'diagram.off':
    'Ce déploiement n’a pas d’emplacement pour dessiner les diagrammes (origine de contenu), la source est donc affichée en texte.',
  'diagram.failed': 'Impossible de dessiner le diagramme : {reason}',
  'diagram.timeout': 'Le dessin a pris trop de temps et a été arrêté. Raccourcissez la source ou redessinez.',
  'diagram.moved': 'Le cadre du diagramme a tenté d’aller vers un autre emplacement, il a donc été arrêté.',
  'diagram.noPicture': 'Aucune image n’a été renvoyée.',
  'diagram.unknown': 'Raison inconnue.',
  'diagram.alt.mermaid': 'Diagramme ({type})',
  'diagram.chart.bar': 'Graphique à barres',
  'diagram.chart.line': 'Graphique linéaire',
  'diagram.chart.pie': 'Graphique circulaire',
  'diagram.chart.noValue': '(aucune valeur)',
  'diagram.chart.skipped':
    '{count, plural, one {# cellule non numérique ignorée.} other {# cellules non numériques ignorées.}}',
  'diagram.chart.dropped':
    '{count, plural, one {# ligne ou colonne au-delà de la limite (100 lignes, 8 séries) n’est pas dessinée.} other {# lignes ou colonnes au-delà de la limite (100 lignes, 8 séries) ne sont pas dessinées.}}',
  'diagram.chart.empty':
    'Il n’y a pas de tableau. Mettez les en-têtes sur la première ligne et « élément | nombre | nombre… » à partir de la deuxième.',
  'diagram.chart.no_numbers': 'Il n’y a aucun nombre à dessiner. Mettez des nombres à partir de la deuxième colonne.',
  'diagram.chart.too_large': 'La source est trop longue (100 000 caractères maximum).',
  'diagram.chart.unknown_type': 'Utilisez bar, line ou pie comme type.',
}
