import type { adminJa } from '../ja/admin'

export const adminPtBr: Partial<Record<keyof typeof adminJa, string>> = {
  'admin.title': 'Regras da organização',
  'admin.lead':
    'Os administradores escolhem regras que valem para todos na organização. As alterações valem na hora e ficam no registro de auditoria.',
  'admin.readOnly': 'Só os administradores da organização podem alterar estas regras.',
  'admin.on': 'Ativado',
  'admin.off': 'Desativado',
  'admin.saved': 'Salvo',
  'admin.save': 'Salvar',
  'admin.saving': 'Salvando',

  'admin.externalSharing': 'Compartilhamento externo',
  'admin.externalSharingHelp':
    'Compartilhamento com pessoas de fora da organização (convidados) e links públicos. Quando desativado, os convidados não podem abrir nada e os links públicos param. Ao reativá-lo, eles voltam a funcionar.',
  'admin.publicLinks': 'Links públicos',
  'admin.publicLinksHelp':
    'Links que qualquer pessoa pode ler sem entrar. Quando desativado, os links existentes param e não é possível criar novos. Os links são mantidos; ao reativar, os mesmos links voltam a funcionar.',
  'admin.pages': 'Páginas',
  'admin.pagesHelp':
    'O tipo que executa código escrito por pessoas. Quando desativado, não é possível criar páginas novas e os links públicos de páginas param. As páginas existentes ainda podem ser abertas e exportadas.',
  'admin.agents': 'Agentes (chaves de API e MCP)',
  'admin.agentsHelp':
    'Quando desativado, nem as chaves de API nem os agentes conectados podem acessar nada nesta organização. As chaves são mantidas e voltam a funcionar quando isto for reativado.',

  'admin.invitePolicy': 'Quem pode convidar pessoas para a organização',
  'admin.invitePolicyHelp': 'Se os membros também puderem convidar, eles só podem convidar pessoas como membros.',
  'admin.invitePolicy.admins': 'Só administradores',
  'admin.invitePolicy.members': 'Membros também',

  'admin.domains': 'Domínios de e-mail que podem ser convidados',
  'admin.domainsHelp':
    'Os convites por e-mail e os novos compartilhamentos com pessoas de fora da organização ficam limitados a estes domínios. Vazio significa sem limite. Um domínio por linha (por exemplo, example.com). Subdomínios não estão incluídos.',
  'admin.domainsLabel': 'Domínios (um por linha)',
  'admin.domainsNone': 'Sem limite',
  'admin.domainsBroken':
    'A lista de domínios salva não pode ser lida, por isso ninguém pode ser convidado agora. Salve-a novamente.',

  'admin.report': 'Onde denunciar',
  'admin.reportHelp':
    'Mostra “Denunciar” nas páginas de links públicos. Um endereço que comece com https, ou um endereço de e-mail. Vazio oculta a opção.',
  'admin.reportLabel': 'Endereço de denúncia (URL ou e-mail)',
  'admin.reportNone': 'Não mostrado',
  'admin.reportLink': 'Denunciar',

  'admin.error.invalid_setting': 'O valor não está no formato correto.',
  'admin.error.conflict': 'Outro administrador alterou isto ao mesmo tempo. Recarregue e tente novamente.',

  'audit.title': 'Registro de auditoria',
  'audit.lead':
    'Quem fez o quê e quando: compartilhamento, convites, membros e configurações. Títulos e conteúdo dos documentos não são incluídos.',
  'audit.csv': 'Exportar CSV',
  'audit.csvNote': 'O CSV contém até as 10.000 entradas mais recentes.',
  'audit.more': 'Carregar mais',
  'audit.empty': 'Nada foi registrado ainda',
  'audit.error': 'Não foi possível carregar o registro de auditoria',
  'audit.col.time': 'Hora',
  'audit.col.who': 'Quem',
  'audit.col.action': 'O quê',
  'audit.col.target': 'Alvo',
  'audit.col.detail': 'Antes e depois',
  'audit.who.system': 'Servidor',
  'audit.who.agent': 'Agente de {name}',
  'audit.tableLabel': 'Tabela do registro de auditoria',
}
