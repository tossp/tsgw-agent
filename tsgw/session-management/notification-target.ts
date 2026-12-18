import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { AgentSessionWrapper } from "../../lib/rpc-manager";
import { allowFileRoot } from "../../lib/allowed-roots";
import { invalidateSessionListCache, readSessionHeader, resolveSessionPath } from "../../lib/session-reader";
import { withNotificationAdmission } from "./notification-admission";

export interface NotificationSessionAccess {
  getSession(id: string): AgentSessionWrapper | undefined;
  reopenSession(id: string, file: string): Promise<AgentSessionWrapper>;
  createSession(cwd: string): Promise<AgentSessionWrapper>;
  resolvePath?: typeof resolveSessionPath;
}

function projectDirectory(cwd: string): string {
  if (!isAbsolute(cwd)) throw new Error("cwd must be an absolute directory path");
  const directory = realpathSync(cwd);
  if (!statSync(directory).isDirectory()) throw new Error(`Not a directory: ${cwd}`);
  accessSync(directory, constants.R_OK | constants.X_OK);
  return directory;
}

function existingHeader(file: string, id: string) {
  const header = readSessionHeader(file);
  if (header?.id !== id || !header.cwd) throw new Error(`Session not found or ID changed: ${id}`);
  return header;
}

export function createNotificationTargets(access: NotificationSessionAccess) {
  const resolvePath = access.resolvePath ?? resolveSessionPath;
  async function assertTarget(id: string) {
    const file = await resolvePath(id);
    if (!file) throw new Error(`Session not found: ${id}`);
    return { cwd: existingHeader(file, id).cwd, file };
  }

  return {
    assertTarget, projectDirectory,
    async deliver(
      target: { targetSessionId?: string; newSession?: true; cwd?: string; title?: string },
      context: { signal: AbortSignal; assertCanSubmit(): void; bindSession(id: string): void },
      submit: (session: AgentSessionWrapper) => Promise<void>,
    ) {
      context.assertCanSubmit();
      let session: AgentSessionWrapper;
      const id = target.targetSessionId;
      if (id) {
        const { file } = await assertTarget(id);
        context.assertCanSubmit();
        const live = access.getSession(id);
        session = live?.isAlive() && !live.evictIfDiskAhead() ? live : await access.reopenSession(id, file);
        if (session.sessionId !== id || session.sessionFile !== file) throw new Error("Session ID or path changed");
      } else {
        if (!target.newSession || !target.cwd) throw new Error("Missing notification target");
        const cwd = projectDirectory(target.cwd);
        session = await access.createSession(cwd);
        allowFileRoot(cwd);
        invalidateSessionListCache();
        context.bindSession(session.sessionId);
        if (target.title) await session.send({ type: "set_session_name", name: target.title });
      }
      await withNotificationAdmission(session, {
        ...context,
        beforeMcp() { projectDirectory(session.cwd); },
      }, () => {
        // New SDK sessions may not have a file until their first turn.
        if (id) existingHeader(session.sessionFile, id);
        return submit(session);
      });
    },
  };
}
