import type { accountJa } from '../ja/account'

export const accountDe: Partial<Record<keyof typeof accountJa, string>> = {
  'account.title': 'Konto',
  'account.lead':
    'Wenn Sie Ihr Konto löschen, werden Sie sofort abgemeldet, und nach {days} Tagen wird alles von Ihnen endgültig gelöscht.',
  'account.delete': 'Konto löschen',
  'account.deleteTitle': 'Ihr Konto löschen?',
  'account.deleteLead':
    'Nach dem Antrag können Sie sich nicht mehr anmelden, um die App zu nutzen. {days} Tage lang können Sie sich anmelden und den Antrag zurücknehmen. Danach kann dies nicht rückgängig gemacht werden.',
  'account.goes': 'Was gelöscht wird',
  'account.goes.personal':
    '{count, plural, one {# Dokument oder anderes Element} other {# Dokumente und andere Elemente}} in Ihrem persönlichen Bereich (mit Versionen, Bildern und Papierkorb)',
  'account.goes.keys':
    '{keys, plural, one {# API-Schlüssel} other {# API-Schlüssel}} und {agents, plural, one {# verbundener Agent} other {# verbundene Agenten}}',
  'account.goes.profile': 'Ihr Name, Ihre E-Mail-Adresse, Ihr Bild und Ihr Anmeldekonto',
  'account.goes.mail': 'E-Mail-Protokolle, Einladungen und Hinweise in der App',
  'account.goes.links':
    'Öffentliche Links (sie bleiben während der Schonfrist erreichbar und funktionieren nach dem Löschen nicht mehr)',
  'account.moves':
    '{count, plural, one {# Element, das Ihnen in Team-Organisationen anderer Personen gehört, geht} other {# Elemente, die Ihnen in Team-Organisationen anderer Personen gehören, gehen}} an den Inhaber dieser Organisation über (oder, falls keiner vorhanden ist, an einen Administrator oder ein Mitglied).',
  'account.stays': 'Was erhalten bleibt',
  'account.stays.comments':
    'Kommentare, die Sie in Organisationen anderer Personen geschrieben haben, bleiben erhalten und werden als von einem gelöschten Konto angezeigt.',
  'account.stays.audit': 'Das Audit-Protokoll behält nur Ihre ID (keinen Namen und keine E-Mail-Adresse).',
  'account.stays.billing': 'Abrechnungsdaten verbleiben gemäß den Steuervorschriften beim Zahlungsanbieter.',
  'account.stays.consent':
    'Die Nachweise Ihrer Zustimmung zu den Bedingungen (welcher Text, seine Version, der Zeitpunkt und Ihre ID) bleiben erhalten.',
  'account.orgs': 'Team-Organisationen, deren alleiniger Inhaber Sie sind',
  'account.orgs.lead':
    'Übertragen Sie jede zuerst in den Einstellungen der Organisation oder wählen Sie hier, sie zu löschen.',
  'account.orgs.deleteWith': '„{name}“ mit meinem Konto löschen ({others} weitere Mitglieder, {items} Elemente)',
  'account.blocked.subscription':
    'Eine Organisation, deren Inhaber Sie sind, hat noch einen kostenpflichtigen Tarif. Beenden Sie zuerst den Tarif und löschen Sie dann Ihr Konto.',
  'account.blocked.other': 'Das Konto kann gerade nicht gelöscht werden. Warten Sie kurz und versuchen Sie es erneut.',
  'account.confirm': 'Mir ist bewusst, dass dies nach {days} Tagen endgültig gelöscht wird',
  'account.deleteConfirm': 'Mein Konto löschen',
  'account.failed': 'Das Konto konnte nicht gelöscht werden. {reason}',
  'account.error.orgs':
    'Es gibt eine weitere Team-Organisation, deren alleiniger Inhaber Sie sind. Öffnen Sie dieses Fenster erneut.',
  'account.error.notActive': 'Dieses Konto ist bereits zur Löschung vorgemerkt. Laden Sie die Seite neu.',
  'account.loading': 'Wird geladen …',
  'account.loadFailed': 'Dies konnte nicht geladen werden. Bitte versuchen Sie es erneut.',
  'app.deletionPending.title': 'Dieses Konto ist zur Löschung vorgemerkt',
  'app.deletionPending.body':
    'Am {date} wird alles in diesem Konto gelöscht. Brechen Sie die Löschung ab, um es wie bisher weiter zu nutzen.',
  'app.deletionPending.cancel': 'Löschung abbrechen',
  'app.deletionPending.signOut': 'Abmelden',
  'app.deletionPending.failed': 'Die Löschung konnte nicht abgebrochen werden. Bitte versuchen Sie es erneut.',
}
