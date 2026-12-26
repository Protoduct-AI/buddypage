import type { projectShareJa } from '../ja/project-share'

export const projectShareEn: Record<keyof typeof projectShareJa, string> = {
  'projectShare.state.onlyMe': 'Set to share with members. Only you are in it now',
  'projectShare.state.needsManager': 'This project has no manager',
  'projectShare.action.share': 'Share with members',
  'projectShare.action.settings': 'Settings and members',
  'projectShare.action.addMembers': 'Add members',
  'projectShare.action.appoint': 'Choose a manager',

  'projectShare.share.title': 'Share "{name}" with members?',
  'projectShare.share.items':
    'Members you add from now on can open the {count, plural, one {# item} other {# items}} in this project.',
  'projectShare.share.itemsMore': 'Members you add from now on can open the {count} or more items in this project.',
  'projectShare.share.itemsUnknown': 'Members you add from now on can open the items in this project.',
  'projectShare.share.name': 'Only members will see the project name.',
  'projectShare.share.undo': 'You can undo this at any time with "Stop sharing".',
  'projectShare.share.details': 'More about how it works',
  'projectShare.share.detailRoles':
    'Each member has a role, and the role decides what they can do. Change roles in "Settings and members".',
  'projectShare.share.detailAdmins': 'Organization admins cannot open the items inside unless they are members.',
  'projectShare.share.detailNamed': 'People you shared single items with can still open them.',
  'projectShare.share.others':
    '{count, plural, one {# item} other {# items}} owned by other people will go back to the top level of the organization (we will let the owners know).',
  'projectShare.share.othersAgree': 'I agree to move other people’s items back to the top level of the organization',
  'projectShare.share.othersChanged':
    'The number of other people’s items has changed. Check the number and agree again.',
  'projectShare.share.submit': 'Share with members',
  'projectShare.share.done': 'You can now share "{name}" with members',
  'projectShare.share.returned':
    'Moved {count, plural, one {# item} other {# items}} owned by other people back to the top level of the organization',
  'projectShare.share.failed': 'Could not share with members. {reason}',

  'projectShare.stop.action': 'Stop sharing',
  'projectShare.stop.lead':
    'Members will no longer open the items inside, and it becomes a project just for organizing.',
  'projectShare.stop.title': 'Stop sharing "{name}"?',
  'projectShare.stop.body':
    '{count, plural, one {# member} other {# members}} will no longer open the items inside (people you shared single items with keep them). Pins are removed. Everyone in the organization will see the project name.',
  'projectShare.stop.submit': 'Stop sharing',
  'projectShare.stop.done': 'Stopped sharing "{name}"',
  'projectShare.stop.failed': 'Could not stop sharing. {reason}',

  'projectShare.settings.title': 'Settings and members',
  'projectShare.settings.back': 'Back to "{name}"',
  'projectShare.settings.loading': 'Loading settings',
  'projectShare.settings.loadFailed': 'Could not load the settings',
  'projectShare.settings.readOnly': 'Only managers can change these.',
  'projectShare.settings.notShared': 'This project is not shared with members yet.',
  'projectShare.about.title': 'Name and description',
  'projectShare.about.name': 'Project name',
  'projectShare.about.description': 'Description',
  'projectShare.about.descriptionHint': 'Tell members what this project is for.',
  'projectShare.about.noDescription': 'No description yet.',
  'projectShare.about.save': 'Save',
  'projectShare.about.saved': 'Saved',
  'projectShare.about.failed': 'Could not save. {reason}',
  'projectShare.about.nameFailed': 'The description was saved, but the name could not be changed. {reason}',
  'projectShare.about.descriptionFailed': 'The name was changed, but the description could not be saved. {reason}',
  'projectShare.visibility.title': 'Who can see it',
  'projectShare.visibility.lead': 'Choose whether everyone in the organization can see it too, not only members.',
  'projectShare.visibility.label': 'Who can see it',
  'projectShare.visibility.members': 'Members only',
  'projectShare.visibility.org.viewer': 'Everyone in the organization (can view)',
  'projectShare.visibility.org.commenter': 'Everyone in the organization (can comment)',
  'projectShare.visibility.org.editor': 'Everyone in the organization (can edit)',
  'projectShare.visibility.saved': 'Changed who can see it',
  'projectShare.members.title': 'Members',
  'projectShare.members.lead': 'Each role decides what a person can do.',
  'projectShare.members.label': 'Member list',
  'projectShare.members.name': 'Name',
  'projectShare.members.role': 'Role',
  'projectShare.members.you': 'You',
  'projectShare.members.guest': 'Guest',
  'projectShare.members.roleLabel': 'Role of {name}',
  'projectShare.members.remove': 'Remove',
  'projectShare.members.removeLabel': 'Remove {name}',
  'projectShare.members.removeTitle': 'Remove {name}?',
  'projectShare.members.removeBody':
    '{name} will no longer open the items in this project (items shared with them one by one stay).',
  'projectShare.members.removed': 'Removed {name}',
  'projectShare.members.changed': 'Changed the role of {name} to "{role}"',
  'projectShare.members.failed': 'Could not do that. {reason}',
  'projectShare.members.loadFailed': 'Could not load the members',
  'projectShare.members.guestHidden': 'Guests do not see the member list.',
  'projectShare.members.onlyYou': 'Only you so far. Add members to use it together.',
  'projectShare.members.unnamed': 'Someone without a name',
  'projectShare.add.title': 'Add members',
  'projectShare.add.lead': 'Choose from people in the organization. Invite people outside the organization by email.',
  'projectShare.add.person': 'Person in the organization',
  'projectShare.add.choose': 'Choose',
  'projectShare.add.none': 'There is nobody in the organization left to add.',
  'projectShare.add.role': 'Role',
  'projectShare.add.submit': 'Add',
  'projectShare.add.done': 'Added {name}',
  'projectShare.add.byEmail': 'Invite someone outside the organization by email',
  'projectShare.add.email': 'Email address',
  'projectShare.add.invite': 'Send invitation',
  'projectShare.danger.title': 'Hard to undo',
  'projectShare.danger.lead': 'These actions affect every member.',
  'projectShare.leave.title': 'Leave this project',
  'projectShare.leave.lead': 'After you leave, your project role no longer lets you open the items in it.',
  'projectShare.leave.action': 'Leave',
  'projectShare.leave.confirmTitle': 'Leave "{name}"?',
  'projectShare.leave.body1':
    'After you leave, your project role no longer lets you open the items in it (you can still open your own items and items shared with you directly).',
  'projectShare.leave.bodyOrgWide':
    'After you leave, you can still open the items through the "Everyone in the organization" role.',
  'projectShare.leave.body2': 'Your own items stay in the project. Members can open them as before.',
  'projectShare.leave.body3': 'To come back, ask a manager to add you.',
  'projectShare.leave.done': 'You left "{name}"',
  'projectShare.leave.gone': 'You are no longer a member',
  'projectShare.leave.lastManager':
    'You are the only manager, so you cannot leave. Make another member a manager, or use "Stop sharing".',
  'projectShare.leave.conflict': 'Someone else changed this first.',
  'projectShare.leave.failed': 'Could not leave. Please try again.',
  'projectShare.delete.lead':
    'The items inside are not deleted. They go back to the top level of the organization, and members can no longer open them.',

  'projectShare.role.manager': 'Can manage',
  'projectShare.role.editor': 'Can edit',
  'projectShare.role.commenter': 'Can comment',
  'projectShare.role.viewer': 'Can view',
  'projectShare.roleDesc.manager':
    'Decides the name and description, who can see it, and the members. Can also stop sharing or delete it.',
  'projectShare.roleDesc.editor': 'Can create things inside, add items, edit them, and pin.',
  'projectShare.roleDesc.commenter': 'Can read the items inside and comment.',
  'projectShare.roleDesc.viewer': 'Can read the items inside.',

  'projectShare.appoint.title': 'Choose a manager for "{name}"',
  'projectShare.appoint.lead': 'Choose from this project’s members. A manager decides the members and settings.',
  'projectShare.appoint.person': 'New manager',
  'projectShare.appoint.none':
    'There is nobody to choose. None of this project’s members are members of the organization.',
  'projectShare.appoint.submit': 'Make manager',
  'projectShare.appoint.done': 'Made {name} a manager',
  'projectShare.appoint.loadFailed': 'Could not load the people you can choose',

  'projectShare.nav.shared': 'Shared',
  'projectShare.nav.guestProjects': 'Other organizations',
  'projectShare.nav.needsManager': 'No manager',

  'projectShare.move.into': '{count, plural, one {# person} other {# people}} in this project will be able to open it.',
  'projectShare.move.intoGuests':
    '{count, plural, one {# person} other {# people}} in this project will be able to open it (including people outside the organization).',
  'projectShare.move.out':
    'Members of the current project will no longer open it. People you shared it with one by one keep it.',

  'projectShare.limit.members':
    'This project has reached the most people it can have. Remove people who no longer use it.',
  'projectShare.limit.shared':
    'This organization has reached the most projects it can share with members. Stop sharing a project you no longer use.',

  'projectShare.error.project_conflict': 'Someone changed this first. Reload, then try again.',
  'projectShare.error.project_not_shared': 'This project is not set to share with members.',
  'projectShare.error.last_manager': 'A project needs at least one manager. Make someone else a manager first.',
  'projectShare.error.member_not_eligible': 'This person is not in this organization. Invite them by email.',
  'projectShare.error.manager_not_eligible':
    'Choose a manager who is a member of this project and of the organization.',
  'projectShare.error.guest_cannot_manage': 'Guests cannot be managers.',
  'projectShare.error.role_insufficient': 'Only managers can do this.',
  'projectShare.error.project_paused': 'You cannot do this while sharing is paused.',
  'projectShare.error.manager_needed': 'Choose a manager first.',

  // 共有が止まっている間（T4b-2。5.5）
  'projectShare.paused.manager':
    'Sharing is paused for this project. {count, plural, one {# member} other {# members}} cannot open the items inside. Nothing was deleted. Upgrade the plan of the organization to resume.',
  'projectShare.paused.member': 'Sharing is paused for this project. Ask an admin of the organization.',
  'projectShare.paused.recheck': 'Check again',
  'projectShare.paused.resumed': 'Sharing is on again for "{name}"',
  'projectShare.paused.still': 'Sharing is still paused. Upgrade the plan of the organization, then try again.',
  'projectShare.paused.noCreate': 'You cannot create anything in this project while sharing is paused.',
  'projectShare.paused.noWiden':
    'You cannot let more people see the project while sharing is paused. You can still limit who sees it.',
  'projectShare.paused.noRaise':
    'You cannot raise a role while sharing is paused. You can still lower roles and remove members.',
  'projectShare.paused.noAdd': 'You cannot add members while sharing is paused.',
  'projectShare.paused.noInvite': 'You cannot invite people while sharing is paused. You can still cancel invitations.',
  'projectShare.stop.paused': 'Upgrading the plan later will not bring back the members and pins.',
  'projectShare.nav.paused': 'Paused',
  'projectShare.error.recheck_limited': 'This was checked a moment ago. Wait about a minute, then try again.',
  'projectShare.error.limits_unavailable': 'We cannot check right now. Try again in a moment.',
}
