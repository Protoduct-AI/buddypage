import type { accountJa } from '../ja/account'

export const accountEn: Record<keyof typeof accountJa, string> = {
  'account.title': 'Account',
  'account.lead':
    'If you delete your account, you are signed out right away, and after {days} days everything of yours is erased for good.',
  'account.delete': 'Delete account',
  'account.deleteTitle': 'Delete your account?',
  'account.deleteLead':
    'Once you ask, you can no longer sign in to use the app. For {days} days you can sign in and cancel. After that it cannot be undone.',
  'account.goes': 'What is erased',
  'account.goes.personal':
    '{count, plural, one {# document or other item} other {# documents and other items}} in your personal space (with versions, images and the trash)',
  'account.goes.keys':
    '{keys, plural, one {# API key} other {# API keys}} and {agents, plural, one {# connected agent} other {# connected agents}}',
  'account.goes.profile': 'Your name, email address, picture and sign-in account',
  'account.goes.mail': 'Email records, invitations and in-app notices',
  'account.goes.links': 'Public links (they stay open during the grace period and stop working once erased)',
  'account.moves':
    "{count, plural, one {# item you own in other people's team organizations moves} other {# items you own in other people's team organizations move}} to that organization's owner (or an admin or member if there is none).",
  'account.stays': 'What stays',
  'account.stays.comments': "Comments you wrote in other people's organizations stay, shown as from a deleted account.",
  'account.stays.audit': 'The audit log keeps only your ID (no name or email address).',
  'account.stays.billing': 'Billing records stay with the payment company, as tax rules require.',
  'account.stays.consent': 'Your terms consent records (which text, its version, the time, and your ID) stay.',
  'account.orgs': 'Team organizations you alone own',
  'account.orgs.lead': "Hand each one over in that organization's settings first, or choose to delete it here.",
  'account.orgs.deleteWith': 'Delete "{name}" with my account ({others} other members, {items} items)',
  'account.blocked.subscription':
    'An organization you own still has a paid plan. Stop the plan first, then delete your account.',
  'account.blocked.other': 'The account cannot be deleted right now. Wait a little and try again.',
  'account.confirm': 'I understand that after {days} days this is erased for good',
  'account.deleteConfirm': 'Delete my account',
  'account.failed': 'The account could not be deleted. {reason}',
  'account.error.orgs': 'There is another team organization you alone own. Open this window again.',
  'account.error.notActive': 'This account is already scheduled for deletion. Reload the page.',
  'account.loading': 'Loading…',
  'account.loadFailed': 'This could not be loaded. Please try again.',
  'app.deletionPending.title': 'This account is scheduled for deletion',
  'app.deletionPending.body':
    'On {date}, everything in this account will be erased. Cancel to keep using it as before.',
  'app.deletionPending.cancel': 'Cancel the deletion',
  'app.deletionPending.signOut': 'Sign out',
  'app.deletionPending.failed': 'The deletion could not be cancelled. Please try again.',
}
