import type { projectShareJa } from '../ja/project-share'

export const projectShareFr: Partial<Record<keyof typeof projectShareJa, string>> = {
  'projectShare.state.onlyMe': 'Configuré pour le partage avec des membres. Vous êtes seul pour l’instant',
  'projectShare.state.needsManager': 'Ce projet n’a pas de gestionnaire',
  'projectShare.action.share': 'Partager avec des membres',
  'projectShare.action.settings': 'Paramètres et membres',
  'projectShare.action.addMembers': 'Ajouter des membres',
  'projectShare.action.appoint': 'Choisir un gestionnaire',

  'projectShare.share.title': 'Partager « {name} » avec des membres ?',
  'projectShare.share.items':
    'Les membres que vous ajouterez désormais pourront ouvrir {count, plural, one {le # élément} other {les # éléments}} de ce projet.',
  'projectShare.share.itemsMore':
    'Les membres que vous ajouterez désormais pourront ouvrir les {count} éléments ou plus de ce projet.',
  'projectShare.share.itemsUnknown':
    'Les membres que vous ajouterez désormais pourront ouvrir les éléments de ce projet.',
  'projectShare.share.name': 'Seuls les membres verront le nom du projet.',
  'projectShare.share.undo': 'Vous pouvez annuler à tout moment avec « Arrêter le partage ».',
  'projectShare.share.details': 'En savoir plus sur le fonctionnement',
  'projectShare.share.detailRoles':
    'Chaque membre a un rôle, qui décide de ce qu’il peut faire. Changez les rôles dans « Paramètres et membres ».',
  'projectShare.share.detailAdmins':
    'Les administrateurs de l’organisation ne peuvent pas ouvrir les éléments à l’intérieur s’ils ne sont pas membres.',
  'projectShare.share.detailNamed':
    'Les personnes avec qui vous avez partagé des éléments un par un peuvent toujours les ouvrir.',
  'projectShare.share.others':
    'Les éléments d’autres personnes ({count, plural, one {# élément} other {# éléments}}) reviendront au niveau supérieur de l’organisation (nous préviendrons leurs propriétaires).',
  'projectShare.share.othersAgree':
    'J’accepte que les éléments d’autres personnes reviennent au niveau supérieur de l’organisation',
  'projectShare.share.othersChanged':
    'Le nombre d’éléments d’autres personnes a changé. Vérifiez le nombre et acceptez de nouveau.',
  'projectShare.share.submit': 'Partager avec des membres',
  'projectShare.share.done': 'Vous pouvez maintenant partager « {name} » avec des membres',
  'projectShare.share.returned':
    '{count, plural, one {# élément} other {# éléments}} d’autres personnes remis au niveau supérieur de l’organisation',
  'projectShare.share.failed': 'Impossible de partager avec des membres. {reason}',

  'projectShare.stop.action': 'Arrêter le partage',
  'projectShare.stop.lead':
    'Les membres ne pourront plus ouvrir les éléments à l’intérieur, et le projet servira seulement à s’organiser.',
  'projectShare.stop.title': 'Arrêter le partage de « {name} » ?',
  'projectShare.stop.body':
    '{count, plural, one {# membre ne pourra} other {# membres ne pourront}} plus ouvrir les éléments à l’intérieur (les personnes avec qui vous avez partagé des éléments un par un les gardent). Les épingles sont retirées. Tout le monde dans l’organisation verra le nom du projet.',
  'projectShare.stop.submit': 'Arrêter le partage',
  'projectShare.stop.done': 'Partage de « {name} » arrêté',
  'projectShare.stop.failed': 'Impossible d’arrêter le partage. {reason}',

  'projectShare.settings.title': 'Paramètres et membres',
  'projectShare.settings.back': 'Retour à « {name} »',
  'projectShare.settings.loading': 'Chargement des paramètres',
  'projectShare.settings.loadFailed': 'Impossible de charger les paramètres',
  'projectShare.settings.readOnly': 'Seuls les gestionnaires peuvent modifier ceci.',
  'projectShare.settings.notShared': 'Ce projet n’est pas encore partagé avec des membres.',
  'projectShare.about.title': 'Nom et description',
  'projectShare.about.name': 'Nom du projet',
  'projectShare.about.description': 'Description',
  'projectShare.about.descriptionHint': 'Expliquez aux membres à quoi sert ce projet.',
  'projectShare.about.noDescription': 'Pas encore de description.',
  'projectShare.about.save': 'Enregistrer',
  'projectShare.about.saved': 'Enregistré',
  'projectShare.about.failed': 'Impossible d’enregistrer. {reason}',
  'projectShare.about.nameFailed': 'La description a été enregistrée, mais le nom n’a pas pu être modifié. {reason}',
  'projectShare.about.descriptionFailed':
    'Le nom a été modifié, mais la description n’a pas pu être enregistrée. {reason}',
  'projectShare.visibility.title': 'Qui peut le voir',
  'projectShare.visibility.lead':
    'Choisissez si tout le monde dans l’organisation peut aussi le voir, pas seulement les membres.',
  'projectShare.visibility.label': 'Qui peut le voir',
  'projectShare.visibility.members': 'Membres uniquement',
  'projectShare.visibility.org.viewer': 'Tout le monde dans l’organisation (peut voir)',
  'projectShare.visibility.org.commenter': 'Tout le monde dans l’organisation (peut commenter)',
  'projectShare.visibility.org.editor': 'Tout le monde dans l’organisation (peut modifier)',
  'projectShare.visibility.saved': 'Qui peut le voir a été modifié',
  'projectShare.members.title': 'Membres',
  'projectShare.members.lead': 'Le rôle décide de ce que chaque personne peut faire.',
  'projectShare.members.label': 'Liste des membres',
  'projectShare.members.name': 'Nom',
  'projectShare.members.role': 'Rôle',
  'projectShare.members.you': 'Vous',
  'projectShare.members.guest': 'Invité',
  'projectShare.members.roleLabel': 'Rôle de {name}',
  'projectShare.members.remove': 'Retirer',
  'projectShare.members.removeLabel': 'Retirer {name}',
  'projectShare.members.removeTitle': 'Retirer {name} ?',
  'projectShare.members.removeBody':
    '{name} ne pourra plus ouvrir les éléments de ce projet (les éléments partagés avec cette personne un par un restent).',
  'projectShare.members.removed': '{name} retiré',
  'projectShare.members.changed': 'Rôle de {name} changé en « {role} »',
  'projectShare.members.failed': 'Impossible de faire cela. {reason}',
  'projectShare.members.loadFailed': 'Impossible de charger les membres',
  'projectShare.members.guestHidden': 'Les invités ne voient pas la liste des membres.',
  'projectShare.members.onlyYou': 'Vous êtes seul pour l’instant. Ajoutez des membres pour l’utiliser ensemble.',
  'projectShare.members.unnamed': 'Une personne sans nom',
  'projectShare.add.title': 'Ajouter des membres',
  'projectShare.add.lead':
    'Choisissez parmi les personnes de l’organisation. Invitez par e-mail les personnes hors de l’organisation.',
  'projectShare.add.person': 'Personne de l’organisation',
  'projectShare.add.choose': 'Choisir',
  'projectShare.add.none': 'Il ne reste personne à ajouter dans l’organisation.',
  'projectShare.add.role': 'Rôle',
  'projectShare.add.submit': 'Ajouter',
  'projectShare.add.done': '{name} ajouté',
  'projectShare.add.byEmail': 'Inviter par e-mail une personne hors de l’organisation',
  'projectShare.add.email': 'Adresse e-mail',
  'projectShare.add.invite': 'Envoyer l’invitation',
  'projectShare.danger.title': 'Difficile à annuler',
  'projectShare.danger.lead': 'Ces actions concernent tous les membres.',
  'projectShare.leave.title': 'Quitter ce projet',
  'projectShare.leave.lead': 'Après votre départ, votre rôle dans le projet ne vous permet plus d’ouvrir ses éléments.',
  'projectShare.leave.action': 'Quitter',
  'projectShare.leave.confirmTitle': 'Quitter « {name} » ?',
  'projectShare.leave.body1':
    'Après votre départ, votre rôle dans le projet ne vous permet plus d’ouvrir ses éléments (vous pouvez toujours ouvrir vos propres éléments et ceux partagés avec vous individuellement).',
  'projectShare.leave.bodyOrgWide':
    'Après votre départ, vous pouvez toujours ouvrir les éléments grâce au rôle « Tout le monde dans l’organisation ».',
  'projectShare.leave.body2':
    'Vos propres éléments restent dans le projet. Les membres peuvent les ouvrir comme avant.',
  'projectShare.leave.body3': 'Pour revenir, demandez à une personne qui gère le projet de vous ajouter.',
  'projectShare.leave.done': 'Vous avez quitté « {name} »',
  'projectShare.leave.gone': 'Vous n’êtes plus membre',
  'projectShare.leave.lastManager':
    'Vous êtes la seule personne qui gère le projet : vous ne pouvez pas le quitter. Confiez la gestion à un autre membre ou utilisez « Arrêter le partage ».',
  'projectShare.leave.conflict': 'Quelqu’un d’autre a modifié ceci avant vous.',
  'projectShare.leave.failed': 'Impossible de quitter. Veuillez réessayer.',
  'projectShare.delete.lead':
    'Les éléments à l’intérieur ne sont pas supprimés. Ils reviennent au niveau supérieur de l’organisation, et les membres ne peuvent plus les ouvrir.',

  'projectShare.role.manager': 'Peut gérer',
  'projectShare.role.editor': 'Peut modifier',
  'projectShare.role.commenter': 'Peut commenter',
  'projectShare.role.viewer': 'Peut voir',
  'projectShare.roleDesc.manager':
    'Décide du nom, de la description, de qui peut le voir et des membres. Peut aussi arrêter le partage ou le supprimer.',
  'projectShare.roleDesc.editor':
    'Peut créer des choses à l’intérieur, ajouter des éléments, les modifier et les épingler.',
  'projectShare.roleDesc.commenter': 'Peut lire les éléments à l’intérieur et commenter.',
  'projectShare.roleDesc.viewer': 'Peut lire les éléments à l’intérieur.',

  'projectShare.appoint.title': 'Choisir un gestionnaire pour « {name} »',
  'projectShare.appoint.lead':
    'Choisissez parmi les membres de ce projet. Un gestionnaire décide des membres et des paramètres.',
  'projectShare.appoint.person': 'Nouveau gestionnaire',
  'projectShare.appoint.none':
    'Personne ne peut être choisi. Aucun membre de ce projet n’est membre de l’organisation.',
  'projectShare.appoint.submit': 'Nommer gestionnaire',
  'projectShare.appoint.done': '{name} est maintenant gestionnaire',
  'projectShare.appoint.loadFailed': 'Impossible de charger les personnes que vous pouvez choisir',

  'projectShare.nav.shared': 'Partagés',
  'projectShare.nav.guestProjects': 'Autres organisations',
  'projectShare.nav.needsManager': 'Sans gestionnaire',

  'projectShare.move.into':
    '{count, plural, one {# personne de ce projet pourra} other {# personnes de ce projet pourront}} l’ouvrir.',
  'projectShare.move.intoGuests':
    '{count, plural, one {# personne de ce projet pourra} other {# personnes de ce projet pourront}} l’ouvrir (y compris des personnes hors de l’organisation).',
  'projectShare.move.out':
    'Les membres du projet actuel ne pourront plus l’ouvrir. Les personnes avec qui vous l’avez partagé une par une le gardent.',

  'projectShare.limit.members':
    'Ce projet a atteint le nombre maximal de personnes. Retirez celles qui ne l’utilisent plus.',
  'projectShare.limit.shared':
    'Cette organisation a atteint le nombre maximal de projets partagés avec des membres. Arrêtez le partage d’un projet que vous n’utilisez plus.',

  'projectShare.error.project_conflict': 'Quelqu’un l’a modifié avant vous. Rechargez, puis réessayez.',
  'projectShare.error.project_not_shared': 'Ce projet n’est pas configuré pour le partage avec des membres.',
  'projectShare.error.last_manager':
    'Un projet a besoin d’au moins un gestionnaire. Nommez d’abord quelqu’un d’autre gestionnaire.',
  'projectShare.error.member_not_eligible':
    'Cette personne ne fait pas partie de cette organisation. Invitez-la par e-mail.',
  'projectShare.error.manager_not_eligible':
    'Choisissez comme gestionnaire une personne membre de ce projet et de l’organisation.',
  'projectShare.error.guest_cannot_manage': 'Les invités ne peuvent pas être gestionnaires.',
  'projectShare.error.role_insufficient': 'Seuls les gestionnaires peuvent faire cela.',
  'projectShare.error.project_paused': 'Impossible de faire cela tant que le partage est en pause.',
  'projectShare.error.manager_needed': 'Choisissez d’abord un gestionnaire.',
  'projectShare.paused.manager':
    'Le partage de ce projet est en pause. {count, plural, one {# membre ne peut pas} other {# membres ne peuvent pas}} ouvrir les éléments à l’intérieur. Rien n’a été supprimé. Passez l’organisation à un forfait supérieur pour le reprendre.',
  'projectShare.paused.member': 'Le partage de ce projet est en pause. Demandez à un administrateur de l’organisation.',
  'projectShare.paused.recheck': 'Vérifier à nouveau',
  'projectShare.paused.resumed': 'Le partage de « {name} » a repris',
  'projectShare.paused.still':
    'Le partage est toujours en pause. Passez l’organisation à un forfait supérieur, puis réessayez.',
  'projectShare.paused.noCreate': 'Vous ne pouvez rien créer dans ce projet tant que le partage est en pause.',
  'projectShare.paused.noWiden':
    'Vous ne pouvez pas montrer le projet à plus de personnes tant que le partage est en pause. Vous pouvez toujours restreindre l’accès.',
  'projectShare.paused.noRaise':
    'Vous ne pouvez pas augmenter un rôle tant que le partage est en pause. Vous pouvez toujours baisser un rôle et retirer des membres.',
  'projectShare.paused.noAdd': 'Vous ne pouvez pas ajouter de membres tant que le partage est en pause.',
  'projectShare.paused.noInvite':
    'Vous ne pouvez inviter personne tant que le partage est en pause. Vous pouvez toujours annuler des invitations.',
  'projectShare.stop.paused': 'Même avec un forfait supérieur, les membres et les épingles ne reviendront pas.',
  'projectShare.nav.paused': 'En pause',
  'projectShare.error.recheck_limited':
    'La vérification vient d’être faite. Attendez environ une minute, puis réessayez.',
  'projectShare.error.limits_unavailable': 'Impossible de vérifier pour le moment. Réessayez dans un instant.',
}
