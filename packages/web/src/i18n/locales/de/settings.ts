import type { settingsJa } from '../ja/settings'

export const settingsDe: Partial<Record<keyof typeof settingsJa, string>> = {
  'settings.title': 'Einstellungen',
  'settings.lead':
    'Darstellung des Bildschirms, E-Mail-Benachrichtigungen, Verbinden von Agents und die Regeln Ihrer Organisation.',
  'settings.loading': 'Wird geladen',
  'settings.retry': 'Erneut versuchen',
  'settings.never': 'Noch nicht verwendet',
  'settings.noExpiry': 'Kein Ablauf',
  'settings.userFallback': 'Benutzer',
  'settings.failed': 'Das hat nicht funktioniert. {reason}',

  'settings.profile.title': 'Anzeigename',
  'settings.profile.lead':
    'Ihr Name in Einladungs-E-Mails und auf den Bildschirmen anderer. Ihre Anmeldung hat keinen Namen, legen Sie ihn hier fest.',
  'settings.profile.label': 'Name',
  'settings.profile.save': 'Speichern',
  'settings.profile.saved': 'Name gespeichert',
  'settings.profile.help':
    'Bis zu 40 Zeichen. Namen, die wie ein Link oder eine E-Mail-Adresse aussehen, sind nicht erlaubt.',
  'settings.profile.error.invalid':
    'Dieser Name kann nicht verwendet werden. Höchstens 40 Zeichen und nichts, das wie ein Link oder eine E-Mail-Adresse aussieht.',
  'settings.profile.error.fromLogin':
    'Ihr Name stammt aus Ihren Anmeldeeinstellungen und kann hier nicht geändert werden.',
  'settings.profile.error.other':
    'Der Name konnte nicht gespeichert werden. Warten Sie einen Moment und versuchen Sie es erneut.',
  'settings.profile.nudge':
    'Derzeit steht in Ihren Einladungs-E-Mails „ein anderer Benutzer“. Geben Sie Ihren Namen ein, damit sie mit Ihrem Namen ankommen.',
  'settings.profile.ask.title': 'Wie heißen Sie?',
  'settings.profile.ask.body':
    'Er erscheint in Einladungs-E-Mails und auf den Bildschirmen anderer. Ohne Namen steht in Ihren Einladungs-E-Mails „ein anderer Benutzer“.',
  'settings.profile.ask.later': 'Später',
  'settings.display.title': 'Darstellung',
  'settings.display.lead': 'Diese Einstellungen gelten nur für Ihren Bildschirm. Niemand sonst sieht eine Änderung.',
  'settings.display.error': 'Ihre Darstellungseinstellungen konnten nicht geladen werden',
  'settings.display.labels': 'Namen auf Werkzeugschaltflächen anzeigen',
  'settings.display.labelsHelp':
    'In der Dokument-Werkzeugleiste Namen wie „Fett“ neben den Symbolen anzeigen. Wenn aus, werden nur Symbole angezeigt.',
  'settings.display.on': 'An',
  'settings.display.off': 'Aus',
  'settings.display.labelsTurnedOn': 'Werkzeugschaltflächen zeigen jetzt Namen',
  'settings.display.labelsTurnedOff': 'Werkzeugschaltflächen zeigen jetzt nur Symbole',
  'settings.display.singleKeys': 'Einzeltasten-Kürzel verwenden',
  'settings.display.singleKeysHelp':
    'In der Liste: D (neues Dokument), B (neues Whiteboard), / (Titel durchsuchen). In einem schreibgeschützten Dokument: C (markierten Text kommentieren). Sie funktionieren nicht, während Sie in ein Feld tippen. Schalten Sie sie aus, wenn sie mit einem Screenreader oder einer Spracheingabe kollidieren. In diesem Browser gespeichert.',
  'settings.display.singleKeysTurnedOn': 'Einzeltasten-Kürzel sind ein',
  'settings.display.singleKeysTurnedOff': 'Einzeltasten-Kürzel sind aus',

  'settings.keys.title': 'API-Schlüssel (erweitert)',
  'settings.keys.liveCount': 'Aktive Schlüssel: {count}',
  'settings.keys.lead':
    'Schlüssel für Stellen, die keinen Zugriff im Browser erlauben können, etwa Skripte, Server und nächtliche Jobs. Ein neuer Schlüssel wird einmal angezeigt, direkt nach dem Erstellen. Sie sehen nur Ihre eigenen Schlüssel.',
  'settings.keys.create': 'Schlüssel erstellen',
  'settings.keys.empty': 'Sie haben noch keine Schlüssel.',
  'settings.keys.error': 'Ihre Schlüssel konnten nicht geladen werden',
  'settings.keys.col.name': 'Name',
  'settings.keys.col.scopes': 'Darf',
  'settings.keys.col.created': 'Erstellt',
  'settings.keys.col.expires': 'Läuft ab',
  'settings.keys.col.lastUsed': 'Zuletzt verwendet',
  'settings.keys.col.status': 'Status',
  'settings.keys.col.actions': 'Aktionen',
  'settings.keys.status.active': 'Aktiv',
  'settings.keys.status.expired': 'Abgelaufen',
  'settings.keys.status.revoked': 'Widerrufen',
  'settings.keys.status.unusable': 'Nicht verwendbar',
  'settings.keys.revoke': 'Widerrufen',
  'settings.keys.revokeLabel': '{name} widerrufen',
  'settings.keys.revokeTitle': '„{name}“ widerrufen?',
  'settings.keys.revokeBody':
    'Skripte, die diesen Schlüssel verwenden, funktionieren sofort nicht mehr. Dies kann nicht rückgängig gemacht werden.',
  'settings.keys.revoked': '„{name}“ widerrufen',
  'settings.keys.scope.artifacts:read': 'Lesen',
  'settings.keys.scope.artifacts:write': 'Schreiben',
  'settings.keys.scope.comments:reply': 'Nur antworten',
  'settings.keys.scope.sharing:write': 'Teilen ändern',
  'settings.keys.scope.artifacts:delete': 'In den Papierkorb verschieben',
  'settings.keys.dialog.title': 'Schlüssel erstellen',
  'settings.keys.dialog.lead':
    'Wählen Sie einen Namen, einen Ablauf und was der Schlüssel darf. Ein Ablauf ist erforderlich.',
  'settings.keys.dialog.humanNote':
    'Agents, die Menschen nutzen, etwa Chat-Apps und Editoren, brauchen keinen Schlüssel. Verwenden Sie die URL unter „Agent verbinden“.',
  'settings.keys.dialog.name': 'Name',
  'settings.keys.dialog.namePlaceholder': 'z. B. Morgenzusammenfassung',
  'settings.keys.dialog.expiry': 'Läuft ab in',
  'settings.keys.dialog.days': '{days} Tagen',
  'settings.keys.dialog.scopes': 'Darf',
  'settings.keys.dialog.scopesHint': 'Wählen Sie mindestens eine Option. Wählen Sie nur, was Sie brauchen.',
  'settings.keys.dialog.replyDetail':
    'Nur auf an Agents gesendete Kommentar-Threads antworten und sie erledigen. Kann keine Inhalte schreiben. Lesen wird ebenfalls hinzugefügt.',
  'settings.keys.dialog.writeWarning':
    'Mit Schreiben kann ein Agent den Inhalt aufgrund eines Kommentars ändern. Damit er nur auf Kommentare antwortet, wählen Sie stattdessen Nur antworten.',
  'settings.keys.dialog.submit': 'Erstellen',
  'settings.keys.dialog.creating': 'Wird erstellt …',
  'settings.keys.secret.title': 'Ihr neuer Schlüssel',
  'settings.keys.secret.lead':
    'Dieser Schlüssel wird nur jetzt angezeigt. Kopieren Sie ihn an einen sicheren Ort, bevor Sie dies schließen.',
  'settings.keys.secret.label': 'Neuer Schlüssel',
  'settings.keys.secret.copy': 'Schlüssel kopieren',
  'settings.keys.secret.copied': 'Schlüssel kopiert',
  'settings.keys.secret.copyFailed': 'Kopieren nicht möglich. Markieren Sie den Text im Feld und kopieren Sie ihn.',
  'settings.keys.secret.lost':
    'Falls Sie ihn nicht erhalten haben, widerrufen Sie diesen Schlüssel in der Liste und erstellen Sie einen neuen.',
  'settings.keys.secret.done': 'Ich habe ihn kopiert',
  'settings.keys.error.invalid_name': 'Geben Sie einen Namen ein (bis zu {max} Zeichen).',
  'settings.keys.error.invalid_expiry': 'Wählen Sie einen Ablauf.',
  'settings.keys.error.invalid_scopes': 'Wählen Sie mindestens eine Sache, die der Schlüssel darf.',
  'settings.keys.error.api_key_limit':
    'Sie können bis zu {max} aktive Schlüssel haben. Widerrufen Sie zuerst einen, den Sie nicht mehr verwenden.',
  'settings.keys.error.no_response':
    'Der Schlüssel ist nicht angekommen. Wenn ein neuer Schlüssel in der Liste erscheint, widerrufen Sie ihn und erstellen Sie einen anderen.',

  'settings.agents.title': 'Agent verbinden',
  'settings.agents.lead':
    'Fügen Sie diese URL zu den MCP-Verbindungen des Agents hinzu. Es öffnet sich ein Browserfenster, in dem Sie ihn erlauben.',
  'settings.agents.reach':
    'Ein Agent, den Sie erlauben, kann im Rahmen dessen, was Sie erlaubt haben, auf alles zugreifen, was Sie öffnen können (einschließlich Inhalten, die andere Personen oder Organisationen mit Ihnen geteilt haben).',
  'settings.agents.orgOff':
    'Agents sind in dieser Organisation deaktiviert (ein Administrator kann dies in den Organisationsregeln ändern).',
  'settings.agents.listTitle': 'Verbundene Agents',
  'settings.agents.empty': 'Noch keine Agents. Fügen Sie die URL oben zu einem Agent hinzu, dann erscheint er hier.',
  'settings.agents.col.expires': 'Gültig bis',
  'settings.agents.expiresExtends': '{day} (verlängert sich bei Nutzung)',
  'settings.agents.thisSession': 'Nur diese Sitzung',
  'settings.agents.listLead':
    'Ein Agent bleibt verbunden, solange er genutzt wird. Widerrufen Sie ihn, wenn Sie ihn nicht mehr nutzen.',
  'settings.agents.longConnected': 'Seit über 180 Tagen verbunden',
  'settings.agents.lastUsedInline': 'Zuletzt verwendet: {day}',
  'settings.agents.error': 'Ihre verbundenen Agents konnten nicht geladen werden',
  'settings.agents.unnamed': 'Unbenannter Agent',
  'settings.agents.col.name': 'Agent',
  'settings.agents.col.host': 'Sendet an',
  'settings.agents.col.scopes': 'Berechtigungen',
  'settings.agents.col.created': 'Verbunden',
  'settings.agents.col.lastUsed': 'Zuletzt verwendet',
  'settings.agents.scope.artifacts:read': 'Lesen',
  'settings.agents.scope.artifacts:write': 'Schreiben',
  'settings.agents.scope.comments:reply': 'Nur antworten',
  'settings.agents.scope.sharing:write': 'Teilen ändern',
  'settings.agents.scope.offline_access': 'Verbunden bleiben',
  'settings.agents.revoke': 'Widerrufen',
  'settings.agents.revokeLabel': 'Zugriff für {name} widerrufen',
  'settings.agents.revokeTitle': 'Zugriff für „{name}“ widerrufen?',
  'settings.agents.revokeBody':
    'Dieser Agent kann Ihre Dokumente nicht mehr lesen. Um ihn wieder zu nutzen, verbinden Sie ihn erneut.',
  'settings.agents.revoked': 'Zugriff für „{name}“ widerrufen',
  'settings.agents.place.title': 'Wo Agenten neue Elemente ablegen',
  'settings.agents.place.lead':
    'Wenn ein Agent etwas erstellt, ohne anzugeben wo, landet es hier. Das gilt nur für Sie, in der aktuellen Organisation.',
  'settings.agents.place.label': 'Ort',
  'settings.agents.place.top': 'Oberste Ebene der Organisation (Standard)',
  'settings.agents.place.guests': 'Auch Personen außerhalb der Organisation können es sehen',
  'settings.agents.place.lost':
    'Neue Elemente landen wieder auf der obersten Ebene. Der gewählte Ort kann nicht mehr verwendet werden.',
  'settings.agents.place.paused':
    'Solange das Teilen dieses Projekts angehalten ist, landen neue Elemente auf der obersten Ebene der Organisation.',
  'settings.agents.place.saved': 'Ort gespeichert',

  'settings.org.title': 'Organisation',
  'settings.org.sharing': 'Externes Teilen',
  'settings.org.sharingHelp':
    'Wenn aus, werden öffentliche Links und das Teilen mit Personen außerhalb der Organisation (Gäste) angehalten. Beim Wiedereinschalten werden sie fortgesetzt.',
  'settings.org.sharingOn': 'An',
  'settings.org.sharingOff': 'Aus',
  'settings.org.sharingAdminOnly': 'Nur Administratoren der Organisation können dies ändern.',
  'settings.org.turnedOn': 'Externes Teilen ist ein',
  'settings.org.turnedOff': 'Externes Teilen ist aus',

  'settings.tabs.label': 'Bereiche der Einstellungen',
  'settings.tab.me': 'Sie',
  'settings.tab.agents': 'Agents',
  'settings.tab.rules': 'Regeln der Organisation',
  'settings.tab.members': 'Mitglieder',
  'settings.tab.usage': 'Nutzung',
  'settings.tab.audit': 'Protokoll',
  'settings.tabLead.me': 'Diese gelten nur für Sie.',
  'settings.tabLead.agents': 'So verbinden Sie Ihre eigenen Agents.',
  'settings.tabLead.rules': 'Diese gelten für alle in der Organisation.',
  'settings.rules.group.sharing': 'Teilen',
  'settings.rules.group.agents': 'Agents',
  'settings.rules.group.invite': 'Einladungen und Meldungen',
  'settings.audit.showMore': 'Mehr anzeigen',

  'settings.members.title': 'Mitglieder',
  'settings.members.lead':
    'Personen in der Organisation und ihre Rollen. Gäste sehen nur, was namentlich mit ihnen geteilt wurde.',
  'settings.members.error': 'Die Mitglieder konnten nicht geladen werden',
  'settings.members.truncated': 'Es gibt viele Personen; nur einige werden angezeigt.',
  'settings.members.col.name': 'Name',
  'settings.members.col.role': 'Rolle',
  'settings.members.col.owned': 'Besitzt',
  'settings.members.col.actions': 'Aktionen',
  'settings.members.role.owner': 'Inhaber',
  'settings.members.role.admin': 'Administrator',
  'settings.members.role.member': 'Mitglied',
  'settings.members.role.guest': 'Gast',
  'settings.members.you': 'Sie',
  'settings.members.inactive': 'Deaktiviert',
  'settings.members.owned': '{count, plural, one {# Element} other {# Elemente}}',
  'settings.members.roleLabel': 'Rolle von {name}',
  'settings.members.remove': 'Entfernen',
  'settings.members.removeLabel': '{name} aus der Organisation entfernen',
  'settings.members.changed': '{name} ist jetzt {role}',
  'settings.members.removed': '{name} aus der Organisation entfernt',
  'settings.members.moved':
    '{count, plural, one {# Dokument oder Whiteboard} other {# Dokumente und Whiteboards}} an {name} übertragen',
  'settings.members.dialog.removeTitle': '{name} aus der Organisation entfernen?',
  'settings.members.dialog.guestTitle': '{name} zum Gast machen?',
  'settings.members.dialog.removeBody':
    'Eine entfernte Person kann keine Dokumente oder Whiteboards in dieser Organisation mehr öffnen.',
  'settings.members.dialog.guestBody':
    'Ein Gast kann nur öffnen, was namentlich mit ihm geteilt wurde. Für die ganze Organisation Geteiltes und die Mitgliederliste sind für ihn nicht mehr sichtbar.',
  'settings.members.dialog.owned':
    'Diese Person besitzt {count, plural, one {# Dokument oder Whiteboard} other {# Dokumente und Whiteboards}} (einschließlich Papierkorb). Wählen Sie, wer sie erhält. Die Übertragung wird im Audit-Log festgehalten.',
  'settings.members.dialog.ownedAfter':
    'Nach der Übertragung kann diese Person sie nicht mehr öffnen, es sei denn, jemand teilt sie namentlich mit ihr.',
  'settings.members.dialog.sharesRevoked':
    'Das namentliche Teilen mit dieser Person ({count}) wird ebenfalls widerrufen. Wenn Sie die Person zurückholen, wird dieses Teilen nicht wiederhergestellt.',
  'settings.members.dialog.credentialsRevoked':
    'Ihre API-Schlüssel und verbundenen Agents werden ebenfalls widerrufen. Wenn Sie die Person zurückholen, funktionieren diese nicht wieder.',
  'settings.members.dialog.recipient': 'Übertragen an',
  'settings.members.dialog.noRecipient': 'Kein Mitglied kann sie erhalten. Fügen Sie zuerst ein Mitglied hinzu.',
  'settings.members.dialog.confirmRemove': 'Entfernen',
  'settings.members.dialog.confirmGuest': 'Zum Gast machen',
  'settings.members.error.last_owner':
    'Diese Person ist der einzige Inhaber. Machen Sie zuerst jemand anderen zum Inhaber.',
  'settings.members.error.transfer_required': 'Diese Person besitzt Dokumente. Wählen Sie, wer sie erhält.',
  'settings.members.error.recipient':
    'Diese Person kann die Dokumente nicht erhalten. Wählen Sie ein Mitglied, das kein Gast ist.',
  'settings.members.error.conflict':
    'Inzwischen hat sich etwas geändert. Laden Sie neu und versuchen Sie es dann erneut.',
  'settings.members.error.owner_required':
    'Nur ein Inhaber kann jemanden zum Inhaber machen oder einen Inhaber ändern oder entfernen.',
  'settings.members.removedTitle': 'Entfernte Personen',
  'settings.members.removedLead':
    'Wenn Sie jemanden zurückholen, kann die Person wieder in die Organisation. Dokumente und Whiteboards, die beim Entfernen übertragen wurden, bleiben beim neuen Inhaber.',
  'settings.members.removedShares': 'Was früher mit der Person geteilt war, wird nicht wiederhergestellt.',
  'settings.members.removedCredentialsBack': 'Ihre API-Schlüssel und verbundenen Agents funktionieren hier wieder.',
  'settings.members.removedCredentialsGone': 'Ihre API-Schlüssel und verbundenen Agents bleiben widerrufen.',
  'settings.members.removedEmpty': 'Niemand wurde entfernt.',
  'settings.members.removedOn': 'Entfernt am {date}',
  'settings.members.restoreMember': 'Als Mitglied zurückholen',
  'settings.members.restoreGuest': 'Als Gast zurückholen',
  'settings.members.restoreMemberLabel': '{name} als Mitglied zurückholen',
  'settings.members.restoreGuestLabel': '{name} als Gast zurückholen',
  'settings.members.restored': '{name} ist wieder dabei als {role}',

  'settings.reason.maintenance': 'Änderungen sind wegen Wartung pausiert. Versuchen Sie es in ein paar Minuten erneut.',
  'settings.reason.rate_limited': 'Zu viele Änderungen in kurzer Zeit. Warten Sie eine Minute.',
  'settings.reason.forbidden': 'Sie können dies nicht tun.',
  'settings.reason.not_found': 'Nicht gefunden. Laden Sie die Seite neu.',
  'settings.reason.unknown': 'Warten Sie einen Moment und versuchen Sie es dann erneut.',
}
