import type { noticesJa } from '../ja/notifications'

export const notificationsDe: Partial<Record<keyof typeof noticesJa, string>> = {
  'notices.title': 'Benachrichtigungen',
  'notices.open': 'Benachrichtigungen',
  'notices.openUnread': 'Benachrichtigungen ({count} ungelesen)',
  'notices.readAll': 'Alle als gelesen markieren',
  'notices.readAllDone': 'Alle als gelesen markiert',
  'notices.empty': 'Keine Benachrichtigungen',
  'notices.loading': 'Wird geladen',
  'notices.failed': 'Benachrichtigungen konnten nicht geladen werden.',
  'notices.retry': 'Erneut versuchen',
  'notices.type.approval': 'Genehmigung angefordert',
  'notices.type.question': 'Ein Agent stellt eine Frage',
  'notices.type.reply': 'Ein Agent hat geantwortet',
  'notices.type.mentionBody': 'Sie wurden in einem Dokument erwähnt',
  'notices.type.mentionComment': 'Sie wurden in einem Kommentar erwähnt',
  'notices.type.commentThread': 'Neuer Kommentar',
  'notices.type.commentReply': 'Neue Antwort auf einen Kommentar',
  'notices.unread': 'Ungelesen',
  'notices.done': 'Erledigt',
  'notices.hint': 'Öffnen Sie eine Benachrichtigung, um die Details zu sehen.',
  'notices.mail.title': 'E-Mail-Benachrichtigungen',
  'notices.mail.lead':
    'Erhalten Sie Ihre Benachrichtigungen auch per E-Mail. Benachrichtigungen aus demselben Thread werden alle 10 Minuten zu einer E-Mail zusammengefasst.',
  'notices.mail.error': 'Ihre E-Mail-Einstellungen konnten nicht geladen werden',
  'notices.mail.none': 'Diese Installation versendet keine E-Mails. Benachrichtigungen erscheinen nur in der App.',
  'notices.mail.unavailable':
    'Der E-Mail-Versand ist falsch konfiguriert und kann derzeit nicht senden. Bitte informieren Sie Ihren Administrator.',
  'notices.mail.noEmail':
    'Ihre Anmeldung hat keine E-Mail-Adresse, daher können keine E-Mails gesendet werden. Benachrichtigungen erscheinen weiterhin in der App.',
  'notices.mail.undeliverable':
    'E-Mails an diese Adresse konnten nicht zugestellt werden. Wir senden eine Zeit lang keine mehr.',
  'notices.mail.all': 'E-Mails erhalten',
  'notices.mail.allHelp':
    'Wenn ausgeschaltet, wird keine Benachrichtigungs-E-Mail gesendet, unabhängig von den Arten unten.',
  'notices.mail.allOn': 'E-Mail-Benachrichtigungen eingeschaltet',
  'notices.mail.allOff': 'E-Mail-Benachrichtigungen ausgeschaltet',
  'notices.mail.catOn': 'E-Mails für diese Art eingeschaltet',
  'notices.mail.catOff': 'E-Mails für diese Art ausgeschaltet',
  'notices.mail.cat.mention': 'Sie werden erwähnt',
  'notices.mail.cat.mentionHelp': 'Wenn jemand Sie in einem Dokument oder Kommentar erwähnt.',
  'notices.mail.cat.reply': 'Antworten auf Ihre Kommentare',
  'notices.mail.cat.replyHelp':
    'Wenn eine Person oder ein Agent in einem Thread antwortet, in dem Sie geschrieben haben.',
  'notices.mail.cat.comment': 'Neue Kommentare zu Ihren Dokumenten',
  'notices.mail.cat.commentHelp':
    'Wenn ein neuer Thread in einem Dokument oder Whiteboard beginnt, dessen Inhaber Sie sind.',
  'notices.mail.cat.approval': 'Genehmigungsanfragen',
  'notices.mail.cat.approvalHelp': 'Wenn ein Agent Sie bittet, eine Änderung an Ihrem Dokument zu genehmigen.',
  'notices.mail.cat.question': 'Fragekarten',
  'notices.mail.cat.questionHelp': 'Wenn ein Agent eine Frage zu einem Dokument stellt, das Sie bearbeiten können.',
  'notices.mail.privacy':
    'E-Mails enthalten nie Dokument- oder Kommentartext – nur wer was getan hat und einen Link zum Öffnen. E-Mails verwenden die Sprache dieses Bildschirms.',
}
