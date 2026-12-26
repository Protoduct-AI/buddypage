import type { projectShareJa } from '../ja/project-share'

export const projectSharePtBr: Partial<Record<keyof typeof projectShareJa, string>> = {
  'projectShare.state.onlyMe': 'Configurado para compartilhar com membros. Por enquanto só você está nele',
  'projectShare.state.needsManager': 'Este projeto não tem gestor',
  'projectShare.action.share': 'Compartilhar com membros',
  'projectShare.action.settings': 'Configurações e membros',
  'projectShare.action.addMembers': 'Adicionar membros',
  'projectShare.action.appoint': 'Escolher um gestor',

  'projectShare.share.title': 'Compartilhar “{name}” com membros?',
  'projectShare.share.items':
    'Os membros que você adicionar a partir de agora poderão abrir {count, plural, one {o # item} other {os # itens}} deste projeto.',
  'projectShare.share.itemsMore':
    'Os membros que você adicionar a partir de agora poderão abrir os {count} itens ou mais deste projeto.',
  'projectShare.share.itemsUnknown':
    'Os membros que você adicionar a partir de agora poderão abrir os itens deste projeto.',
  'projectShare.share.name': 'Só os membros verão o nome do projeto.',
  'projectShare.share.undo': 'Você pode desfazer isso a qualquer momento com “Parar de compartilhar”.',
  'projectShare.share.details': 'Mais sobre como funciona',
  'projectShare.share.detailRoles':
    'Cada membro tem uma função, e a função decide o que ele pode fazer. Mude as funções em “Configurações e membros”.',
  'projectShare.share.detailAdmins':
    'Os administradores da organização não podem abrir os itens dentro dele se não forem membros.',
  'projectShare.share.detailNamed': 'As pessoas com quem você compartilhou itens avulsos continuam podendo abri-los.',
  'projectShare.share.others':
    '{count, plural, one {# item de outra pessoa voltará} other {# itens de outras pessoas voltarão}} para o nível superior da organização (vamos avisar os proprietários).',
  'projectShare.share.othersAgree': 'Concordo em devolver os itens de outras pessoas ao nível superior da organização',
  'projectShare.share.othersChanged':
    'A quantidade de itens de outras pessoas mudou. Confira a quantidade e concorde de novo.',
  'projectShare.share.submit': 'Compartilhar com membros',
  'projectShare.share.done': 'Agora você pode compartilhar “{name}” com membros',
  'projectShare.share.returned':
    '{count, plural, one {# item de outra pessoa voltou} other {# itens de outras pessoas voltaram}} para o nível superior da organização',
  'projectShare.share.failed': 'Não foi possível compartilhar com membros. {reason}',

  'projectShare.stop.action': 'Parar de compartilhar',
  'projectShare.stop.lead':
    'Os membros não poderão mais abrir os itens dentro dele, e ele passa a ser um projeto só para organizar.',
  'projectShare.stop.title': 'Parar de compartilhar “{name}”?',
  'projectShare.stop.body':
    '{count, plural, one {# membro não poderá} other {# membros não poderão}} mais abrir os itens dentro dele (as pessoas com quem você compartilhou itens avulsos continuam com eles). Os itens fixados são removidos. Todos na organização verão o nome do projeto.',
  'projectShare.stop.submit': 'Parar de compartilhar',
  'projectShare.stop.done': 'Você parou de compartilhar “{name}”',
  'projectShare.stop.failed': 'Não foi possível parar de compartilhar. {reason}',

  'projectShare.settings.title': 'Configurações e membros',
  'projectShare.settings.back': 'Voltar para “{name}”',
  'projectShare.settings.loading': 'Carregando as configurações',
  'projectShare.settings.loadFailed': 'Não foi possível carregar as configurações',
  'projectShare.settings.readOnly': 'Só os gestores podem mudar isto.',
  'projectShare.settings.notShared': 'Este projeto ainda não é compartilhado com membros.',
  'projectShare.about.title': 'Nome e descrição',
  'projectShare.about.name': 'Nome do projeto',
  'projectShare.about.description': 'Descrição',
  'projectShare.about.descriptionHint': 'Conte aos membros para que serve este projeto.',
  'projectShare.about.noDescription': 'Ainda não há descrição.',
  'projectShare.about.save': 'Salvar',
  'projectShare.about.saved': 'Salvo',
  'projectShare.about.failed': 'Não foi possível salvar. {reason}',
  'projectShare.about.nameFailed': 'A descrição foi salva, mas não foi possível alterar o nome. {reason}',
  'projectShare.about.descriptionFailed': 'O nome foi alterado, mas não foi possível salvar a descrição. {reason}',
  'projectShare.visibility.title': 'Quem pode ver',
  'projectShare.visibility.lead': 'Escolha se, além dos membros, todos na organização também podem ver.',
  'projectShare.visibility.label': 'Quem pode ver',
  'projectShare.visibility.members': 'Só membros',
  'projectShare.visibility.org.viewer': 'Todos na organização (podem ver)',
  'projectShare.visibility.org.commenter': 'Todos na organização (podem comentar)',
  'projectShare.visibility.org.editor': 'Todos na organização (podem editar)',
  'projectShare.visibility.saved': 'Você mudou quem pode ver',
  'projectShare.members.title': 'Membros',
  'projectShare.members.lead': 'A função decide o que cada pessoa pode fazer.',
  'projectShare.members.label': 'Lista de membros',
  'projectShare.members.name': 'Nome',
  'projectShare.members.role': 'Função',
  'projectShare.members.you': 'Você',
  'projectShare.members.guest': 'Convidado',
  'projectShare.members.roleLabel': 'Função de {name}',
  'projectShare.members.remove': 'Remover',
  'projectShare.members.removeLabel': 'Remover {name}',
  'projectShare.members.removeTitle': 'Remover {name}?',
  'projectShare.members.removeBody':
    '{name} não poderá mais abrir os itens deste projeto (os itens compartilhados com essa pessoa um a um continuam).',
  'projectShare.members.removed': '{name} foi removido',
  'projectShare.members.changed': 'A função de {name} mudou para “{role}”',
  'projectShare.members.failed': 'Não foi possível fazer isso. {reason}',
  'projectShare.members.loadFailed': 'Não foi possível carregar os membros',
  'projectShare.members.guestHidden': 'Convidados não veem a lista de membros.',
  'projectShare.members.onlyYou': 'Por enquanto só você. Adicione membros para usar em conjunto.',
  'projectShare.members.unnamed': 'Alguém sem nome',
  'projectShare.add.title': 'Adicionar membros',
  'projectShare.add.lead':
    'Escolha entre as pessoas da organização. Convide por e-mail as pessoas de fora da organização.',
  'projectShare.add.person': 'Pessoa da organização',
  'projectShare.add.choose': 'Escolher',
  'projectShare.add.none': 'Não há mais ninguém na organização para adicionar.',
  'projectShare.add.role': 'Função',
  'projectShare.add.submit': 'Adicionar',
  'projectShare.add.done': '{name} foi adicionado',
  'projectShare.add.byEmail': 'Convidar por e-mail alguém de fora da organização',
  'projectShare.add.email': 'Endereço de e-mail',
  'projectShare.add.invite': 'Enviar convite',
  'projectShare.danger.title': 'Difícil de desfazer',
  'projectShare.danger.lead': 'Estas ações afetam todos os membros.',
  'projectShare.leave.title': 'Sair deste projeto',
  'projectShare.leave.lead': 'Ao sair, sua função no projeto não permite mais abrir os itens dele.',
  'projectShare.leave.action': 'Sair',
  'projectShare.leave.confirmTitle': 'Sair de "{name}"?',
  'projectShare.leave.body1':
    'Ao sair, sua função no projeto não permite mais abrir os itens dele (você ainda pode abrir seus próprios itens e os compartilhados diretamente com você).',
  'projectShare.leave.bodyOrgWide': 'Ao sair, você ainda pode abrir os itens pela função "Todos na organização".',
  'projectShare.leave.body2': 'Seus próprios itens continuam no projeto. Os membros podem abri-los como antes.',
  'projectShare.leave.body3': 'Para voltar, peça a alguém que gerencia o projeto para adicionar você.',
  'projectShare.leave.done': 'Você saiu de "{name}"',
  'projectShare.leave.gone': 'Você não é mais membro',
  'projectShare.leave.lastManager':
    'Você é a única pessoa que gerencia o projeto, então não pode sair. Torne outro membro gerente ou use "Parar de compartilhar".',
  'projectShare.leave.conflict': 'Outra pessoa mudou isto antes.',
  'projectShare.leave.failed': 'Não foi possível sair. Tente novamente.',
  'projectShare.delete.lead':
    'Os itens dentro dele não são excluídos. Eles voltam para o nível superior da organização, e os membros não poderão mais abri-los.',

  'projectShare.role.manager': 'Pode gerenciar',
  'projectShare.role.editor': 'Pode editar',
  'projectShare.role.commenter': 'Pode comentar',
  'projectShare.role.viewer': 'Pode ver',
  'projectShare.roleDesc.manager':
    'Decide o nome e a descrição, quem pode ver e os membros. Também pode parar de compartilhar ou excluir o projeto.',
  'projectShare.roleDesc.editor': 'Pode criar coisas dentro, adicionar itens, editá-los e fixá-los.',
  'projectShare.roleDesc.commenter': 'Pode ler os itens dentro dele e comentar.',
  'projectShare.roleDesc.viewer': 'Pode ler os itens dentro dele.',

  'projectShare.appoint.title': 'Escolher um gestor para “{name}”',
  'projectShare.appoint.lead': 'Escolha entre os membros deste projeto. O gestor decide os membros e as configurações.',
  'projectShare.appoint.person': 'Novo gestor',
  'projectShare.appoint.none': 'Não há ninguém para escolher. Nenhum membro deste projeto é membro da organização.',
  'projectShare.appoint.submit': 'Tornar gestor',
  'projectShare.appoint.done': '{name} agora é gestor',
  'projectShare.appoint.loadFailed': 'Não foi possível carregar as pessoas que você pode escolher',

  'projectShare.nav.shared': 'Compartilhados',
  'projectShare.nav.guestProjects': 'Outras organizações',
  'projectShare.nav.needsManager': 'Sem gestor',

  'projectShare.move.into':
    '{count, plural, one {# pessoa deste projeto poderá} other {# pessoas deste projeto poderão}} abri-lo.',
  'projectShare.move.intoGuests':
    '{count, plural, one {# pessoa deste projeto poderá} other {# pessoas deste projeto poderão}} abri-lo (incluindo pessoas de fora da organização).',
  'projectShare.move.out':
    'Os membros do projeto atual não poderão mais abri-lo. As pessoas com quem você compartilhou um a um continuam com ele.',

  'projectShare.limit.members': 'Este projeto atingiu o máximo de pessoas. Remova as pessoas que não o usam mais.',
  'projectShare.limit.shared':
    'Esta organização atingiu o máximo de projetos compartilhados com membros. Pare de compartilhar um projeto que você não usa mais.',

  'projectShare.error.project_conflict': 'Alguém mudou isto antes. Recarregue e tente de novo.',
  'projectShare.error.project_not_shared': 'Este projeto não está configurado para compartilhar com membros.',
  'projectShare.error.last_manager': 'Um projeto precisa de pelo menos um gestor. Primeiro torne outra pessoa gestora.',
  'projectShare.error.member_not_eligible': 'Esta pessoa não está nesta organização. Convide-a por e-mail.',
  'projectShare.error.manager_not_eligible':
    'Escolha como gestor alguém que seja membro deste projeto e da organização.',
  'projectShare.error.guest_cannot_manage': 'Convidados não podem ser gestores.',
  'projectShare.error.role_insufficient': 'Só os gestores podem fazer isso.',
  'projectShare.error.project_paused': 'Você não pode fazer isso enquanto o compartilhamento está pausado.',
  'projectShare.error.manager_needed': 'Primeiro escolha um gestor.',
  'projectShare.paused.manager':
    'O compartilhamento deste projeto está pausado. {count, plural, one {# membro não pode} other {# membros não podem}} abrir os itens dentro dele. Nada foi excluído. Melhore o plano da organização para retomar.',
  'projectShare.paused.member':
    'O compartilhamento deste projeto está pausado. Fale com um administrador da organização.',
  'projectShare.paused.recheck': 'Verificar de novo',
  'projectShare.paused.resumed': '“{name}” voltou a ser compartilhado',
  'projectShare.paused.still': 'O compartilhamento continua pausado. Melhore o plano da organização e tente de novo.',
  'projectShare.paused.noCreate': 'Você não pode criar nada neste projeto enquanto o compartilhamento está pausado.',
  'projectShare.paused.noWiden':
    'Você não pode deixar mais pessoas verem o projeto enquanto o compartilhamento está pausado. Ainda pode limitar quem vê.',
  'projectShare.paused.noRaise':
    'Você não pode aumentar uma função enquanto o compartilhamento está pausado. Ainda pode diminuir funções e remover membros.',
  'projectShare.paused.noAdd': 'Você não pode adicionar membros enquanto o compartilhamento está pausado.',
  'projectShare.paused.noInvite':
    'Você não pode convidar ninguém enquanto o compartilhamento está pausado. Ainda pode cancelar convites.',
  'projectShare.stop.paused': 'Mesmo que você melhore o plano depois, os membros e os itens fixados não voltam.',
  'projectShare.nav.paused': 'Pausado',
  'projectShare.error.recheck_limited': 'Isso foi verificado há pouco. Espere cerca de um minuto e tente de novo.',
  'projectShare.error.limits_unavailable': 'Não é possível verificar agora. Tente de novo daqui a pouco.',
}
