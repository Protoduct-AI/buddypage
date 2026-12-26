import type { noticesJa } from '../ja/notifications'

export const notificationsFr: Partial<Record<keyof typeof noticesJa, string>> = {
  'notices.title': 'Notifications',
  'notices.open': 'Notifications',
  'notices.openUnread': 'Notifications ({count} non lues)',
  'notices.readAll': 'Tout marquer comme lu',
  'notices.readAllDone': 'Tout a été marqué comme lu',
  'notices.empty': 'Aucune notification',
  'notices.loading': 'Chargement',
  'notices.failed': 'Impossible de charger les notifications.',
  'notices.retry': 'Réessayer',
  'notices.type.approval': 'Approbation demandée',
  'notices.type.question': 'Un agent pose une question',
  'notices.type.reply': 'Un agent a répondu',
  'notices.type.mentionBody': 'Vous avez été mentionné dans un document',
  'notices.type.mentionComment': 'Vous avez été mentionné dans un commentaire',
  'notices.type.commentThread': 'Nouveau commentaire',
  'notices.type.commentReply': 'Nouvelle réponse à un commentaire',
  'notices.unread': 'Non lue',
  'notices.done': 'Terminé',
  'notices.hint': 'Ouvrez-en une pour voir les détails.',
  'notices.mail.title': 'Notifications par e-mail',
  'notices.mail.lead':
    'Recevez aussi vos notifications par e-mail. Les notifications d’une même conversation sont regroupées en un seul e-mail toutes les 10 minutes.',
  'notices.mail.error': 'Impossible de charger vos paramètres d’e-mail',
  'notices.mail.none':
    'Ce déploiement n’envoie pas d’e-mails. Les notifications n’apparaissent que dans l’application.',
  'notices.mail.unavailable':
    'L’envoi d’e-mails est mal configuré et ne peut pas fonctionner pour le moment. Veuillez prévenir votre administrateur.',
  'notices.mail.noEmail':
    'Votre connexion n’a pas d’adresse e-mail, aucun e-mail ne peut donc être envoyé. Les notifications apparaissent toujours dans l’application.',
  'notices.mail.undeliverable':
    'Les e-mails vers cette adresse n’ont pas pu être remis. Nous n’en enverrons plus pendant un certain temps.',
  'notices.mail.all': 'Recevoir des e-mails',
  'notices.mail.allHelp':
    'Si désactivé, aucun e-mail de notification n’est envoyé, quels que soient les réglages ci-dessous.',
  'notices.mail.allOn': 'Notifications par e-mail activées',
  'notices.mail.allOff': 'Notifications par e-mail désactivées',
  'notices.mail.catOn': 'E-mails activés pour ce type',
  'notices.mail.catOff': 'E-mails désactivés pour ce type',
  'notices.mail.cat.mention': 'Vous êtes mentionné',
  'notices.mail.cat.mentionHelp': 'Quand quelqu’un vous mentionne dans un document ou un commentaire.',
  'notices.mail.cat.reply': 'Réponses à vos commentaires',
  'notices.mail.cat.replyHelp': 'Quand une personne ou un agent répond dans une conversation où vous avez écrit.',
  'notices.mail.cat.comment': 'Nouveaux commentaires sur vos documents',
  'notices.mail.cat.commentHelp':
    'Quand une nouvelle conversation commence sur un document ou un tableau blanc dont vous êtes propriétaire.',
  'notices.mail.cat.approval': 'Demandes d’approbation',
  'notices.mail.cat.approvalHelp': 'Quand un agent vous demande d’approuver une modification de votre document.',
  'notices.mail.cat.question': 'Cartes de question',
  'notices.mail.cat.questionHelp': 'Quand un agent pose une question sur un document que vous pouvez modifier.',
  'notices.mail.privacy':
    'Les e-mails ne contiennent jamais le texte des documents ou des commentaires — seulement qui a fait quoi et un lien pour l’ouvrir. Les e-mails utilisent la langue de cet écran.',
}
