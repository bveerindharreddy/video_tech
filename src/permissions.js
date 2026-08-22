// Event roles and what each one is allowed to do.
//
// The host is the publisher that owns the event row -- they always hold every
// permission and are not represented here. These are the roles a host can
// *delegate* to somebody else (vision section 15), each scoped to a single
// event: a cameraman can run the stream without being able to hand the event
// to someone else, a photographer can contribute media without touching the
// livestream, and so on.

const PERMISSIONS = {
  // Arm/end the event and read the ingest credentials an encoder needs.
  MANAGE_STREAM: 'manage_stream',
  // Post announcements, pin, delete messages, mute/remove participants.
  MANAGE_CHAT: 'manage_chat',
  // Read and edit the invitee roster and RSVP responses.
  MANAGE_GUESTS: 'manage_guests',
  // Upload photos/video to the event's media library (Phase 3+ surfaces).
  CONTRIBUTE_MEDIA: 'contribute_media',
  // Grant and revoke other people's access.
  MANAGE_ACCESS: 'manage_access'
};

// MANAGE_ACCESS is deliberately absent from every delegated role: only the
// owning host can widen who can reach an event, so a delegate can never
// escalate their own access or lock the host out.
const ROLE_PERMISSIONS = {
  co_host: [
    PERMISSIONS.MANAGE_STREAM,
    PERMISSIONS.MANAGE_CHAT,
    PERMISSIONS.MANAGE_GUESTS,
    PERMISSIONS.CONTRIBUTE_MEDIA
  ],
  // The cameraman/streaming operator: everything needed to run the broadcast,
  // nothing about the guest list or the invitation.
  operator: [PERMISSIONS.MANAGE_STREAM],
  // Contributes media only -- explicitly cannot start, stop, or reconfigure
  // the livestream.
  photographer: [PERMISSIONS.CONTRIBUTE_MEDIA],
  // Chat moderator without stream access, for large events where the host
  // wants help handling the conversation.
  moderator: [PERMISSIONS.MANAGE_CHAT]
};

const ROLES = Object.keys(ROLE_PERMISSIONS);

function permissionsFor(role) {
  return ROLE_PERMISSIONS[role] || [];
}

function roleHas(role, permission) {
  return permissionsFor(role).includes(permission);
}

module.exports = { PERMISSIONS, ROLE_PERMISSIONS, ROLES, permissionsFor, roleHas };
