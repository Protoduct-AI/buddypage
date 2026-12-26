import type { projectShareJa } from '../ja/project-share'

export const projectShareDe: Partial<Record<keyof typeof projectShareJa, string>> = {
  'projectShare.state.onlyMe': 'Zum Teilen mit Mitgliedern eingestellt. Derzeit sind nur Sie darin',
  'projectShare.state.needsManager': 'Dieses Projekt hat keinen Verwalter',
  'projectShare.action.share': 'Mit Mitgliedern teilen',
  'projectShare.action.settings': 'Einstellungen und Mitglieder',
  'projectShare.action.addMembers': 'Mitglieder hinzufügen',
  'projectShare.action.appoint': 'Verwalter auswählen',

  'projectShare.share.title': '„{name}“ mit Mitgliedern teilen?',
  'projectShare.share.items':
    'Mitglieder, die Sie ab jetzt hinzufügen, können {count, plural, one {das # Element} other {die # Elemente}} in diesem Projekt öffnen.',
  'projectShare.share.itemsMore':
    'Mitglieder, die Sie ab jetzt hinzufügen, können die {count} oder mehr Elemente in diesem Projekt öffnen.',
  'projectShare.share.itemsUnknown':
    'Mitglieder, die Sie ab jetzt hinzufügen, können die Elemente in diesem Projekt öffnen.',
  'projectShare.share.name': 'Nur Mitglieder sehen den Projektnamen.',
  'projectShare.share.undo': 'Sie können das jederzeit mit „Teilen beenden“ rückgängig machen.',
  'projectShare.share.details': 'Mehr dazu, wie es funktioniert',
  'projectShare.share.detailRoles':
    'Jedes Mitglied hat eine Rolle, die festlegt, was es tun kann. Rollen ändern Sie unter „Einstellungen und Mitglieder“.',
  'projectShare.share.detailAdmins':
    'Administratoren der Organisation können die Elemente darin nur öffnen, wenn sie Mitglieder sind.',
  'projectShare.share.detailNamed':
    'Personen, mit denen Sie einzelne Elemente geteilt haben, können sie weiterhin öffnen.',
  'projectShare.share.others':
    'Elemente anderer Personen ({count, plural, one {# Element} other {# Elemente}}) kehren auf die oberste Ebene der Organisation zurück (wir benachrichtigen die Inhaber).',
  'projectShare.share.othersAgree':
    'Ich bin einverstanden, dass Elemente anderer Personen auf die oberste Ebene der Organisation zurückkehren',
  'projectShare.share.othersChanged':
    'Die Anzahl der Elemente anderer Personen hat sich geändert. Prüfen Sie die Anzahl und stimmen Sie erneut zu.',
  'projectShare.share.submit': 'Mit Mitgliedern teilen',
  'projectShare.share.done': '„{name}“ kann jetzt mit Mitgliedern geteilt werden',
  'projectShare.share.returned':
    '{count, plural, one {# Element} other {# Elemente}} anderer Personen auf die oberste Ebene der Organisation zurückverschoben',
  'projectShare.share.failed': 'Teilen mit Mitgliedern nicht möglich. {reason}',

  'projectShare.stop.action': 'Teilen beenden',
  'projectShare.stop.lead':
    'Mitglieder können die Elemente darin nicht mehr öffnen. Es wird ein Projekt nur zum Ordnen.',
  'projectShare.stop.title': 'Teilen von „{name}“ beenden?',
  'projectShare.stop.body':
    '{count, plural, one {# Mitglied kann} other {# Mitglieder können}} die Elemente darin nicht mehr öffnen (Personen, mit denen Sie einzelne Elemente geteilt haben, behalten sie). Anheftungen werden entfernt. Alle in der Organisation sehen den Projektnamen.',
  'projectShare.stop.submit': 'Teilen beenden',
  'projectShare.stop.done': 'Teilen von „{name}“ beendet',
  'projectShare.stop.failed': 'Teilen konnte nicht beendet werden. {reason}',

  'projectShare.settings.title': 'Einstellungen und Mitglieder',
  'projectShare.settings.back': 'Zurück zu „{name}“',
  'projectShare.settings.loading': 'Einstellungen werden geladen',
  'projectShare.settings.loadFailed': 'Die Einstellungen konnten nicht geladen werden',
  'projectShare.settings.readOnly': 'Nur Verwalter können das ändern.',
  'projectShare.settings.notShared': 'Dieses Projekt wird noch nicht mit Mitgliedern geteilt.',
  'projectShare.about.title': 'Name und Beschreibung',
  'projectShare.about.name': 'Projektname',
  'projectShare.about.description': 'Beschreibung',
  'projectShare.about.descriptionHint': 'Sagen Sie den Mitgliedern, wofür dieses Projekt da ist.',
  'projectShare.about.noDescription': 'Noch keine Beschreibung.',
  'projectShare.about.save': 'Speichern',
  'projectShare.about.saved': 'Gespeichert',
  'projectShare.about.failed': 'Speichern nicht möglich. {reason}',
  'projectShare.about.nameFailed':
    'Die Beschreibung wurde gespeichert, aber der Name konnte nicht geändert werden. {reason}',
  'projectShare.about.descriptionFailed':
    'Der Name wurde geändert, aber die Beschreibung konnte nicht gespeichert werden. {reason}',
  'projectShare.visibility.title': 'Wer es sehen kann',
  'projectShare.visibility.lead': 'Wählen Sie, ob neben den Mitgliedern auch alle in der Organisation es sehen können.',
  'projectShare.visibility.label': 'Wer es sehen kann',
  'projectShare.visibility.members': 'Nur Mitglieder',
  'projectShare.visibility.org.viewer': 'Alle in der Organisation (lesen)',
  'projectShare.visibility.org.commenter': 'Alle in der Organisation (kommentieren)',
  'projectShare.visibility.org.editor': 'Alle in der Organisation (bearbeiten)',
  'projectShare.visibility.saved': 'Geändert, wer es sehen kann',
  'projectShare.members.title': 'Mitglieder',
  'projectShare.members.lead': 'Die Rolle legt fest, was eine Person tun kann.',
  'projectShare.members.label': 'Mitgliederliste',
  'projectShare.members.name': 'Name',
  'projectShare.members.role': 'Rolle',
  'projectShare.members.you': 'Sie',
  'projectShare.members.guest': 'Gast',
  'projectShare.members.roleLabel': 'Rolle von {name}',
  'projectShare.members.remove': 'Entfernen',
  'projectShare.members.removeLabel': '{name} entfernen',
  'projectShare.members.removeTitle': '{name} entfernen?',
  'projectShare.members.removeBody':
    '{name} kann die Elemente in diesem Projekt nicht mehr öffnen (einzeln geteilte Elemente bleiben).',
  'projectShare.members.removed': '{name} entfernt',
  'projectShare.members.changed': 'Rolle von {name} zu „{role}“ geändert',
  'projectShare.members.failed': 'Das hat nicht funktioniert. {reason}',
  'projectShare.members.loadFailed': 'Die Mitglieder konnten nicht geladen werden',
  'projectShare.members.guestHidden': 'Gäste sehen die Mitgliederliste nicht.',
  'projectShare.members.onlyYou': 'Bisher nur Sie. Fügen Sie Mitglieder hinzu, um es gemeinsam zu nutzen.',
  'projectShare.members.unnamed': 'Jemand ohne Namen',
  'projectShare.add.title': 'Mitglieder hinzufügen',
  'projectShare.add.lead':
    'Wählen Sie Personen aus der Organisation. Personen außerhalb der Organisation laden Sie per E-Mail ein.',
  'projectShare.add.person': 'Person in der Organisation',
  'projectShare.add.choose': 'Auswählen',
  'projectShare.add.none': 'In der Organisation gibt es niemanden mehr, den Sie hinzufügen können.',
  'projectShare.add.role': 'Rolle',
  'projectShare.add.submit': 'Hinzufügen',
  'projectShare.add.done': '{name} hinzugefügt',
  'projectShare.add.byEmail': 'Jemanden außerhalb der Organisation per E-Mail einladen',
  'projectShare.add.email': 'E-Mail-Adresse',
  'projectShare.add.invite': 'Einladung senden',
  'projectShare.danger.title': 'Schwer rückgängig zu machen',
  'projectShare.danger.lead': 'Diese Aktionen betreffen alle Mitglieder.',
  'projectShare.leave.title': 'Dieses Projekt verlassen',
  'projectShare.leave.lead':
    'Nach dem Verlassen können Sie die Elemente darin nicht mehr über Ihre Projektrolle öffnen.',
  'projectShare.leave.action': 'Verlassen',
  'projectShare.leave.confirmTitle': '„{name}“ verlassen?',
  'projectShare.leave.body1':
    'Nach dem Verlassen können Sie die Elemente darin nicht mehr über Ihre Projektrolle öffnen (Ihre eigenen Elemente und einzeln mit Ihnen geteilte Elemente bleiben offen).',
  'projectShare.leave.bodyOrgWide':
    'Nach dem Verlassen können Sie die Elemente weiterhin über die Rolle „Alle in der Organisation“ öffnen.',
  'projectShare.leave.body2': 'Ihre eigenen Elemente bleiben im Projekt. Mitglieder können sie wie bisher öffnen.',
  'projectShare.leave.body3': 'Um zurückzukehren, bitten Sie eine verwaltende Person, Sie hinzuzufügen.',
  'projectShare.leave.done': '„{name}“ verlassen',
  'projectShare.leave.gone': 'Sie sind kein Mitglied mehr',
  'projectShare.leave.lastManager':
    'Sie sind die einzige verwaltende Person und können das Projekt nicht verlassen. Machen Sie ein anderes Mitglied zur verwaltenden Person oder verwenden Sie „Teilen beenden“.',
  'projectShare.leave.conflict': 'Jemand anderes hat dies zuerst geändert.',
  'projectShare.leave.failed': 'Verlassen nicht möglich. Bitte versuchen Sie es erneut.',
  'projectShare.delete.lead':
    'Die Elemente darin werden nicht gelöscht. Sie kehren auf die oberste Ebene der Organisation zurück, und Mitglieder können sie nicht mehr öffnen.',

  'projectShare.role.manager': 'Verwalten',
  'projectShare.role.editor': 'Bearbeiten',
  'projectShare.role.commenter': 'Kommentieren',
  'projectShare.role.viewer': 'Lesen',
  'projectShare.roleDesc.manager':
    'Legt Name, Beschreibung, Sichtbarkeit und Mitglieder fest. Kann das Teilen auch beenden oder das Projekt löschen.',
  'projectShare.roleDesc.editor': 'Kann darin Neues erstellen, Elemente hinzufügen, bearbeiten und anheften.',
  'projectShare.roleDesc.commenter': 'Kann die Elemente darin lesen und kommentieren.',
  'projectShare.roleDesc.viewer': 'Kann die Elemente darin lesen.',

  'projectShare.appoint.title': 'Verwalter für „{name}“ auswählen',
  'projectShare.appoint.lead':
    'Wählen Sie aus den Mitgliedern dieses Projekts. Ein Verwalter legt Mitglieder und Einstellungen fest.',
  'projectShare.appoint.person': 'Neuer Verwalter',
  'projectShare.appoint.none':
    'Es gibt niemanden zur Auswahl. Keines der Mitglieder dieses Projekts ist Mitglied der Organisation.',
  'projectShare.appoint.submit': 'Zum Verwalter machen',
  'projectShare.appoint.done': '{name} zum Verwalter gemacht',
  'projectShare.appoint.loadFailed': 'Die auswählbaren Personen konnten nicht geladen werden',

  'projectShare.nav.shared': 'Geteilt',
  'projectShare.nav.guestProjects': 'Andere Organisationen',
  'projectShare.nav.needsManager': 'Kein Verwalter',

  'projectShare.move.into':
    '{count, plural, one {# Person in diesem Projekt kann} other {# Personen in diesem Projekt können}} es dann öffnen.',
  'projectShare.move.intoGuests':
    '{count, plural, one {# Person in diesem Projekt kann} other {# Personen in diesem Projekt können}} es dann öffnen (einschließlich Personen außerhalb der Organisation).',
  'projectShare.move.out':
    'Mitglieder des aktuellen Projekts können es nicht mehr öffnen. Personen, mit denen Sie es einzeln geteilt haben, behalten es.',

  'projectShare.limit.members':
    'Dieses Projekt hat die maximale Anzahl an Personen erreicht. Entfernen Sie Personen, die es nicht mehr nutzen.',
  'projectShare.limit.shared':
    'Diese Organisation hat die maximale Anzahl an mit Mitgliedern geteilten Projekten erreicht. Beenden Sie das Teilen eines Projekts, das Sie nicht mehr nutzen.',

  'projectShare.error.project_conflict':
    'Jemand hat das zuvor geändert. Laden Sie neu und versuchen Sie es dann erneut.',
  'projectShare.error.project_not_shared': 'Dieses Projekt ist nicht zum Teilen mit Mitgliedern eingestellt.',
  'projectShare.error.last_manager':
    'Ein Projekt braucht mindestens einen Verwalter. Machen Sie zuerst jemand anderen zum Verwalter.',
  'projectShare.error.member_not_eligible':
    'Diese Person gehört nicht zu dieser Organisation. Laden Sie sie per E-Mail ein.',
  'projectShare.error.manager_not_eligible':
    'Wählen Sie als Verwalter jemanden, der Mitglied dieses Projekts und der Organisation ist.',
  'projectShare.error.guest_cannot_manage': 'Gäste können keine Verwalter sein.',
  'projectShare.error.role_insufficient': 'Das können nur Verwalter tun.',
  'projectShare.error.project_paused': 'Das ist nicht möglich, solange das Teilen pausiert ist.',
  'projectShare.error.manager_needed': 'Wählen Sie zuerst einen Verwalter.',
  'projectShare.paused.manager':
    'Das Teilen dieses Projekts ist pausiert. {count, plural, one {# Mitglied kann} other {# Mitglieder können}} die Elemente darin nicht öffnen. Es wurde nichts gelöscht. Mit einem höheren Tarif der Organisation geht es weiter.',
  'projectShare.paused.member':
    'Das Teilen dieses Projekts ist pausiert. Wenden Sie sich an einen Administrator der Organisation.',
  'projectShare.paused.recheck': 'Erneut prüfen',
  'projectShare.paused.resumed': '„{name}“ wird wieder geteilt',
  'projectShare.paused.still':
    'Das Teilen ist weiterhin pausiert. Wechseln Sie zu einem höheren Tarif und versuchen Sie es erneut.',
  'projectShare.paused.noCreate': 'Solange das Teilen pausiert ist, können Sie in diesem Projekt nichts erstellen.',
  'projectShare.paused.noWiden':
    'Solange das Teilen pausiert ist, können Sie das Projekt nicht für mehr Personen sichtbar machen. Einschränken geht weiterhin.',
  'projectShare.paused.noRaise':
    'Solange das Teilen pausiert ist, können Sie keine Rolle erhöhen. Rollen senken und Mitglieder entfernen geht weiterhin.',
  'projectShare.paused.noAdd': 'Solange das Teilen pausiert ist, können Sie keine Mitglieder hinzufügen.',
  'projectShare.paused.noInvite':
    'Solange das Teilen pausiert ist, können Sie niemanden einladen. Einladungen zurückziehen geht weiterhin.',
  'projectShare.stop.paused': 'Auch ein höherer Tarif bringt die Mitglieder und Anheftungen später nicht zurück.',
  'projectShare.nav.paused': 'Pausiert',
  'projectShare.error.recheck_limited':
    'Das wurde gerade erst geprüft. Warten Sie etwa eine Minute und versuchen Sie es erneut.',
  'projectShare.error.limits_unavailable': 'Die Prüfung ist gerade nicht möglich. Versuchen Sie es gleich noch einmal.',
}
