/** Node-only public entry; no browser imports. */
export { createSessionManagementExtension, SESSION_MANAGEMENT_TOOL_NAMES } from "./extension";
export { projectSessions } from "./catalog";
export { createNotificationTargets, type NotificationSessionAccess } from "./notification-target";
export { archiveManagedSession, listManagedSessions, openReferencedSession, readManagedSession, renameManagedSession } from "./service";
