import type { accountJa } from '../ja/account'

export const accountPtBr: Partial<Record<keyof typeof accountJa, string>> = {
  'account.title': 'Conta',
  'account.lead':
    'Se você excluir sua conta, sua sessão será encerrada na hora e, depois de {days} dias, tudo o que é seu será apagado para sempre.',
  'account.delete': 'Excluir a conta',
  'account.deleteTitle': 'Excluir sua conta?',
  'account.deleteLead':
    'Depois de pedir, você não poderá mais entrar para usar o app. Durante {days} dias, você pode entrar e cancelar. Depois disso, não é possível desfazer.',
  'account.goes': 'O que é apagado',
  'account.goes.personal':
    '{count, plural, one {# documento ou outro item} other {# documentos e outros itens}} do seu espaço pessoal (com versões, imagens e a lixeira)',
  'account.goes.keys':
    '{keys, plural, one {# chave de API} other {# chaves de API}} e {agents, plural, one {# agente conectado} other {# agentes conectados}}',
  'account.goes.profile': 'Seu nome, endereço de e-mail, foto e conta de login',
  'account.goes.mail': 'Registros de e-mail, convites e notificações no app',
  'account.goes.links':
    'Links públicos (continuam abertos durante o período de carência e param de funcionar quando apagados)',
  'account.moves':
    '{count, plural, one {# item seu em organizações de equipe de outras pessoas passa} other {# itens seus em organizações de equipe de outras pessoas passam}} para o proprietário dessa organização (ou para um administrador ou membro, se não houver um).',
  'account.stays': 'O que fica',
  'account.stays.comments':
    'Os comentários que você escreveu em organizações de outras pessoas ficam, mostrados como de uma conta excluída.',
  'account.stays.audit': 'O registro de auditoria guarda só o seu ID (sem nome nem endereço de e-mail).',
  'account.stays.billing': 'Os registros de cobrança ficam com a empresa de pagamentos, como exigem as regras fiscais.',
  'account.stays.consent':
    'Os registros do seu consentimento aos termos (qual texto, a versão, a hora e o seu ID) ficam.',
  'account.orgs': 'Organizações de equipe das quais só você é proprietário',
  'account.orgs.lead': 'Primeiro transfira cada uma nas configurações da organização, ou escolha excluí-la aqui.',
  'account.orgs.deleteWith': 'Excluir “{name}” com a minha conta ({others} outros membros, {items} itens)',
  'account.blocked.subscription':
    'Uma organização da qual você é proprietário ainda tem um plano pago. Cancele o plano primeiro e depois exclua sua conta.',
  'account.blocked.other': 'Não é possível excluir a conta agora. Aguarde um pouco e tente novamente.',
  'account.confirm': 'Entendo que, depois de {days} dias, isto será apagado para sempre',
  'account.deleteConfirm': 'Excluir minha conta',
  'account.failed': 'Não foi possível excluir a conta. {reason}',
  'account.error.orgs': 'Há outra organização de equipe da qual só você é proprietário. Abra esta janela de novo.',
  'account.error.notActive': 'Esta conta já está programada para exclusão. Recarregue a página.',
  'account.loading': 'Carregando…',
  'account.loadFailed': 'Não foi possível carregar. Tente novamente.',
  'app.deletionPending.title': 'Esta conta está programada para exclusão',
  'app.deletionPending.body': 'Em {date}, tudo nesta conta será apagado. Cancele para continuar usando-a como antes.',
  'app.deletionPending.cancel': 'Cancelar a exclusão',
  'app.deletionPending.signOut': 'Sair da conta',
  'app.deletionPending.failed': 'Não foi possível cancelar a exclusão. Tente novamente.',
}
