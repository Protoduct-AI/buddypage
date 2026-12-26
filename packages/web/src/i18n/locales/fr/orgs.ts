import type { orgsJa } from '../ja/orgs'

export const orgsFr: Partial<Record<keyof typeof orgsJa, string>> = {
  'org.switcher': 'Changer d’organisation (actuelle : {name})',
  'org.menuTitle': 'Organisations',
  'org.none': 'Aucune organisation',
  'org.personal': 'Personnel',
  'org.role.owner': 'Propriétaire',
  'org.role.admin': 'Administrateur',
  'org.role.member': 'Membre',
  'org.switched': 'Vous êtes passé à {name}',
  'org.switchFailed': 'Impossible de changer d’organisation. Veuillez réessayer.',
  'org.settings': 'Paramètres de l’organisation',
  'org.create': 'Créer une organisation',
  'org.createTitle': 'Créer une organisation',
  'org.createLead':
    'Créez une organisation pour votre équipe. Vous en devenez le propriétaire et pouvez inviter des personnes depuis les Paramètres.',
  'org.nameLabel': 'Nom de l’organisation',
  'org.createButton': 'Créer',
  'org.created': '{name} a été créée',
  'org.error.notAllowed':
    'Ce compte ne peut pas encore créer d’organisations. Demandez à l’opérateur de ce service de l’autoriser.',
  'org.error.limit':
    'Vous pouvez posséder jusqu’à 10 organisations. Supprimez-en une que vous n’utilisez plus, puis réessayez.',
  'org.error.name': 'Utilisez de 1 à 80 caractères sur une seule ligne.',
  'org.error.generic': 'Impossible de créer l’organisation. Veuillez réessayer dans un instant.',
  'org.from': 'De {name}',
  'org.fromPersonal': 'D’un espace personnel',
  'org.rename': 'Renommer',
  'org.renameTitle': 'Renommer l’organisation',
  'org.renamed': 'Renommée',
  'org.renameFailed': 'Impossible de la renommer. {reason}',
  'org.delete': 'Supprimer l’organisation',
  'org.deleteTitle': 'Supprimer « {name} » ?',
  'org.deleteLead':
    'Seule une organisation sans éléments (corbeille comprise) et sans autres membres peut être supprimée. Cette action est irréversible. Les invitations en attente sont également annulées.',
  'org.deleteConfirm': 'Supprimer',
  'org.deleted': 'Organisation supprimée',
  'org.deleteFailed': 'Impossible de supprimer l’organisation. {reason}',
  'org.error.notEmpty': 'Elle contient encore des éléments (corbeille comprise) ou d’autres membres.',
  'org.error.owner': 'Seul un propriétaire peut supprimer l’organisation.',
  'org.error.notTeam': 'Cela ne fonctionne que dans une organisation d’équipe. Votre espace personnel reste le vôtre.',
  'org.membership.title': 'Votre adhésion',
  'org.membership.lead': 'Votre rôle dans cette organisation : {role}.',
  'org.handOver': 'Transférer la propriété',
  'org.handOverTitle': 'Transférer « {name} »',
  'org.handOverLead':
    'La personne choisie devient propriétaire, et vous prenez le rôle choisi ci-dessous. Pour redevenir propriétaire, vous devrez le demander au nouveau propriétaire.',
  'org.handOverTo': 'Nouveau propriétaire',
  'org.handOverNone':
    'Personne ne peut la recevoir. Invitez d’abord un membre (les invités ne peuvent pas être propriétaires).',
  'org.handOverKeep': 'Votre rôle ensuite',
  'org.handOverConfirm': 'Transférer',
  'org.handedOver': '{name} est maintenant propriétaire',
  'org.handOverFailed': 'Impossible de la transférer. {reason}',
  'org.leave': 'Quitter cette organisation',
  'org.leaveTitle': 'Quitter « {name} » ?',
  'org.leaveLead':
    'Après l’avoir quittée, vous ne pourrez plus ouvrir les éléments de cette organisation. Pour revenir, quelqu’un devra vous inviter à nouveau.',
  'org.leaveShares':
    'Les éléments de cette organisation partagés avec vous nominativement ({count}) ne seront plus partagés avec vous non plus.',
  'org.leaveKeys':
    'Vos clés API et vos agents connectés continuent de fonctionner dans vos autres organisations. Ils n’ont plus accès à celle-ci.',
  'org.leaveLastOwner':
    'Vous êtes le seul propriétaire de cette organisation. Transférez-la d’abord à quelqu’un, puis quittez-la.',
  'org.leaveOwned': 'Vous possédez des éléments ici ({count}, corbeille comprise). Choisissez qui les reprend.',
  'org.leaveNoRecipient': 'Personne ne peut les reprendre. Invitez d’abord un membre, ou supprimez les éléments.',
  'org.leaveRecipient': 'Qui les reprend',
  'org.leaveConfirm': 'Quitter l’organisation',
  'org.left': 'Vous avez quitté « {name} »',
  'org.leaveFailed': 'Impossible de quitter l’organisation. {reason}',
  'org.loading': 'Chargement…',
  'org.loadFailed': 'Impossible de charger ce contenu. Fermez et réessayez.',
}
