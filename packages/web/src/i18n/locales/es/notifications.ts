import type { noticesJa } from '../ja/notifications'

export const notificationsEs: Partial<Record<keyof typeof noticesJa, string>> = {
  'notices.title': 'Notificaciones',
  'notices.open': 'Notificaciones',
  'notices.openUnread': 'Notificaciones ({count} sin leer)',
  'notices.readAll': 'Marcar todo como leído',
  'notices.readAllDone': 'Todo marcado como leído',
  'notices.empty': 'No hay notificaciones',
  'notices.loading': 'Cargando',
  'notices.failed': 'No se pudieron cargar las notificaciones.',
  'notices.retry': 'Volver a intentar',
  'notices.type.approval': 'Aprobación solicitada',
  'notices.type.question': 'Un agente hace una pregunta',
  'notices.type.reply': 'Un agente respondió',
  'notices.type.mentionBody': 'Lo mencionaron en un documento',
  'notices.type.mentionComment': 'Lo mencionaron en un comentario',
  'notices.type.commentThread': 'Nuevo comentario',
  'notices.type.commentReply': 'Nueva respuesta a un comentario',
  'notices.unread': 'Sin leer',
  'notices.done': 'Listo',
  'notices.hint': 'Abra una para ver los detalles.',
  'notices.mail.title': 'Notificaciones por correo',
  'notices.mail.lead':
    'Reciba también sus notificaciones por correo. Las notificaciones del mismo hilo se agrupan en un correo cada 10 minutos.',
  'notices.mail.error': 'No se pudo cargar su configuración de correo',
  'notices.mail.none': 'Esta instalación no envía correos. Las notificaciones solo aparecen en la app.',
  'notices.mail.unavailable':
    'El envío de correo está mal configurado y no puede enviar ahora. Avise a su administrador.',
  'notices.mail.noEmail':
    'Su inicio de sesión no tiene dirección de correo, así que no se puede enviar ningún correo. Las notificaciones siguen apareciendo en la app.',
  'notices.mail.undeliverable':
    'No se pudo entregar el correo a esta dirección. No enviaremos ninguno durante un tiempo.',
  'notices.mail.all': 'Recibir correos',
  'notices.mail.allHelp':
    'Si está desactivado, no se envía ningún correo de notificación, sin importar lo que indiquen los tipos de abajo.',
  'notices.mail.allOn': 'Notificaciones por correo activadas',
  'notices.mail.allOff': 'Notificaciones por correo desactivadas',
  'notices.mail.catOn': 'Se activó el correo para este tipo',
  'notices.mail.catOff': 'Se desactivó el correo para este tipo',
  'notices.mail.cat.mention': 'Lo mencionan',
  'notices.mail.cat.mentionHelp': 'Cuando alguien lo menciona en un documento o un comentario.',
  'notices.mail.cat.reply': 'Respuestas a sus comentarios',
  'notices.mail.cat.replyHelp': 'Cuando una persona o un agente responde en un hilo en el que usted escribió.',
  'notices.mail.cat.comment': 'Nuevos comentarios en sus documentos',
  'notices.mail.cat.commentHelp': 'Cuando empieza un hilo nuevo en un documento o pizarra de su propiedad.',
  'notices.mail.cat.approval': 'Solicitudes de aprobación',
  'notices.mail.cat.approvalHelp': 'Cuando un agente le pide aprobar un cambio en su documento.',
  'notices.mail.cat.question': 'Tarjetas de preguntas',
  'notices.mail.cat.questionHelp': 'Cuando un agente hace una pregunta en un documento que usted puede editar.',
  'notices.mail.privacy':
    'Los correos nunca incluyen texto de documentos ni de comentarios, solo quién hizo qué y un enlace para abrirlo. Los correos usan el idioma de esta pantalla.',
}
