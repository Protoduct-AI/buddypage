import type { adminJa } from '../ja/admin'

export const adminFr: Partial<Record<keyof typeof adminJa, string>> = {
  'admin.title': 'Règles de l’organisation',
  'admin.lead':
    'Les administrateurs choisissent des règles qui s’appliquent à tous les membres de l’organisation. Les modifications prennent effet immédiatement et sont conservées dans le journal d’audit.',
  'admin.readOnly': 'Seuls les administrateurs de l’organisation peuvent modifier ces règles.',
  'admin.on': 'Activé',
  'admin.off': 'Désactivé',
  'admin.saved': 'Enregistré',
  'admin.save': 'Enregistrer',
  'admin.saving': 'Enregistrement',
  'admin.externalSharing': 'Partage externe',
  'admin.externalSharingHelp':
    'Partage avec des personnes extérieures à l’organisation (invités) et liens publics. Désactivé, les invités ne peuvent rien ouvrir et les liens publics s’arrêtent. Le réactiver les rétablit.',
  'admin.publicLinks': 'Liens publics',
  'admin.publicLinksHelp':
    'Liens que tout le monde peut lire sans se connecter. Désactivé, les liens existants s’arrêtent et aucun nouveau lien ne peut être créé. Les liens sont conservés ; réactiver cette option rétablit les mêmes liens.',
  'admin.pages': 'Pages',
  'admin.pagesHelp':
    'Le type qui exécute du code écrit par les utilisateurs. Désactivé, aucune nouvelle page ne peut être créée et les liens publics vers les pages s’arrêtent. Les pages existantes peuvent toujours être ouvertes et exportées.',
  'admin.agents': 'Agents (clés API et MCP)',
  'admin.agentsHelp':
    'Désactivé, ni les clés API ni les agents connectés ne peuvent accéder à quoi que ce soit dans cette organisation. Les clés sont conservées et fonctionnent à nouveau une fois l’option réactivée.',
  'admin.invitePolicy': 'Qui peut inviter des personnes dans l’organisation',
  'admin.invitePolicyHelp':
    'Si les membres peuvent aussi inviter, ils ne peuvent inviter des personnes qu’en tant que membres.',
  'admin.invitePolicy.admins': 'Administrateurs uniquement',
  'admin.invitePolicy.members': 'Membres aussi',
  'admin.domains': 'Domaines e-mail des personnes pouvant être invitées',
  'admin.domainsHelp':
    'Les invitations par e-mail et les nouveaux partages avec des personnes extérieures à l’organisation sont limités à ces domaines. Vide signifie sans limite. Un par ligne (par exemple example.com). Les sous-domaines ne sont pas inclus.',
  'admin.domainsLabel': 'Domaines (un par ligne)',
  'admin.domainsNone': 'Aucune limite',
  'admin.domainsBroken':
    'La liste de domaines enregistrée est illisible : personne ne peut être invité pour le moment. Enregistrez-la à nouveau.',
  'admin.report': 'Où signaler',
  'admin.reportHelp':
    'Affiche « Signaler » sur les pages des liens publics. Une adresse commençant par https, ou une adresse e-mail. Vide, il est masqué.',
  'admin.reportLabel': 'Adresse de signalement (URL ou e-mail)',
  'admin.reportNone': 'Non affiché',
  'admin.reportLink': 'Signaler',
  'admin.error.invalid_setting': 'La valeur n’est pas au bon format.',
  'admin.error.conflict': 'Un autre administrateur a modifié ce paramètre en même temps. Rechargez, puis réessayez.',
  'audit.title': 'Journal d’audit',
  'audit.lead':
    'Qui a fait quoi, et quand : partages, invitations, membres et paramètres. Les titres et le contenu des documents ne sont pas inclus.',
  'audit.csv': 'Exporter en CSV',
  'audit.csvNote': 'Le CSV contient au maximum les 10 000 entrées les plus récentes.',
  'audit.more': 'Charger plus',
  'audit.empty': 'Rien n’a encore été enregistré',
  'audit.error': 'Le journal d’audit n’a pas pu être chargé',
  'audit.col.time': 'Heure',
  'audit.col.who': 'Qui',
  'audit.col.action': 'Quoi',
  'audit.col.target': 'Cible',
  'audit.col.detail': 'Avant et après',
  'audit.who.system': 'Serveur',
  'audit.who.agent': 'Agent de {name}',
  'audit.tableLabel': 'Tableau du journal d’audit',
}
