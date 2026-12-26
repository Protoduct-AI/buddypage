import type { approvalPageJa } from '../ja/approval-page'

export const approvalPageEs: Partial<Record<keyof typeof approvalPageJa, string>> = {
  'approval.kind.page': 'Página',
  'approval.title.pageEdit': 'Un agente quiere cambiar una página compartida públicamente',
  'approval.page.lead':
    'Esta página se comparte mediante un enlace público. Si la aprueba, las personas con el enlace verán la página cambiada y su código se ejecutará para ellas.',
  'approval.page.binding':
    'Si el uso compartido o el título cambian antes de que la apruebe, esta solicitud ya no se podrá usar. Tampoco se lleva a cabo si un texto que reemplaza ya no está exactamente en un solo lugar.',
  'approval.page.bindingVersion':
    'Si el código fuente o el formato de la página cambian en lo más mínimo, o cambian el uso compartido o el título, antes de que la apruebe, esta solicitud ya no se podrá usar.',
  'approval.page.create': 'El formato y el código fuente de abajo se colocan en la página vacía.',
  'approval.page.summary': 'Reemplazar {replaced} · reescribir {rewritten} · formato {format}',
  'approval.page.format': 'Formato: {before} → {after}',
  'approval.page.details': 'Lugares cambiados ({n})',
  'approval.page.hunk': 'Lugar {n}',
  'approval.page.line': 'Desde la línea {line}',
  'approval.page.removed': 'Texto quitado',
  'approval.page.added': 'Texto agregado',
  'approval.page.context': 'Alrededor (sin cambios)',
  'approval.page.clipped': '… (acortado)',
  'approval.page.empty': '(ninguno)',
  'approval.page.coarse':
    'Este lugar es demasiado grande para acotarlo: el texto quitado y el agregado también contienen texto sin cambios.',
  'approval.page.spaces':
    'Los cambios que solo son espacios, y los espacios al final de línea, se muestran con “·” para un espacio, “→” para una tabulación, “↵” para un salto de línea, y otros espacios (como los de no separación) con la forma ⟦U+00A0⟧.',
  'approval.page.none': 'El código fuente no cambia.',
  'approval.page.code':
    'El código fuente se muestra como texto y no se ejecuta aquí. Si lo aprueba, se ejecuta dentro de un marco aislado en las pantallas de quienes abran la página.',
  'approval.page.formats.html': 'HTML',
  'approval.page.formats.react': 'React',
  'approval.page.formats.svg': 'SVG',
  'approval.page.formats.mermaid': 'Diagrama Mermaid',
  'approval.state.approved.bodyPage': 'La página se cambió.',
  'approval.state.notCarriedOut.bodyPage':
    'Se recibió la aprobación, pero no pudimos confirmar que el cambio se hizo. Abra la página para comprobarlo; si no cambió, pida al agente que vuelva a solicitarlo.',
  'approval.invalid.content_changed_page':
    'La página se cambió después de la solicitud, así que el cambio ya no se puede aplicar como se pidió (un texto que reemplazar ya no está o ahora está en más de un lugar, o cambiaron el código fuente o el formato).',
}
