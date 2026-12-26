import type { approvalSlidesJa } from '../ja/approval-slides'

export const approvalSlidesEs: Partial<Record<keyof typeof approvalSlidesJa, string>> = {
  'approval.kind.slides': 'Diapositivas',
  'approval.title.slidesEdit': 'Un agente quiere cambiar una presentación de diapositivas compartida públicamente',
  'approval.slides.lead':
    'Esta presentación se comparte mediante un enlace público. Si la aprueba, las personas con el enlace también verán las diapositivas cambiadas.',
  'approval.slides.binding':
    'Si una diapositiva o espacio que nombra, o una diapositiva tras la cual coloca cosas, cambia o se elimina, o cambian el uso compartido o el título antes de que la apruebe, esta solicitud ya no se podrá usar.',
  'approval.slides.create': 'Todas las diapositivas de abajo se colocan en la presentación vacía.',
  'approval.slides.summary': 'Agregar {added} · cambiar {edited} · reordenar {moved} · eliminar {deleted}',
  'approval.slides.details': 'Diapositivas que cambian ({n})',
  'approval.slides.row': 'Cambio de diapositiva {n}',
  'approval.slides.number': 'Diapositiva {n}',
  'approval.slides.none': 'No hay cambios en las diapositivas.',
  'approval.slides.change.add': 'Agregar',
  'approval.slides.change.edit': 'Cambiar',
  'approval.slides.change.move': 'Reordenar',
  'approval.slides.change.delete': 'Eliminar',
  'approval.slides.layoutChange': 'Diseño: {before} → {after}',
  'approval.slides.moved': 'Cambia su lugar en el orden.',
  'approval.slides.empty': '(vacío)',
  'approval.slides.hiddenSlot':
    'Espacio oculto (este diseño no lo muestra, pero su contenido se conserva y aparece cuando cambia el diseño)',
  'approval.slides.slot.title': 'Título',
  'approval.slides.slot.subtitle': 'Subtítulo',
  'approval.slides.slot.body': 'Cuerpo',
  'approval.slides.slot.body2': 'Cuerpo (derecha)',
  'approval.slides.slot.image': 'Imagen',
  'approval.slides.slot.notes': 'Notas del orador',
  'approval.slides.chapter': 'Capítulo',
  'approval.slides.layout.title': 'Título',
  'approval.slides.layout.section': 'Sección',
  'approval.slides.layout.content': 'Título y cuerpo',
  'approval.slides.layout.two_column': 'Dos columnas',
  'approval.slides.layout.image_left': 'Imagen a la izquierda',
  'approval.slides.layout.image_right': 'Imagen a la derecha',
  'approval.slides.layout.html': 'HTML',
  'approval.slides.html': 'Código HTML (lo que cambia)',
  'approval.slides.deck': 'Toda la presentación (tema y CSS compartido)',
  'approval.slides.css': 'CSS compartido (lo que cambia)',
  'approval.slides.themeDefault': '(predeterminado)',
  'approval.slides.theme.colors': 'Colores',
  'approval.slides.theme.fonts': 'Fuentes',
  'approval.slides.theme.space': 'Espaciado',
  'approval.slides.theme.radius': 'Redondeo de esquinas',
  'approval.state.approved.bodySlides': 'La presentación se cambió.',
  'approval.state.notCarriedOut.bodySlides':
    'Se recibió la aprobación, pero no pudimos confirmar que el cambio se hizo. Abra la presentación para comprobarlo y, si no cambió, pida al agente que vuelva a solicitarlo.',
  'approval.invalid.content_changed_slides':
    'Después de la solicitud, se reescribió, movió o eliminó una diapositiva o espacio que nombra, o una diapositiva tras la cual coloca cosas.',
  'approval.slides.layoutRemoved':
    'Esta solicitud escribe diseños de diapositiva que ya no existen. Aunque la apruebe, no se puede realizar. Pida al agente que vuelva a hacer la solicitud con diapositivas HTML.',
}
