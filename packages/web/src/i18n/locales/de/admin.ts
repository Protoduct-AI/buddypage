import type { adminJa } from '../ja/admin'

export const adminDe: Partial<Record<keyof typeof adminJa, string>> = {
  'admin.title': 'Regeln der Organisation',
  'admin.lead':
    'Administratoren legen Regeln fest, die für alle in der Organisation gelten. Änderungen wirken sofort und werden im Audit-Protokoll festgehalten.',
  'admin.readOnly': 'Nur Administratoren der Organisation können diese Regeln ändern.',
  'admin.on': 'An',
  'admin.off': 'Aus',
  'admin.saved': 'Gespeichert',
  'admin.save': 'Speichern',
  'admin.saving': 'Wird gespeichert',
  'admin.externalSharing': 'Externes Teilen',
  'admin.externalSharingHelp':
    'Teilen mit Personen außerhalb der Organisation (Gäste) und öffentliche Links. Wenn aus, können Gäste nichts öffnen und öffentliche Links werden angehalten. Beim erneuten Einschalten funktionieren sie wieder.',
  'admin.publicLinks': 'Öffentliche Links',
  'admin.publicLinksHelp':
    'Links, die jeder ohne Anmeldung lesen kann. Wenn aus, werden bestehende Links angehalten und neue können nicht erstellt werden. Die Links bleiben erhalten; beim erneuten Einschalten funktionieren dieselben Links wieder.',
  'admin.pages': 'Seiten',
  'admin.pagesHelp':
    'Die Art, die von Personen geschriebenen Code ausführt. Wenn aus, können keine neuen Seiten erstellt werden und öffentliche Links zu Seiten werden angehalten. Bestehende Seiten lassen sich weiterhin öffnen und exportieren.',
  'admin.agents': 'Agenten (API-Schlüssel und MCP)',
  'admin.agentsHelp':
    'Wenn aus, können weder API-Schlüssel noch verbundene Agenten auf etwas in dieser Organisation zugreifen. Die Schlüssel bleiben erhalten und funktionieren wieder, wenn dies eingeschaltet wird.',
  'admin.invitePolicy': 'Wer Personen in die Organisation einladen kann',
  'admin.invitePolicyHelp': 'Wenn auch Mitglieder einladen können, dürfen sie Personen nur als Mitglieder einladen.',
  'admin.invitePolicy.admins': 'Nur Administratoren',
  'admin.invitePolicy.members': 'Auch Mitglieder',
  'admin.domains': 'E-Mail-Domains, aus denen Personen eingeladen werden können',
  'admin.domainsHelp':
    'E-Mail-Einladungen und neues Teilen mit Personen außerhalb der Organisation sind auf diese Domains beschränkt. Leer bedeutet keine Beschränkung. Eine pro Zeile (zum Beispiel example.com). Subdomains sind nicht eingeschlossen.',
  'admin.domainsLabel': 'Domains (eine pro Zeile)',
  'admin.domainsNone': 'Keine Beschränkung',
  'admin.domainsBroken':
    'Die gespeicherte Domain-Liste kann nicht gelesen werden, daher kann gerade niemand eingeladen werden. Speichern Sie sie erneut.',
  'admin.report': 'Meldeadresse',
  'admin.reportHelp':
    'Zeigt „Melden“ auf Seiten mit öffentlichem Link an. Eine Adresse, die mit https beginnt, oder eine E-Mail-Adresse. Leer blendet es aus.',
  'admin.reportLabel': 'Meldeadresse (URL oder E-Mail)',
  'admin.reportNone': 'Nicht angezeigt',
  'admin.reportLink': 'Melden',
  'admin.error.invalid_setting': 'Der Wert hat nicht das richtige Format.',
  'admin.error.conflict':
    'Ein anderer Administrator hat dies gleichzeitig geändert. Laden Sie neu und versuchen Sie es dann erneut.',
  'audit.title': 'Audit-Protokoll',
  'audit.lead':
    'Wer wann was getan hat: Teilen, Einladungen, Mitglieder und Einstellungen. Titel und Inhalte von Dokumenten sind nicht enthalten.',
  'audit.csv': 'CSV exportieren',
  'audit.csvNote': 'Die CSV-Datei enthält bis zu 10.000 der neuesten Einträge.',
  'audit.more': 'Mehr laden',
  'audit.empty': 'Bisher wurde nichts aufgezeichnet',
  'audit.error': 'Das Audit-Protokoll konnte nicht geladen werden',
  'audit.col.time': 'Zeit',
  'audit.col.who': 'Wer',
  'audit.col.action': 'Was',
  'audit.col.target': 'Ziel',
  'audit.col.detail': 'Vorher und nachher',
  'audit.who.system': 'Server',
  'audit.who.agent': 'Agent von {name}',
  'audit.tableLabel': 'Tabelle des Audit-Protokolls',
}
