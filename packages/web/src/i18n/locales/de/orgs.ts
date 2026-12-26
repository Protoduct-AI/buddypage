import type { orgsJa } from '../ja/orgs'

export const orgsDe: Partial<Record<keyof typeof orgsJa, string>> = {
  'org.switcher': 'Organisation wechseln (aktuell {name})',
  'org.menuTitle': 'Organisationen',
  'org.none': 'Keine Organisation',
  'org.personal': 'Persönlich',
  'org.role.owner': 'Inhaber',
  'org.role.admin': 'Administrator',
  'org.role.member': 'Mitglied',
  'org.switched': 'Zu {name} gewechselt',
  'org.switchFailed': 'Die Organisation konnte nicht gewechselt werden. Bitte versuchen Sie es erneut.',
  'org.settings': 'Organisationseinstellungen',
  'org.create': 'Organisation erstellen',
  'org.createTitle': 'Organisation erstellen',
  'org.createLead':
    'Erstellen Sie eine Organisation für Ihr Team. Sie werden Inhaber und können in den Einstellungen Personen einladen.',
  'org.nameLabel': 'Name der Organisation',
  'org.createButton': 'Erstellen',
  'org.created': '{name} erstellt',
  'org.error.notAllowed':
    'Dieses Konto kann noch keine Organisationen erstellen. Bitten Sie den Betreiber dieses Dienstes, es freizuschalten.',
  'org.error.limit':
    'Sie können Inhaber von bis zu 10 Organisationen sein. Löschen Sie eine, die Sie nicht mehr nutzen, und versuchen Sie es dann erneut.',
  'org.error.name': 'Verwenden Sie 1 bis 80 Zeichen in einer Zeile.',
  'org.error.generic': 'Die Organisation konnte nicht erstellt werden. Bitte versuchen Sie es gleich noch einmal.',
  'org.from': 'Aus {name}',
  'org.fromPersonal': 'Aus einem persönlichen Bereich',
  'org.rename': 'Umbenennen',
  'org.renameTitle': 'Organisation umbenennen',
  'org.renamed': 'Umbenannt',
  'org.renameFailed': 'Umbenennen nicht möglich. {reason}',
  'org.delete': 'Organisation löschen',
  'org.deleteTitle': '„{name}“ löschen?',
  'org.deleteLead':
    'Nur eine Organisation ohne Elemente (auch im Papierkorb) und ohne weitere Mitglieder kann gelöscht werden. Dies kann nicht rückgängig gemacht werden. Offene Einladungen werden ebenfalls storniert.',
  'org.deleteConfirm': 'Löschen',
  'org.deleted': 'Organisation gelöscht',
  'org.deleteFailed': 'Die Organisation konnte nicht gelöscht werden. {reason}',
  'org.error.notEmpty': 'Sie enthält noch Elemente (auch im Papierkorb) oder weitere Mitglieder.',
  'org.error.owner': 'Nur ein Inhaber kann die Organisation löschen.',
  'org.error.notTeam': 'Dies funktioniert nur in einer Team-Organisation. Ihr persönlicher Bereich bleibt Ihnen.',
  'org.membership.title': 'Ihre Mitgliedschaft',
  'org.membership.lead': 'Ihre Rolle in dieser Organisation: {role}.',
  'org.handOver': 'Inhaberschaft übertragen',
  'org.handOverTitle': '„{name}“ übertragen',
  'org.handOverLead':
    'Die gewählte Person wird Inhaber, und Sie erhalten die unten gewählte Rolle. Um wieder Inhaber zu werden, müssen Sie den neuen Inhaber darum bitten.',
  'org.handOverTo': 'Neuer Inhaber',
  'org.handOverNone':
    'Es gibt niemanden, an den Sie übertragen können. Laden Sie zuerst ein Mitglied ein (Gäste können keine Inhaber sein).',
  'org.handOverKeep': 'Ihre Rolle danach',
  'org.handOverConfirm': 'Übertragen',
  'org.handedOver': '{name} ist jetzt Inhaber',
  'org.handOverFailed': 'Übertragen nicht möglich. {reason}',
  'org.leave': 'Diese Organisation verlassen',
  'org.leaveTitle': '„{name}“ verlassen?',
  'org.leaveLead':
    'Nachdem Sie die Organisation verlassen haben, können Sie ihre Elemente nicht mehr öffnen. Um zurückzukehren, muss Sie jemand erneut einladen.',
  'org.leaveShares':
    'Elemente dieser Organisation, die namentlich mit Ihnen geteilt wurden ({count}), werden ebenfalls nicht mehr geteilt.',
  'org.leaveKeys':
    'Ihre API-Schlüssel und verbundenen Agenten funktionieren in Ihren anderen Organisationen weiter. Auf diese hier haben sie keinen Zugriff mehr.',
  'org.leaveLastOwner':
    'Sie sind der einzige Inhaber dieser Organisation. Übertragen Sie sie zuerst an jemanden und verlassen Sie sie dann.',
  'org.leaveOwned': 'Sie sind Inhaber von Elementen hier ({count}, auch im Papierkorb). Wählen Sie, wer sie übernimmt.',
  'org.leaveNoRecipient':
    'Es gibt niemanden, der sie übernehmen kann. Laden Sie zuerst ein Mitglied ein oder löschen Sie die Elemente.',
  'org.leaveRecipient': 'Wer sie übernimmt',
  'org.leaveConfirm': 'Organisation verlassen',
  'org.left': 'Sie haben „{name}“ verlassen',
  'org.leaveFailed': 'Verlassen nicht möglich. {reason}',
  'org.loading': 'Wird geladen…',
  'org.loadFailed': 'Dies konnte nicht geladen werden. Schließen Sie es und versuchen Sie es erneut.',
}
