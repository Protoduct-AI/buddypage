import type { orgsJa } from '../ja/orgs'

export const orgsPtBr: Partial<Record<keyof typeof orgsJa, string>> = {
  'org.switcher': 'Trocar de organização (atual: {name})',
  'org.menuTitle': 'Organizações',
  'org.none': 'Nenhuma organização',
  'org.personal': 'Pessoal',
  'org.role.owner': 'Proprietário',
  'org.role.admin': 'Administrador',
  'org.role.member': 'Membro',
  'org.switched': 'Você mudou para {name}',
  'org.switchFailed': 'Não foi possível trocar de organização. Tente novamente.',
  'org.settings': 'Configurações da organização',
  'org.create': 'Criar organização',
  'org.createTitle': 'Criar uma organização',
  'org.createLead':
    'Crie uma organização para a sua equipe. Você se torna o proprietário e pode convidar pessoas em Configurações.',
  'org.nameLabel': 'Nome da organização',
  'org.createButton': 'Criar',
  'org.created': '{name} criada',
  'org.error.notAllowed':
    'Esta conta ainda não pode criar organizações. Peça ao operador deste serviço que permita isso.',
  'org.error.limit':
    'Você pode ser proprietário de até 10 organizações. Exclua alguma que não usa mais e tente novamente.',
  'org.error.name': 'Use de 1 a 80 caracteres em uma única linha.',
  'org.error.generic': 'Não foi possível criar a organização. Tente novamente em instantes.',
  'org.from': 'De {name}',
  'org.fromPersonal': 'De um espaço pessoal',
  'org.rename': 'Renomear',
  'org.renameTitle': 'Renomear a organização',
  'org.renamed': 'Renomeada',
  'org.renameFailed': 'Não foi possível renomear. {reason}',
  'org.delete': 'Excluir organização',
  'org.deleteTitle': 'Excluir “{name}”?',
  'org.deleteLead':
    'Só é possível excluir uma organização sem itens (incluindo a lixeira) e sem outros membros. Isso não pode ser desfeito. Os convites em aberto também são cancelados.',
  'org.deleteConfirm': 'Excluir',
  'org.deleted': 'Organização excluída',
  'org.deleteFailed': 'Não foi possível excluir a organização. {reason}',
  'org.error.notEmpty': 'Ela ainda tem itens (incluindo a lixeira) ou outros membros.',
  'org.error.owner': 'Só um proprietário pode excluir a organização.',
  'org.error.notTeam': 'Isso só funciona em uma organização de equipe. Seu espaço pessoal continua sendo seu.',
  'org.membership.title': 'Sua participação',
  'org.membership.lead': 'Sua função nesta organização: {role}.',
  'org.handOver': 'Transferir a propriedade',
  'org.handOverTitle': 'Transferir “{name}”',
  'org.handOverLead':
    'A pessoa escolhida se torna a proprietária, e você assume a função que escolher abaixo. Para voltar a ser proprietário, você terá que pedir ao novo proprietário.',
  'org.handOverTo': 'Novo proprietário',
  'org.handOverNone':
    'Não há para quem transferir. Convide um membro primeiro (convidados não podem ser proprietários).',
  'org.handOverKeep': 'Sua função depois',
  'org.handOverConfirm': 'Transferir',
  'org.handedOver': '{name} agora é o proprietário',
  'org.handOverFailed': 'Não foi possível transferir. {reason}',
  'org.leave': 'Sair desta organização',
  'org.leaveTitle': 'Sair de “{name}”?',
  'org.leaveLead':
    'Depois de sair da organização, você não poderá mais abrir os itens desta organização. Para voltar, alguém terá que convidar você de novo.',
  'org.leaveShares':
    'Os itens desta organização compartilhados com você pelo nome ({count}) também deixarão de ser compartilhados.',
  'org.leaveKeys':
    'Suas chaves de API e seus agentes conectados continuam funcionando nas suas outras organizações. Eles deixam de acessar esta.',
  'org.leaveLastOwner':
    'Você é o único proprietário desta organização. Transfira-a para alguém primeiro e depois saia da organização.',
  'org.leaveOwned': 'Você é proprietário de itens aqui ({count}, incluindo a lixeira). Escolha quem vai assumi-los.',
  'org.leaveNoRecipient': 'Não há ninguém para assumi-los. Convide um membro primeiro ou exclua os itens.',
  'org.leaveRecipient': 'Quem vai assumi-los',
  'org.leaveConfirm': 'Sair da organização',
  'org.left': 'Você saiu de “{name}”',
  'org.leaveFailed': 'Não foi possível sair da organização. {reason}',
  'org.loading': 'Carregando…',
  'org.loadFailed': 'Não foi possível carregar. Feche e tente novamente.',
}
