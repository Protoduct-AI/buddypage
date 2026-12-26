import type { adminJa } from '../ja/admin'

export const adminKo: Partial<Record<keyof typeof adminJa, string>> = {
  'admin.title': '조직 규칙',
  'admin.lead':
    '관리자는 조직의 모든 사람에게 적용되는 규칙을 정합니다. 변경 사항은 즉시 적용되며 감사 로그에 기록됩니다.',
  'admin.readOnly': '조직의 관리자만 이 규칙을 변경할 수 있습니다.',
  'admin.on': '켜짐',
  'admin.off': '꺼짐',
  'admin.saved': '저장됨',
  'admin.save': '저장',
  'admin.saving': '저장 중',

  'admin.externalSharing': '외부 공유',
  'admin.externalSharingHelp':
    '조직 밖의 사람(게스트)과의 공유 및 공개 링크입니다. 끄면 게스트는 아무것도 열 수 없고 공개 링크가 중지됩니다. 다시 켜면 재개됩니다.',
  'admin.publicLinks': '공개 링크',
  'admin.publicLinksHelp':
    '로그인하지 않고 누구나 읽을 수 있는 링크입니다. 끄면 기존 링크가 중지되고 새 링크를 만들 수 없습니다. 링크는 보관되며, 다시 켜면 같은 링크가 재개됩니다.',
  'admin.pages': '페이지',
  'admin.pagesHelp':
    '사람이 작성한 코드를 실행하는 종류입니다. 끄면 새 페이지를 만들 수 없고 페이지의 공개 링크가 중지됩니다. 기존 페이지는 계속 열고 내보낼 수 있습니다.',
  'admin.agents': '에이전트(API 키 및 MCP)',
  'admin.agentsHelp':
    '끄면 API 키와 연결된 에이전트 모두 이 조직의 어떤 것에도 접근할 수 없습니다. 키는 보관되며 다시 켜면 다시 작동합니다.',

  'admin.invitePolicy': '조직에 사람을 초대할 수 있는 사람',
  'admin.invitePolicyHelp': '멤버도 초대할 수 있게 하면, 멤버는 멤버로만 초대할 수 있습니다.',
  'admin.invitePolicy.admins': '관리자만',
  'admin.invitePolicy.members': '멤버도',

  'admin.domains': '초대할 수 있는 이메일 도메인',
  'admin.domainsHelp':
    '이메일 초대와 조직 밖의 사람과의 새 공유는 이 도메인으로 제한됩니다. 비워 두면 제한이 없습니다. 한 줄에 하나씩 입력하세요(예: example.com). 하위 도메인은 포함되지 않습니다.',
  'admin.domainsLabel': '도메인(한 줄에 하나)',
  'admin.domainsNone': '제한 없음',
  'admin.domainsBroken': '저장된 도메인 목록을 읽을 수 없어 지금은 아무도 초대할 수 없습니다. 다시 저장하세요.',

  'admin.report': '신고처',
  'admin.reportHelp':
    '공개 링크 페이지에 “신고”를 표시합니다. https로 시작하는 주소 또는 이메일 주소를 입력하세요. 비워 두면 표시하지 않습니다.',
  'admin.reportLabel': '신고 주소(URL 또는 이메일)',
  'admin.reportNone': '표시 안 함',
  'admin.reportLink': '신고',

  'admin.error.invalid_setting': '값의 형식이 올바르지 않습니다.',
  'admin.error.conflict': '다른 관리자가 동시에 이 항목을 변경했습니다. 새로고침한 후 다시 시도해 주세요.',

  'audit.title': '감사 로그',
  'audit.lead': '누가 언제 무엇을 했는지(공유, 초대, 멤버, 설정)를 기록합니다. 문서의 제목과 내용은 포함되지 않습니다.',
  'audit.csv': 'CSV 내보내기',
  'audit.csvNote': 'CSV에는 최신 항목이 최대 10,000개까지 담깁니다.',
  'audit.more': '더 불러오기',
  'audit.empty': '아직 기록된 내용이 없습니다',
  'audit.error': '감사 로그를 불러올 수 없습니다',
  'audit.col.time': '시각',
  'audit.col.who': '누가',
  'audit.col.action': '무엇을',
  'audit.col.target': '대상',
  'audit.col.detail': '변경 전후',
  'audit.who.system': '서버',
  'audit.who.agent': '{name} 님의 에이전트',
  'audit.tableLabel': '감사 로그 표',
}
