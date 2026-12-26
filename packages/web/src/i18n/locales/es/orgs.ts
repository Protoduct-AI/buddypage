import type { orgsJa } from '../ja/orgs'

export const orgsEs: Partial<Record<keyof typeof orgsJa, string>> = {
  'org.switcher': 'Cambiar de organización (ahora {name})',
  'org.menuTitle': 'Organizaciones',
  'org.none': 'Sin organización',
  'org.personal': 'Personal',
  'org.role.owner': 'Propietario',
  'org.role.admin': 'Administrador',
  'org.role.member': 'Miembro',
  'org.switched': 'Se cambió a {name}',
  'org.switchFailed': 'No pudimos cambiar de organización. Vuelva a intentarlo.',
  'org.settings': 'Configuración de la organización',
  'org.create': 'Crear organización',
  'org.createTitle': 'Crear una organización',
  'org.createLead':
    'Cree una organización para su equipo. Usted será el propietario y podrá invitar personas desde Configuración.',
  'org.nameLabel': 'Nombre de la organización',
  'org.createButton': 'Crear',
  'org.created': 'Se creó {name}',
  'org.error.notAllowed':
    'Esta cuenta aún no puede crear organizaciones. Pida al operador de este servicio que lo permita.',
  'org.error.limit':
    'Puede ser propietario de hasta 10 organizaciones. Elimine una que ya no use y vuelva a intentarlo.',
  'org.error.name': 'Use de 1 a 80 caracteres en una sola línea.',
  'org.error.generic': 'No pudimos crear la organización. Vuelva a intentarlo en un momento.',
  'org.from': 'De {name}',
  'org.fromPersonal': 'De un espacio personal',
  'org.rename': 'Cambiar nombre',
  'org.renameTitle': 'Cambiar el nombre de la organización',
  'org.renamed': 'Nombre cambiado',
  'org.renameFailed': 'No pudimos cambiar el nombre. {reason}',
  'org.delete': 'Eliminar organización',
  'org.deleteTitle': '¿Eliminar “{name}”?',
  'org.deleteLead':
    'Solo se puede eliminar una organización sin elementos (incluida la papelera) y sin otros miembros. Esto no se puede deshacer. Las invitaciones abiertas también se cancelan.',
  'org.deleteConfirm': 'Eliminar',
  'org.deleted': 'Organización eliminada',
  'org.deleteFailed': 'No pudimos eliminar la organización. {reason}',
  'org.error.notEmpty': 'Todavía tiene elementos (incluida la papelera) u otros miembros.',
  'org.error.owner': 'Solo un propietario puede eliminar la organización.',
  'org.error.notTeam': 'Esto solo funciona en una organización de equipo. Su espacio personal sigue siendo suyo.',
  'org.membership.title': 'Su membresía',
  'org.membership.lead': 'Su rol en esta organización: {role}.',
  'org.handOver': 'Transferir la propiedad',
  'org.handOverTitle': 'Transferir “{name}”',
  'org.handOverLead':
    'La persona que elija pasa a ser el propietario, y usted toma el rol que elija abajo. Para volver a ser propietario, tendrá que pedírselo al nuevo propietario.',
  'org.handOverTo': 'Nuevo propietario',
  'org.handOverNone':
    'No hay nadie a quien transferirla. Primero invite a un miembro (los invitados no pueden ser propietarios).',
  'org.handOverKeep': 'Su rol después',
  'org.handOverConfirm': 'Transferir',
  'org.handedOver': '{name} ahora es el propietario',
  'org.handOverFailed': 'No pudimos transferirla. {reason}',
  'org.leave': 'Salir de esta organización',
  'org.leaveTitle': '¿Salir de “{name}”?',
  'org.leaveLead':
    'Después de salir de la organización, ya no podrá abrir los elementos de esta organización. Para volver, alguien tendrá que invitarlo de nuevo.',
  'org.leaveShares':
    'Los elementos de esta organización compartidos con usted por nombre ({count}) también dejarán de compartirse.',
  'org.leaveKeys':
    'Sus claves de API y agentes conectados siguen funcionando en sus otras organizaciones. Ya no llegan a esta.',
  'org.leaveLastOwner':
    'Usted es el único propietario de esta organización. Primero transfiérala a otra persona y luego salga de la organización.',
  'org.leaveOwned': 'Es propietario de elementos aquí ({count}, incluida la papelera). Elija quién se hace cargo.',
  'org.leaveNoRecipient': 'No hay nadie que pueda hacerse cargo. Primero invite a un miembro o elimine los elementos.',
  'org.leaveRecipient': 'Quién se hace cargo',
  'org.leaveConfirm': 'Salir de la organización',
  'org.left': 'Salió de “{name}”',
  'org.leaveFailed': 'No se pudo salir de la organización. {reason}',
  'org.loading': 'Cargando…',
  'org.loadFailed': 'No pudimos cargar esto. Cierre y vuelva a intentarlo.',
}
