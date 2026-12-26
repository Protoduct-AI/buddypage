import type { adminJa } from '../ja/admin'

export const adminEs: Partial<Record<keyof typeof adminJa, string>> = {
  'admin.title': 'Reglas de la organización',
  'admin.lead':
    'Los administradores eligen reglas que se aplican a todos en la organización. Los cambios surten efecto de inmediato y quedan en el registro de auditoría.',
  'admin.readOnly': 'Solo los administradores de la organización pueden cambiar estas reglas.',
  'admin.on': 'Activado',
  'admin.off': 'Desactivado',
  'admin.saved': 'Guardado',
  'admin.save': 'Guardar',
  'admin.saving': 'Guardando',

  'admin.externalSharing': 'Uso compartido externo',
  'admin.externalSharingHelp':
    'El uso compartido con personas ajenas a la organización (invitados) y los enlaces públicos. Si está desactivado, los invitados no pueden abrir nada y los enlaces públicos se detienen. Al volver a activarlo, se reanudan.',
  'admin.publicLinks': 'Enlaces públicos',
  'admin.publicLinksHelp':
    'Enlaces que cualquiera puede leer sin iniciar sesión. Si está desactivado, los enlaces existentes se detienen y no se pueden crear nuevos. Los enlaces se conservan; al volver a activarlo, se reanudan los mismos enlaces.',
  'admin.pages': 'Páginas',
  'admin.pagesHelp':
    'El tipo que ejecuta código escrito por personas. Si está desactivado, no se pueden crear páginas nuevas y los enlaces públicos a páginas se detienen. Las páginas existentes aún se pueden abrir y exportar.',
  'admin.agents': 'Agentes (claves de API y MCP)',
  'admin.agentsHelp':
    'Si está desactivado, ni las claves de API ni los agentes conectados pueden acceder a nada en esta organización. Las claves se conservan y vuelven a funcionar al activarlo.',

  'admin.invitePolicy': 'Quién puede invitar personas a la organización',
  'admin.invitePolicyHelp': 'Si los miembros también pueden invitar, solo pueden invitar personas como miembros.',
  'admin.invitePolicy.admins': 'Solo administradores',
  'admin.invitePolicy.members': 'También miembros',

  'admin.domains': 'Dominios de correo de las personas que se pueden invitar',
  'admin.domainsHelp':
    'Las invitaciones por correo y los nuevos elementos compartidos con personas ajenas a la organización se limitan a estos dominios. Vacío significa sin límite. Un dominio por línea (por ejemplo, example.com). No se incluyen los subdominios.',
  'admin.domainsLabel': 'Dominios (un dominio por línea)',
  'admin.domainsNone': 'Sin límite',
  'admin.domainsBroken':
    'No se puede leer la lista de dominios guardada, así que ahora no se puede invitar a nadie. Vuelva a guardarla.',

  'admin.report': 'Dónde denunciar',
  'admin.reportHelp':
    'Muestra “Denunciar” en las páginas de enlaces públicos. Una dirección que empiece con https o una dirección de correo. Si está vacío, se oculta.',
  'admin.reportLabel': 'Dirección para denunciar (URL o correo)',
  'admin.reportNone': 'No se muestra',
  'admin.reportLink': 'Denunciar',

  'admin.error.invalid_setting': 'El valor no tiene el formato correcto.',
  'admin.error.conflict': 'Otro administrador cambió esto al mismo tiempo. Recargue y vuelva a intentarlo.',

  'audit.title': 'Registro de auditoría',
  'audit.lead':
    'Quién hizo qué y cuándo: uso compartido, invitaciones, miembros y configuración. No incluye títulos ni contenido de los documentos.',
  'audit.csv': 'Exportar CSV',
  'audit.csvNote': 'El CSV contiene hasta las 10.000 entradas más recientes.',
  'audit.more': 'Cargar más',
  'audit.empty': 'Aún no se ha registrado nada',
  'audit.error': 'No se pudo cargar el registro de auditoría',
  'audit.col.time': 'Hora',
  'audit.col.who': 'Quién',
  'audit.col.action': 'Qué',
  'audit.col.target': 'Destino',
  'audit.col.detail': 'Antes y después',
  'audit.who.system': 'Servidor',
  'audit.who.agent': 'Agente de {name}',
  'audit.tableLabel': 'Tabla del registro de auditoría',
}
