import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageDe: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': 'Seite',
  'approval.title.pageEdit': 'Ein Agent möchte eine öffentlich geteilte Seite ändern',
  'approval.page.lead':
    'Diese Seite ist über einen öffentlichen Link geteilt. Wenn Sie genehmigen, sehen Personen mit dem Link die geänderte Seite, und ihr Code wird bei ihnen ausgeführt.',
  'approval.page.binding':
    'Wenn sich das Teilen oder der Titel ändert, bevor Sie genehmigen, kann diese Anfrage nicht mehr verwendet werden. Sie wird auch nicht ausgeführt, wenn ein zu ersetzender Text nicht mehr an genau einer Stelle steht.',
  'approval.page.bindingVersion':
    'Wenn sich der Quelltext oder das Format der Seite auch nur geringfügig ändert oder sich das Teilen oder der Titel ändert, bevor Sie genehmigen, kann diese Anfrage nicht mehr verwendet werden.',
  'approval.page.create': 'Das Format und der Quelltext unten werden in die leere Seite eingefügt.',
  'approval.page.summary': 'Ersetzen {replaced} · neu schreiben {rewritten} · Format {format}',
  'approval.page.format': 'Format: {before} → {after}',
  'approval.page.details': 'Geänderte Stellen ({n})',
  'approval.page.hunk': 'Stelle {n}',
  'approval.page.line': 'Ab Zeile {line}',
  'approval.page.removed': 'Entfernter Text',
  'approval.page.added': 'Hinzugefügter Text',
  'approval.page.context': 'Umgebung (unverändert)',
  'approval.page.clipped': '… (gekürzt)',
  'approval.page.empty': '(keine)',
  'approval.page.coarse':
    'Diese Stelle ist zu groß, um sie einzugrenzen: Der entfernte und der hinzugefügte Text enthalten auch unveränderten Text.',
  'approval.page.spaces':
    'Änderungen, die nur Leerraum betreffen, sowie Leerzeichen am Zeilenende werden mit „·“ für ein Leerzeichen, „→“ für einen Tabulator, „↵“ für einen Zeilenumbruch und andere Leerzeichen (etwa geschützte Leerzeichen) in der Form ⟦U+00A0⟧ dargestellt.',
  'approval.page.none': 'Der Quelltext ändert sich nicht.',
  'approval.page.code':
    'Der Quelltext wird als Text angezeigt und hier nicht ausgeführt. Wenn Sie genehmigen, wird er in einem isolierten Rahmen auf den Bildschirmen der Personen ausgeführt, die die Seite öffnen.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Mermaid-Diagramm',
  'approval.state.approved.bodyPage': 'Die Seite wurde geändert.',
  'approval.state.notCarriedOut.bodyPage':
    'Die Genehmigung ist eingegangen, aber wir konnten nicht bestätigen, dass die Änderung vorgenommen wurde. Öffnen Sie die Seite zur Kontrolle; falls sie sich nicht geändert hat, bitten Sie den Agenten, die Anfrage erneut zu stellen.',
  'approval.invalid.content_changed_page':
    'Die Seite wurde nach der Anfrage geändert, daher kann die Änderung nicht mehr wie angefragt angewendet werden (ein zu ersetzender Text fehlt oder steht jetzt an mehreren Stellen, oder Quelltext oder Format haben sich geändert).',
}
