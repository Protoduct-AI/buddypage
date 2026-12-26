import type { inviteJa } from '../ja/invite'

export const inviteDe: Partial<Record<keyof typeof inviteJa, string>> = {
  'invite.made': '{who} eingeladen',
  'invite.mail.queued': 'Wir senden die Einladung per E-Mail. Sie können den Link unten auch selbst weitergeben.',
  'invite.mail.delayed': 'Die E-Mail verzögert sich. Sie können den Link kopieren und weitergeben.',
  'invite.mail.off': 'Dieser Server sendet keine E-Mails. Kopieren Sie den Link und geben Sie ihn weiter.',
  'invite.mail.not_sent': 'Die E-Mail konnte nicht gesendet werden. Sie können den Link kopieren und weitergeben.',
  'invite.accessNote':
    'Fügen Sie diese Adresse auch der Zulassungsliste von Cloudflare Access hinzu (das erledigt ein Administrator).',
  'invite.onlyThem':
    'Nur eine Person, die mit der eingeladenen Adresse angemeldet ist, kann den Link verwenden. Er gilt 14 Tage.',
  'invite.once':
    'Dieser Link wird nur jetzt angezeigt. Wenn Sie ihn später brauchen, verwenden Sie „Neuen Link erstellen“ (der alte Link funktioniert dann nicht mehr).',
  'invite.urlLabel': 'Einladungslink',
  'invite.copy': 'Link kopieren',
  'invite.copied': 'Kopiert',
  'invite.copyFailed': 'Kopieren fehlgeschlagen. Kopieren Sie ihn aus dem Linkfeld.',
  'invite.relinked': 'Neuer Link erstellt. Der alte Link funktioniert nicht mehr',
  'invite.pendingTitle': 'Eingeladen',
  'invite.pendingTag': 'Eingeladen (E-Mail)',
  'invite.expiredTag': 'Abgelaufen',
  'invite.until': 'Bis {date}',
  'invite.menu': 'Einladung für {who}: {role}',
  'invite.relink': 'Neuen Link erstellen',
  'invite.revoke': 'Einladung zurückziehen',
  'invite.revoked': 'Einladung für {who} zurückgezogen',
  'invite.loadFailed': 'Die Einladungen konnten nicht geladen werden',
  'invite.failed': 'Das hat nicht funktioniert: {reason}',
  'invite.close': 'Schließen',
  'invite.error.invite_limit':
    'Sie haben heute die maximale Anzahl an Einladungen gesendet. Versuchen Sie es morgen erneut.',
  'invite.error.cannot_invite_self': 'Sie können Ihre eigene Adresse nicht einladen.',
  'invite.error.invalid_email': 'Das ist keine E-Mail-Adresse.',
  'invite.error.invalid_role': 'Mit dieser Rolle können Sie nicht einladen.',
  'invite.error.org_personal':
    'In einen persönlichen Bereich können Sie niemanden einladen. Teilen Sie stattdessen ein Dokument.',
  'invite.error.session_required': 'Das kann nur eine angemeldete Person tun.',
  'invite.error.invite_conflict':
    'In der Zwischenzeit hat sich etwas geändert. Laden Sie neu und versuchen Sie es erneut.',
  'invite.error.not_found': 'Die Einladung wurde nicht gefunden. Laden Sie neu und versuchen Sie es erneut.',
  'invite.org.title': 'Personen einladen',
  'invite.org.lead':
    'Laden Sie per E-Mail in diese Organisation ein. Die Personen treten mit der von Ihnen gewählten Rolle bei.',
  'invite.org.emailLabel': 'E-Mail der einzuladenden Person',
  'invite.org.roleLabel': 'Rolle für die Einladung',
  'invite.org.submit': 'Einladen',
  'invite.org.empty': 'Derzeit ist niemand eingeladen.',
  'invite.page.title': 'Einladung',
  'invite.page.loading': 'Einladung wird geprüft',
  'invite.page.artifact': '{who} hat Sie zu „{title}“ eingeladen.',
  'invite.page.org': '{who} hat Sie zu „{name}“ eingeladen.',
  'invite.page.someone': 'Jemand',
  'invite.page.untitled': 'Unbenannt',
  'invite.page.role': 'Ihre Rolle: {role}',
  'invite.page.expires': 'Gültig bis {date}',
  'invite.page.accept': 'Einladung annehmen',
  'invite.page.accepting': 'Wird angenommen',
  'invite.page.accepted': 'Sie haben die Einladung angenommen.',
  'invite.page.open': 'Öffnen',
  'invite.page.toList': 'Zu Start',
  'invite.page.mine': 'Einladungen für Sie',
  'invite.page.mineLead': 'Noch nicht angenommene Einladungen an die Adresse, mit der Sie angemeldet sind.',
  'invite.page.mineEmpty': 'Es gibt keine Einladungen für Sie.',
  'invite.page.mineUnverified': 'Ihre Anmelde-E-Mail ist nicht bestätigt, daher können Sie keine Einladungen annehmen.',
  'invite.page.kind.artifact': 'Dokument',
  'invite.page.kind.org': 'Organisation',
  'invite.page.from': 'Von {who}',
  'invite.page.noToken':
    'Dieser Link enthält keine Einladung. Öffnen Sie den Link aus der E-Mail oder Nachricht unverändert.',
  'invite.page.error.invite_not_found':
    'Diese Einladung wurde nicht gefunden. Möglicherweise wurde ein neuer Link erstellt oder sie wurde zurückgezogen.',
  'invite.page.error.invite_email_unverified':
    'Ihre Anmelde-E-Mail ist nicht bestätigt, daher können Sie diese Einladung nicht annehmen. Melden Sie sich mit der eingeladenen Adresse an.',
  'invite.page.error.invite_other_email':
    'Diese Einladung wurde an eine andere Adresse gesendet. Melden Sie sich mit dieser Adresse an oder bitten Sie um eine neue Einladung.',
  'invite.page.error.invite_revoked':
    'Diese Einladung wurde zurückgezogen. Wenden Sie sich erneut an die einladende Person.',
  'invite.page.error.invite_expired':
    'Diese Einladung ist abgelaufen. Wenden Sie sich erneut an die einladende Person.',
  'invite.page.error.invite_used': 'Diese Einladung wurde bereits verwendet.',
  'invite.page.error.invite_inviter_lost':
    'Die einladende Person kann keine Personen mehr einladen. Wenden Sie sich an den Inhaber oder einen Administrator.',
  'invite.page.error.invite_removed':
    'Sie wurden aus dieser Organisation entfernt. Bitten Sie einen Administrator, Sie wieder hinzuzufügen.',
  'invite.page.error.invite_external_sharing_off':
    'Das Teilen außerhalb der Organisation ist deaktiviert, daher können Sie nicht annehmen.',
  'invite.page.error.invite_owner': 'Sie sind der Inhaber. Öffnen Sie es über Start.',
  'invite.page.error.invite_personal_org': 'Diese Einladung kann nicht mehr verwendet werden.',
  'invite.page.error.invalid_token': 'Der Link ist nicht korrekt. Öffnen Sie den erhaltenen Link unverändert.',
  'invite.page.error.other':
    'Die Einladung konnte nicht geprüft werden. Warten Sie einen Moment und versuchen Sie es erneut.',
  'invite.page.signedInAs': 'Sie sind als {email} angemeldet.',
}
