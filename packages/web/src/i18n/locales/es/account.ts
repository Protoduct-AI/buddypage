import type { accountJa } from '../ja/account'

export const accountEs: Partial<Record<keyof typeof accountJa, string>> = {
  'account.title': 'Cuenta',
  'account.lead':
    'Si elimina su cuenta, se cerrará su sesión de inmediato y, después de {days} días, todo lo suyo se borrará para siempre.',
  'account.delete': 'Eliminar la cuenta',
  'account.deleteTitle': '¿Eliminar su cuenta?',
  'account.deleteLead':
    'Una vez que lo solicite, ya no podrá iniciar sesión para usar la app. Durante {days} días puede iniciar sesión y cancelar. Después, no se puede deshacer.',
  'account.goes': 'Lo que se borra',
  'account.goes.personal':
    '{count, plural, one {# documento u otro elemento} other {# documentos y otros elementos}} de su espacio personal (con versiones, imágenes y la papelera)',
  'account.goes.keys':
    '{keys, plural, one {# clave de API} other {# claves de API}} y {agents, plural, one {# agente conectado} other {# agentes conectados}}',
  'account.goes.profile': 'Su nombre, dirección de correo, foto y cuenta de inicio de sesión',
  'account.goes.mail': 'Registros de correo, invitaciones y avisos en la app',
  'account.goes.links':
    'Enlaces públicos (siguen abiertos durante el período de gracia y dejan de funcionar una vez borrados)',
  'account.moves':
    '{count, plural, one {# elemento suyo en organizaciones de equipo de otras personas pasa} other {# elementos suyos en organizaciones de equipo de otras personas pasan}} al propietario de esa organización (o a un administrador o miembro si no lo hay).',
  'account.stays': 'Lo que se conserva',
  'account.stays.comments':
    'Los comentarios que escribió en organizaciones de otras personas se conservan y se muestran como de una cuenta eliminada.',
  'account.stays.audit': 'El registro de auditoría conserva solo su ID (sin nombre ni dirección de correo).',
  'account.stays.billing':
    'Los registros de facturación se conservan en la empresa de pagos, como exigen las normas fiscales.',
  'account.stays.consent':
    'Se conservan sus registros de aceptación de los términos (qué texto, su versión, la hora y su ID).',
  'account.orgs': 'Organizaciones de equipo de las que usted es el único propietario',
  'account.orgs.lead': 'Primero transfiera cada una en la configuración de esa organización, o elija eliminarla aquí.',
  'account.orgs.deleteWith': 'Eliminar “{name}” con mi cuenta ({others} otros miembros, {items} elementos)',
  'account.blocked.subscription':
    'Una organización de la que es propietario aún tiene un plan de pago. Primero detenga el plan y luego elimine su cuenta.',
  'account.blocked.other': 'No se puede eliminar la cuenta en este momento. Espere un poco y vuelva a intentarlo.',
  'account.confirm': 'Entiendo que después de {days} días esto se borra para siempre',
  'account.deleteConfirm': 'Eliminar mi cuenta',
  'account.failed': 'No se pudo eliminar la cuenta. {reason}',
  'account.error.orgs':
    'Hay otra organización de equipo de la que usted es el único propietario. Vuelva a abrir esta ventana.',
  'account.error.notActive': 'Esta cuenta ya tiene la eliminación programada. Recargue la página.',
  'account.loading': 'Cargando…',
  'account.loadFailed': 'No se pudo cargar esto. Vuelva a intentarlo.',
  'app.deletionPending.title': 'Esta cuenta tiene la eliminación programada',
  'app.deletionPending.body':
    'El {date} se borrará todo lo que hay en esta cuenta. Cancele para seguir usándola como antes.',
  'app.deletionPending.cancel': 'Cancelar la eliminación',
  'app.deletionPending.signOut': 'Cerrar sesión',
  'app.deletionPending.failed': 'No se pudo cancelar la eliminación. Vuelva a intentarlo.',
}
