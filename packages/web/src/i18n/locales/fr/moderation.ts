import type { moderationJa } from '../ja/moderation'

export const moderationFr: Partial<Record<keyof typeof moderationJa, string>> = {
  'moderation.report': 'Signaler',
  'moderation.reportTitle': 'Signaler cette page publique',
  'moderation.reportLead':
    'Cela prévient l’opérateur du service. Vous n’avez pas besoin de vous connecter. Un signalement n’arrête pas la page à lui seul ; l’opérateur le vérifie d’abord.',
  'moderation.reason': 'Motif',
  'moderation.note': 'Remarque (facultative, 1000 caractères maximum)',
  'moderation.noteHelp': 'N’indiquez ni votre nom ni vos coordonnées. L’opérateur ne répondra pas.',
  'moderation.send': 'Envoyer',
  'moderation.sending': 'Envoi',
  'moderation.cancel': 'Annuler',
  'moderation.sent': 'Merci. Nous avons bien reçu votre signalement.',
  'moderation.limited': 'Trop de signalements en peu de temps. Réessayez plus tard.',
  'moderation.failed': 'Impossible de l’envoyer. Réessayez dans un instant.',
  'moderation.chooseReason': 'Choisissez un motif.',
  'moderation.reason.spam': 'Spam ou publicité',
  'moderation.reason.phishing': 'Hameçonnage ou usurpation d’identité',
  'moderation.reason.malware': 'Code malveillant',
  'moderation.reason.sexual': 'Contenu sexuel',
  'moderation.reason.violence': 'Violence ou danger',
  'moderation.reason.harassment': 'Harcèlement',
  'moderation.reason.illegal': 'Contenu illégal',
  'moderation.reason.copyright': 'Violation du droit d’auteur',
  'moderation.reason.other': 'Autre',
  'moderation.heldTitle': 'Cette page est suspendue',
  'moderation.heldBody':
    'L’opérateur du service a suspendu ce lien. Renseignez-vous auprès de la personne qui l’a partagé.',
  'moderation.review':
    'Ouverte pour un examen par l’opérateur. Les suspensions sont ignorées dans cette vue. Ne transmettez cette page à personne.',
  'moderation.sharingHeld':
    'L’opérateur du service a suspendu le partage et les liens publics pour cet élément (motif : {reason}). Vous pouvez toujours l’ouvrir et l’exporter.',
  'moderation.linkHeld': 'Suspendu par l’opérateur (motif : {reason})',
  'moderation.appeal': 'Contester',
  'moderation.appealSupport': 'Pour contester, contactez l’assistance.',
  'moderation.suspendedTitle': 'L’opérateur du service a suspendu ce compte',
  'moderation.suspendedBody': 'Motif : {reason}. Pour le moment, vous ne pouvez ni utiliser ce compte ni lire son contenu.',
  'moderation.signOut': 'Se déconnecter',
  'share.error.sharing_held': 'L’opérateur du service a suspendu le partage et les liens publics pour cet élément',
  'share.error.moderation_unavailable': 'Impossible de vérifier cela pour le moment. Réessayez dans un instant',
}
