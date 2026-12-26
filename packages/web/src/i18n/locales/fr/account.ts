import type { accountJa } from '../ja/account'

export const accountFr: Partial<Record<keyof typeof accountJa, string>> = {
  'account.title': 'Compte',
  'account.lead':
    'Si vous supprimez votre compte, vous êtes déconnecté immédiatement et, après {days} jours, toutes vos données sont effacées définitivement.',
  'account.delete': 'Supprimer le compte',
  'account.deleteTitle': 'Supprimer votre compte ?',
  'account.deleteLead':
    'Une fois la demande faite, vous ne pouvez plus vous connecter pour utiliser l’application. Pendant {days} jours, vous pouvez vous connecter et annuler. Ensuite, ce n’est plus réversible.',
  'account.goes': 'Ce qui est effacé',
  'account.goes.personal':
    '{count, plural, one {# document ou autre élément} other {# documents et autres éléments}} de votre espace personnel (avec les versions, les images et la corbeille)',
  'account.goes.keys':
    '{keys, plural, one {# clé API} other {# clés API}} et {agents, plural, one {# agent connecté} other {# agents connectés}}',
  'account.goes.profile': 'Votre nom, votre adresse e-mail, votre photo et votre compte de connexion',
  'account.goes.mail': 'Historique des e-mails, invitations et avis dans l’application',
  'account.goes.links':
    'Liens publics (ils restent ouverts pendant le délai de grâce et cessent de fonctionner une fois effacés)',
  'account.moves':
    '{count, plural, one {# élément dont vous êtes propriétaire dans les organisations d’équipe d’autres personnes est transféré} other {# éléments dont vous êtes propriétaire dans les organisations d’équipe d’autres personnes sont transférés}} au propriétaire de cette organisation (ou à un administrateur ou un membre s’il n’y en a pas).',
  'account.stays': 'Ce qui reste',
  'account.stays.comments':
    'Les commentaires que vous avez écrits dans les organisations d’autres personnes restent, affichés comme provenant d’un compte supprimé.',
  'account.stays.audit': 'Le journal d’audit ne conserve que votre identifiant (ni nom ni adresse e-mail).',
  'account.stays.billing':
    'Les données de facturation restent chez le prestataire de paiement, comme l’exigent les règles fiscales.',
  'account.stays.consent':
    'Les enregistrements de votre acceptation des conditions (quel texte, sa version, l’heure et votre identifiant) restent.',
  'account.orgs': 'Organisations d’équipe dont vous êtes le seul propriétaire',
  'account.orgs.lead':
    'Transférez d’abord chacune d’elles dans les paramètres de l’organisation, ou choisissez de la supprimer ici.',
  'account.orgs.deleteWith': 'Supprimer « {name} » avec mon compte ({others} autres membres, {items} éléments)',
  'account.blocked.subscription':
    'Une organisation dont vous êtes propriétaire a encore un forfait payant. Arrêtez d’abord le forfait, puis supprimez votre compte.',
  'account.blocked.other': 'Le compte ne peut pas être supprimé pour le moment. Patientez un peu et réessayez.',
  'account.confirm': 'Je comprends qu’après {days} jours, tout sera effacé définitivement',
  'account.deleteConfirm': 'Supprimer mon compte',
  'account.failed': 'Le compte n’a pas pu être supprimé. {reason}',
  'account.error.orgs':
    'Il existe une autre organisation d’équipe dont vous êtes le seul propriétaire. Rouvrez cette fenêtre.',
  'account.error.notActive': 'La suppression de ce compte est déjà programmée. Rechargez la page.',
  'account.loading': 'Chargement…',
  'account.loadFailed': 'Le chargement a échoué. Veuillez réessayer.',
  'app.deletionPending.title': 'La suppression de ce compte est programmée',
  'app.deletionPending.body':
    'Le {date}, tout le contenu de ce compte sera effacé. Annulez pour continuer à l’utiliser comme avant.',
  'app.deletionPending.cancel': 'Annuler la suppression',
  'app.deletionPending.signOut': 'Se déconnecter',
  'app.deletionPending.failed': 'La suppression n’a pas pu être annulée. Veuillez réessayer.',
}
