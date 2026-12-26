import type { moderationJa } from '../ja/moderation'

export const moderationDe: Partial<Record<keyof typeof moderationJa, string>> = {
  'moderation.report': 'Melden',
  'moderation.reportTitle': 'Diese öffentliche Seite melden',
  'moderation.reportLead':
    'Dies informiert den Betreiber des Dienstes. Sie müssen sich nicht anmelden. Eine Meldung stoppt die Seite nicht automatisch; der Betreiber prüft sie zuerst.',
  'moderation.reason': 'Grund',
  'moderation.note': 'Anmerkung (optional, bis zu 1000 Zeichen)',
  'moderation.noteHelp': 'Geben Sie weder Ihren Namen noch Kontaktdaten an. Der Betreiber antwortet nicht.',
  'moderation.send': 'Senden',
  'moderation.sending': 'Wird gesendet',
  'moderation.cancel': 'Abbrechen',
  'moderation.sent': 'Vielen Dank. Wir haben Ihre Meldung erhalten.',
  'moderation.limited': 'Zu viele Meldungen in kurzer Zeit. Versuchen Sie es später erneut.',
  'moderation.failed': 'Senden nicht möglich. Versuchen Sie es gleich noch einmal.',
  'moderation.chooseReason': 'Wählen Sie einen Grund.',
  'moderation.reason.spam': 'Spam oder Werbung',
  'moderation.reason.phishing': 'Phishing oder Identitätsbetrug',
  'moderation.reason.malware': 'Schadcode',
  'moderation.reason.sexual': 'Sexuelle Inhalte',
  'moderation.reason.violence': 'Gewalt oder Gefahr',
  'moderation.reason.harassment': 'Belästigung',
  'moderation.reason.illegal': 'Illegale Inhalte',
  'moderation.reason.copyright': 'Urheberrechtsverletzung',
  'moderation.reason.other': 'Sonstiges',
  'moderation.heldTitle': 'Diese Seite ist gestoppt',
  'moderation.heldBody':
    'Der Betreiber des Dienstes hat diesen Link gestoppt. Fragen Sie die Person, die ihn geteilt hat.',
  'moderation.review':
    'Zur Prüfung durch den Betreiber geöffnet. Sperren werden in dieser Ansicht ignoriert. Geben Sie diese Seite an niemanden weiter.',
  'moderation.sharingHeld':
    'Der Betreiber des Dienstes hat das Teilen und öffentliche Links hierfür gestoppt (Grund: {reason}). Sie können es weiterhin öffnen und exportieren.',
  'moderation.linkHeld': 'Vom Betreiber gestoppt (Grund: {reason})',
  'moderation.appeal': 'Einspruch',
  'moderation.appealSupport': 'Für einen Einspruch wenden Sie sich an den Support.',
  'moderation.suspendedTitle': 'Der Betreiber des Dienstes hat dieses Konto gesperrt',
  'moderation.suspendedBody': 'Grund: {reason}. Du kannst dieses Konto derzeit weder nutzen noch seine Inhalte lesen.',
  'moderation.signOut': 'Abmelden',
  'share.error.sharing_held': 'Der Betreiber des Dienstes hat das Teilen und öffentliche Links hierfür gestoppt',
  'share.error.moderation_unavailable': 'Dies kann gerade nicht geprüft werden. Versuchen Sie es gleich noch einmal',
}
