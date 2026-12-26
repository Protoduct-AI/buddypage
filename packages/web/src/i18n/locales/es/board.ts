import type { boardJa } from '../ja/board'

export const boardEs: Partial<Record<keyof typeof boardJa, string>> = {
  'board.canvas.loading': 'Preparando la pizarra…',
  'board.canvas.failed': 'No se pudo cargar la pizarra.',
  'board.canvas.retry': 'Volver a cargar',
  'board.notice.unsupported':
    'El contenido incrustado y las imágenes aún no se pueden poner en una pizarra. Se quitaron.',
  'board.notice.invalid': 'No se pudo guardar un cambio (por ejemplo, era demasiado grande), así que se deshizo.',
  'board.notice.linkRemoved': 'Se quitaron los enlaces que no son http, https ni mailto.',
  'board.unsent.title': 'Algunos cambios no se guardaron',
  'board.unsent.body':
    '{count, plural, one {# cambio no llegó a la sala, así que la pizarra volvió a lo que tiene la sala. Las palabras que contenía se conservan abajo.} other {# cambios no llegaron a la sala, así que la pizarra volvió a lo que tiene la sala. Las palabras que contenían se conservan abajo.}}',
  'board.unsent.label': 'Palabras que no se guardaron',
  'board.unsent.dismiss': 'Cerrar',
  'board.public.label': 'Pizarra (solo lectura)',
  'board.toolbar.label': 'Herramientas de la pizarra',
  'board.toolbar.hint': 'Muévase entre las herramientas con las flechas izquierda y derecha. Esc vuelve a la pizarra.',
  'board.tool.selection': 'Seleccionar',
  'board.tool.hand': 'Mano (mover la pizarra)',
  'board.tool.text': 'Texto',
  'board.tool.frame': 'Marco (sección)',
  'board.tool.note': 'Nota adhesiva',
  'board.tool.freedraw': 'Lápiz',
  'board.tool.shape': 'Forma ({shape})',
  'board.tool.shapeMenu': 'Elegir una forma',
  'board.tool.arrow': 'Flecha',
  'board.shape.rectangle': 'Rectángulo',
  'board.shape.ellipse': 'Elipse',
  'board.shape.diamond': 'Rombo',
  'board.empty.title': 'Esta pizarra está vacía',
  'board.empty.body':
    'Elija una nota adhesiva o una forma en la barra de abajo y haga clic donde deba ir. Un agente también puede organizar cosas aquí por usted.',
  'board.agent.writing': '{name} está escribiendo',
  'board.agent.done': 'Listo',
  'board.agent.doneLong': '{name} terminó de escribir',
  'board.agent.unnamed': 'Agente',
  'board.capacity.nearTitle': 'Esta pizarra está casi llena',
  'board.capacity.nearBody':
    'Su historial de edición llegó al 80 % del límite. Compáctela para conservar solo lo que hay ahora y seguir dibujando (también se compacta automáticamente cuando nadie está dibujando).',
  'board.capacity.fullTitle': 'Esta pizarra está llena',
  'board.capacity.fullBody':
    'Ya no se puede escribir nada más en ella. Compáctela o duplíquela para seguir dibujando a partir de lo que hay ahora.',
  'board.capacity.duplicate': 'Duplicar y continuar',
  'board.capacity.dismiss': 'Cerrar',
  'board.capacity.failed': 'No se pudo duplicar la pizarra. Espere un momento y vuelva a intentarlo.',
  'board.comments.add': 'Agregar un comentario',
  'board.comments.addHint':
    'En el elemento seleccionado; si no hay nada seleccionado, donde haga clic (con el teclado, en el centro de la vista). Ctrl/⌘+Alt+M',
  'board.comments.pick': 'Haga clic en el elemento o punto que quiere comentar. Pulse Esc para detenerse.',
  'board.comments.pin': '{count, plural, one {# comentario} other {# comentarios}}: {author} “{text}”',
  'board.comments.pinNoText': '{count, plural, one {# comentario} other {# comentarios}}',
}
