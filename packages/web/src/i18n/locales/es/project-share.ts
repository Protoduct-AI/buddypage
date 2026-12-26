import type { projectShareJa } from '../ja/project-share'

export const projectShareEs: Partial<Record<keyof typeof projectShareJa, string>> = {
  'projectShare.state.onlyMe': 'Configurado para compartir con miembros. Por ahora solo estás tú',
  'projectShare.state.needsManager': 'Este proyecto no tiene gestor',
  'projectShare.action.share': 'Compartir con miembros',
  'projectShare.action.settings': 'Configuración y miembros',
  'projectShare.action.addMembers': 'Agregar miembros',
  'projectShare.action.appoint': 'Elegir un gestor',

  'projectShare.share.title': '¿Compartir “{name}” con miembros?',
  'projectShare.share.items':
    'Los miembros que agregues desde ahora podrán abrir {count, plural, one {el # elemento} other {los # elementos}} de este proyecto.',
  'projectShare.share.itemsMore':
    'Los miembros que agregues desde ahora podrán abrir los {count} o más elementos de este proyecto.',
  'projectShare.share.itemsUnknown':
    'Los miembros que agregues desde ahora podrán abrir los elementos de este proyecto.',
  'projectShare.share.name': 'Solo los miembros verán el nombre del proyecto.',
  'projectShare.share.undo': 'Puedes deshacerlo cuando quieras con “Dejar de compartir”.',
  'projectShare.share.details': 'Más sobre cómo funciona',
  'projectShare.share.detailRoles':
    'Cada miembro tiene un rol, y el rol decide lo que puede hacer. Cambia los roles en “Configuración y miembros”.',
  'projectShare.share.detailAdmins':
    'Los administradores de la organización no pueden abrir los elementos de dentro si no son miembros.',
  'projectShare.share.detailNamed': 'Las personas con las que compartiste elementos sueltos podrán seguir abriéndolos.',
  'projectShare.share.others':
    '{count, plural, one {# elemento de otra persona volverá} other {# elementos de otras personas volverán}} al nivel superior de la organización (avisaremos a sus propietarios).',
  'projectShare.share.othersAgree':
    'Acepto que los elementos de otras personas vuelvan al nivel superior de la organización',
  'projectShare.share.othersChanged':
    'Cambió la cantidad de elementos de otras personas. Revisa la cantidad y vuelve a aceptar.',
  'projectShare.share.submit': 'Compartir con miembros',
  'projectShare.share.done': 'Ahora puedes compartir “{name}” con miembros',
  'projectShare.share.returned':
    'Se devolvieron {count, plural, one {# elemento} other {# elementos}} de otras personas al nivel superior de la organización',
  'projectShare.share.failed': 'No se pudo compartir con miembros. {reason}',

  'projectShare.stop.action': 'Dejar de compartir',
  'projectShare.stop.lead':
    'Los miembros ya no podrán abrir los elementos de dentro, y pasará a ser un proyecto solo para organizar.',
  'projectShare.stop.title': '¿Dejar de compartir “{name}”?',
  'projectShare.stop.body':
    '{count, plural, one {# miembro ya no podrá} other {# miembros ya no podrán}} abrir los elementos de dentro (las personas con las que compartiste elementos sueltos los conservan). Se quitan los fijados. Todos en la organización verán el nombre del proyecto.',
  'projectShare.stop.submit': 'Dejar de compartir',
  'projectShare.stop.done': 'Se dejó de compartir “{name}”',
  'projectShare.stop.failed': 'No se pudo dejar de compartir. {reason}',

  'projectShare.settings.title': 'Configuración y miembros',
  'projectShare.settings.back': 'Volver a “{name}”',
  'projectShare.settings.loading': 'Cargando la configuración',
  'projectShare.settings.loadFailed': 'No se pudo cargar la configuración',
  'projectShare.settings.readOnly': 'Solo los gestores pueden cambiar esto.',
  'projectShare.settings.notShared': 'Este proyecto todavía no se comparte con miembros.',
  'projectShare.about.title': 'Nombre y descripción',
  'projectShare.about.name': 'Nombre del proyecto',
  'projectShare.about.description': 'Descripción',
  'projectShare.about.descriptionHint': 'Cuenta a los miembros para qué es este proyecto.',
  'projectShare.about.noDescription': 'Todavía no hay descripción.',
  'projectShare.about.save': 'Guardar',
  'projectShare.about.saved': 'Guardado',
  'projectShare.about.failed': 'No se pudo guardar. {reason}',
  'projectShare.about.nameFailed': 'La descripción se guardó, pero no se pudo cambiar el nombre. {reason}',
  'projectShare.about.descriptionFailed': 'El nombre se cambió, pero no se pudo guardar la descripción. {reason}',
  'projectShare.visibility.title': 'Quién puede verlo',
  'projectShare.visibility.lead': 'Elige si, además de los miembros, todos en la organización pueden verlo.',
  'projectShare.visibility.label': 'Quién puede verlo',
  'projectShare.visibility.members': 'Solo miembros',
  'projectShare.visibility.org.viewer': 'Todos en la organización (pueden ver)',
  'projectShare.visibility.org.commenter': 'Todos en la organización (pueden comentar)',
  'projectShare.visibility.org.editor': 'Todos en la organización (pueden editar)',
  'projectShare.visibility.saved': 'Se cambió quién puede verlo',
  'projectShare.members.title': 'Miembros',
  'projectShare.members.lead': 'El rol decide lo que puede hacer cada persona.',
  'projectShare.members.label': 'Lista de miembros',
  'projectShare.members.name': 'Nombre',
  'projectShare.members.role': 'Rol',
  'projectShare.members.you': 'Tú',
  'projectShare.members.guest': 'Invitado',
  'projectShare.members.roleLabel': 'Rol de {name}',
  'projectShare.members.remove': 'Quitar',
  'projectShare.members.removeLabel': 'Quitar a {name}',
  'projectShare.members.removeTitle': '¿Quitar a {name}?',
  'projectShare.members.removeBody':
    '{name} ya no podrá abrir los elementos de este proyecto (los elementos compartidos con esa persona de forma individual se mantienen).',
  'projectShare.members.removed': 'Se quitó a {name}',
  'projectShare.members.changed': 'Se cambió el rol de {name} a “{role}”',
  'projectShare.members.failed': 'No se pudo hacer. {reason}',
  'projectShare.members.loadFailed': 'No se pudieron cargar los miembros',
  'projectShare.members.guestHidden': 'Los invitados no ven la lista de miembros.',
  'projectShare.members.onlyYou': 'Por ahora solo estás tú. Agrega miembros para usarlo en conjunto.',
  'projectShare.members.unnamed': 'Alguien sin nombre',
  'projectShare.add.title': 'Agregar miembros',
  'projectShare.add.lead':
    'Elige entre las personas de la organización. Invita por correo a personas de fuera de la organización.',
  'projectShare.add.person': 'Persona de la organización',
  'projectShare.add.choose': 'Elegir',
  'projectShare.add.none': 'No queda nadie en la organización para agregar.',
  'projectShare.add.role': 'Rol',
  'projectShare.add.submit': 'Agregar',
  'projectShare.add.done': 'Se agregó a {name}',
  'projectShare.add.byEmail': 'Invitar por correo a alguien de fuera de la organización',
  'projectShare.add.email': 'Correo electrónico',
  'projectShare.add.invite': 'Enviar invitación',
  'projectShare.danger.title': 'Difícil de deshacer',
  'projectShare.danger.lead': 'Estas acciones afectan a todos los miembros.',
  'projectShare.leave.title': 'Salir de este proyecto',
  'projectShare.leave.lead': 'Al salir, tu rol en el proyecto ya no te permite abrir sus elementos.',
  'projectShare.leave.action': 'Salir',
  'projectShare.leave.confirmTitle': '¿Salir de «{name}»?',
  'projectShare.leave.body1':
    'Al salir, tu rol en el proyecto ya no te permite abrir sus elementos (puedes seguir abriendo tus propios elementos y los compartidos contigo de forma individual).',
  'projectShare.leave.bodyOrgWide':
    'Al salir, puedes seguir abriendo los elementos con el rol «Todos en la organización».',
  'projectShare.leave.body2':
    'Tus propios elementos se quedan en el proyecto. Los miembros pueden abrirlos como antes.',
  'projectShare.leave.body3': 'Para volver, pide a una persona que gestiona el proyecto que te añada.',
  'projectShare.leave.done': 'Saliste de «{name}»',
  'projectShare.leave.gone': 'Ya no eres miembro',
  'projectShare.leave.lastManager':
    'Eres la única persona que gestiona el proyecto, así que no puedes salir. Haz que otro miembro gestione el proyecto o usa «Dejar de compartir».',
  'projectShare.leave.conflict': 'Otra persona lo cambió antes.',
  'projectShare.leave.failed': 'No se pudo salir. Inténtalo de nuevo.',
  'projectShare.delete.lead':
    'Los elementos de dentro no se eliminan. Vuelven al nivel superior de la organización y los miembros ya no podrán abrirlos.',

  'projectShare.role.manager': 'Puede gestionar',
  'projectShare.role.editor': 'Puede editar',
  'projectShare.role.commenter': 'Puede comentar',
  'projectShare.role.viewer': 'Puede ver',
  'projectShare.roleDesc.manager':
    'Decide el nombre y la descripción, quién puede verlo y los miembros. También puede dejar de compartirlo o eliminarlo.',
  'projectShare.roleDesc.editor': 'Puede crear cosas dentro, agregar elementos, editarlos y fijarlos.',
  'projectShare.roleDesc.commenter': 'Puede leer los elementos de dentro y comentar.',
  'projectShare.roleDesc.viewer': 'Puede leer los elementos de dentro.',

  'projectShare.appoint.title': 'Elegir un gestor para “{name}”',
  'projectShare.appoint.lead':
    'Elige entre los miembros de este proyecto. El gestor decide los miembros y la configuración.',
  'projectShare.appoint.person': 'Nuevo gestor',
  'projectShare.appoint.none':
    'No hay nadie para elegir. Ningún miembro de este proyecto es miembro de la organización.',
  'projectShare.appoint.submit': 'Hacer gestor',
  'projectShare.appoint.done': '{name} ahora es gestor',
  'projectShare.appoint.loadFailed': 'No se pudieron cargar las personas que puedes elegir',

  'projectShare.nav.shared': 'Compartidos',
  'projectShare.nav.guestProjects': 'Otras organizaciones',
  'projectShare.nav.needsManager': 'Sin gestor',

  'projectShare.move.into':
    '{count, plural, one {# persona de este proyecto podrá} other {# personas de este proyecto podrán}} abrirlo.',
  'projectShare.move.intoGuests':
    '{count, plural, one {# persona de este proyecto podrá} other {# personas de este proyecto podrán}} abrirlo (incluidas personas de fuera de la organización).',
  'projectShare.move.out':
    'Los miembros del proyecto actual ya no podrán abrirlo. Las personas con las que lo compartiste una por una lo conservan.',

  'projectShare.limit.members': 'Este proyecto alcanzó el máximo de personas. Quita a las personas que ya no lo usan.',
  'projectShare.limit.shared':
    'Esta organización alcanzó el máximo de proyectos compartidos con miembros. Deja de compartir un proyecto que ya no uses.',

  'projectShare.error.project_conflict': 'Alguien lo cambió antes. Vuelve a cargar e inténtalo de nuevo.',
  'projectShare.error.project_not_shared': 'Este proyecto no está configurado para compartir con miembros.',
  'projectShare.error.last_manager': 'Un proyecto necesita al menos un gestor. Primero haz gestor a otra persona.',
  'projectShare.error.member_not_eligible': 'Esta persona no está en esta organización. Invítala por correo.',
  'projectShare.error.manager_not_eligible':
    'Elige como gestor a alguien que sea miembro de este proyecto y de la organización.',
  'projectShare.error.guest_cannot_manage': 'Los invitados no pueden ser gestores.',
  'projectShare.error.role_insufficient': 'Solo los gestores pueden hacer esto.',
  'projectShare.error.project_paused': 'No puedes hacer esto mientras el uso compartido está en pausa.',
  'projectShare.error.manager_needed': 'Primero elige un gestor.',
  'projectShare.paused.manager':
    'El uso compartido de este proyecto está en pausa. {count, plural, one {# miembro no puede} other {# miembros no pueden}} abrir los elementos de dentro. No se eliminó nada. Mejora el plan de la organización para reanudarlo.',
  'projectShare.paused.member':
    'El uso compartido de este proyecto está en pausa. Consulta a un administrador de la organización.',
  'projectShare.paused.recheck': 'Comprobar de nuevo',
  'projectShare.paused.resumed': '“{name}” se vuelve a compartir',
  'projectShare.paused.still':
    'El uso compartido sigue en pausa. Mejora el plan de la organización y vuelve a intentarlo.',
  'projectShare.paused.noCreate': 'No puedes crear nada en este proyecto mientras el uso compartido está en pausa.',
  'projectShare.paused.noWiden':
    'No puedes hacer que más personas vean el proyecto mientras el uso compartido está en pausa. Sí puedes limitar quién lo ve.',
  'projectShare.paused.noRaise':
    'No puedes subir un rol mientras el uso compartido está en pausa. Sí puedes bajar roles y quitar miembros.',
  'projectShare.paused.noAdd': 'No puedes agregar miembros mientras el uso compartido está en pausa.',
  'projectShare.paused.noInvite':
    'No puedes invitar a nadie mientras el uso compartido está en pausa. Sí puedes cancelar invitaciones.',
  'projectShare.stop.paused': 'Aunque mejores el plan después, los miembros y los fijados no volverán.',
  'projectShare.nav.paused': 'En pausa',
  'projectShare.error.recheck_limited': 'Se comprobó hace un momento. Espera un minuto y vuelve a intentarlo.',
  'projectShare.error.limits_unavailable': 'No se puede comprobar ahora. Vuelve a intentarlo en un momento.',
}
