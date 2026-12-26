import type { noticesJa } from '../ja/notifications'

export const notificationsPtBr: Partial<Record<keyof typeof noticesJa, string>> = {
  'notices.title': 'Notificações',
  'notices.open': 'Notificações',
  'notices.openUnread': 'Notificações ({count} não lidas)',
  'notices.readAll': 'Marcar todas como lidas',
  'notices.readAllDone': 'Todas marcadas como lidas',
  'notices.empty': 'Nenhuma notificação',
  'notices.loading': 'Carregando',
  'notices.failed': 'Não foi possível carregar as notificações.',
  'notices.retry': 'Tentar novamente',
  'notices.type.approval': 'Aprovação solicitada',
  'notices.type.question': 'Um agente está fazendo uma pergunta',
  'notices.type.reply': 'Um agente respondeu',
  'notices.type.mentionBody': 'Você foi mencionado em um documento',
  'notices.type.mentionComment': 'Você foi mencionado em um comentário',
  'notices.type.commentThread': 'Novo comentário',
  'notices.type.commentReply': 'Nova resposta a um comentário',
  'notices.unread': 'Não lida',
  'notices.done': 'Concluída',
  'notices.hint': 'Abra uma para ver os detalhes.',
  'notices.mail.title': 'Notificações por e-mail',
  'notices.mail.lead':
    'Receba suas notificações também por e-mail. As notificações da mesma conversa são agrupadas em um e-mail a cada 10 minutos.',
  'notices.mail.error': 'Não foi possível carregar suas configurações de e-mail',
  'notices.mail.none': 'Esta instalação não envia e-mails. As notificações aparecem só no app.',
  'notices.mail.unavailable':
    'O envio de e-mails está mal configurado e não pode enviar agora. Avise o seu administrador.',
  'notices.mail.noEmail':
    'Seu login não tem endereço de e-mail, por isso nenhum e-mail pode ser enviado. As notificações continuam aparecendo no app.',
  'notices.mail.undeliverable':
    'Não foi possível entregar e-mails a este endereço. Não enviaremos nenhum por um tempo.',
  'notices.mail.all': 'Receber e-mails',
  'notices.mail.allHelp':
    'Quando desativado, nenhum e-mail de notificação é enviado, independentemente dos tipos abaixo.',
  'notices.mail.allOn': 'Notificações por e-mail ativadas',
  'notices.mail.allOff': 'Notificações por e-mail desativadas',
  'notices.mail.catOn': 'E-mail ativado para este tipo',
  'notices.mail.catOff': 'E-mail desativado para este tipo',
  'notices.mail.cat.mention': 'Você é mencionado',
  'notices.mail.cat.mentionHelp': 'Quando alguém menciona você em um documento ou comentário.',
  'notices.mail.cat.reply': 'Respostas aos seus comentários',
  'notices.mail.cat.replyHelp': 'Quando uma pessoa ou um agente responde em uma conversa em que você escreveu.',
  'notices.mail.cat.comment': 'Novos comentários nos seus documentos',
  'notices.mail.cat.commentHelp': 'Quando uma nova conversa começa em um documento ou quadro branco seu.',
  'notices.mail.cat.approval': 'Pedidos de aprovação',
  'notices.mail.cat.approvalHelp': 'Quando um agente pede que você aprove uma alteração no seu documento.',
  'notices.mail.cat.question': 'Cartões de pergunta',
  'notices.mail.cat.questionHelp': 'Quando um agente faz uma pergunta em um documento que você pode editar.',
  'notices.mail.privacy':
    'Os e-mails nunca incluem o texto de documentos ou comentários — só quem fez o quê e um link para abrir. Os e-mails usam o idioma desta tela.',
}
