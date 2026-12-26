import type { adminJa } from '../ja/admin'

export const adminEn: Record<keyof typeof adminJa, string> = {
  'admin.title': 'Organization rules',
  'admin.lead':
    'Administrators choose rules that apply to everyone in the organization. Changes take effect at once and are kept in the audit log.',
  'admin.readOnly': 'Only administrators of the organization can change these rules.',
  'admin.on': 'On',
  'admin.off': 'Off',
  'admin.saved': 'Saved',
  'admin.save': 'Save',
  'admin.saving': 'Saving',

  'admin.externalSharing': 'External sharing',
  'admin.externalSharingHelp':
    'Sharing with people outside the organization (guests) and public links. When off, guests cannot open anything and public links stop. Turning it on again resumes them.',
  'admin.publicLinks': 'Public links',
  'admin.publicLinksHelp':
    'Links anyone can read without signing in. When off, existing links stop and new ones cannot be made. Links are kept; turning this on again resumes the same links.',
  'admin.pages': 'Pages',
  'admin.pagesHelp':
    'The kind that runs code people write. When off, new pages cannot be made and public links to pages stop. Existing pages can still be opened and exported.',
  'admin.agents': 'Agents (API keys and MCP)',
  'admin.agentsHelp':
    'When off, neither API keys nor connected agents can reach anything in this organization. Keys are kept and work again when this is turned on.',

  'admin.invitePolicy': 'Who can invite people to the organization',
  'admin.invitePolicyHelp': 'If members can invite too, they can invite people as members only.',
  'admin.invitePolicy.admins': 'Administrators only',
  'admin.invitePolicy.members': 'Members too',

  'admin.domains': 'Email domains people can be invited from',
  'admin.domainsHelp':
    'Email invitations and new shares with people outside the organization are limited to these domains. Empty means no limit. One per line (for example example.com). Subdomains are not included.',
  'admin.domainsLabel': 'Domains (one per line)',
  'admin.domainsNone': 'No limit',
  'admin.domainsBroken': 'The saved domain list cannot be read, so nobody can be invited right now. Save it again.',

  'admin.report': 'Where to report',
  'admin.reportHelp':
    'Shows “Report” on public link pages. An address starting with https, or an email address. Empty hides it.',
  'admin.reportLabel': 'Report address (URL or email)',
  'admin.reportNone': 'Not shown',
  'admin.reportLink': 'Report',

  'admin.error.invalid_setting': 'The value is not in the right form.',
  'admin.error.conflict': 'Another administrator changed this at the same time. Reload, then try again.',

  'audit.title': 'Audit log',
  'audit.lead':
    'Who did what, and when: sharing, invitations, members and settings. Titles and content of documents are not included.',
  'audit.csv': 'Export CSV',
  'audit.csvNote': 'The CSV holds up to the newest 10,000 entries.',
  'audit.more': 'Load more',
  'audit.empty': 'Nothing has been recorded yet',
  'audit.error': 'The audit log could not be loaded',
  'audit.col.time': 'Time',
  'audit.col.who': 'Who',
  'audit.col.action': 'What',
  'audit.col.target': 'Target',
  'audit.col.detail': 'Before and after',
  'audit.who.system': 'Server',
  'audit.who.agent': '{name}’s agent',
  'audit.tableLabel': 'Audit log table',
}
