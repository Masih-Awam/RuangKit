import crypto from 'node:crypto';
import type { Express, NextFunction, Response } from 'express';
import { extractBearer, isSameOriginRequest, sendProblem, type TracedRequest } from '../../app/http.ts';
import type { AuthUser } from '@ruangkit/contracts';
import type { IWorkspaceRepository } from '../../domain/ports.ts';
import type { WebSocketGateway } from '../../infrastructure/WebSocketGateway.ts';
import { createSlidingWindowRateLimiter } from '../../app/rateLimit.ts';

export interface WorkspaceRouteDeps {
  authenticateBearer: (token: string | undefined) => Promise<AuthUser | null>;
  workspaceRepo: IWorkspaceRepository;
  webSocketGateway: Pick<WebSocketGateway, 'revokeWorkspaceMember'>;
  publicBaseUrl: string;
  allowedOrigins?: string[];
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function registerWorkspaceRoutes(app: Express, deps: WorkspaceRouteDeps): void {
  const { authenticateBearer, workspaceRepo, webSocketGateway, publicBaseUrl, allowedOrigins = [] } = deps;
  const recordRateHit = createSlidingWindowRateLimiter(60_000, 4096);

  app.get('/api/workspaces', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const user = await authenticateBearer(extractBearer(req));
      if (!user) {
        sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
        return;
      }
      if (!recordRateHit(`invite-accept:${user.id}:${(req.ip || 'unknown').slice(0, 64)}`, 15)) {
        sendProblem(req, res, 429, 'Too Many Requests', 'Too many invitation attempts; retry in a minute.', 'rate-limited');
        return;
      }
      await workspaceRepo.ensureOwnerMembership?.(user.id, user.id, `${user.name}'s Workspace`);
      const workspaces = (await workspaceRepo.listWorkspacesForUser?.(user.id)) ?? [
        { id: user.id, name: 'Personal Workspace', role: 'owner' as const, ownerUserId: user.id },
      ];
      const pending = (await workspaceRepo.listPendingInvitationsForEmail?.(user.email, new Date().toISOString())) ?? [];
      res.json({
        workspaces,
        pendingInvitations: pending.map((inv) => ({
          id: inv.id,
          workspaceId: inv.workspaceId,
          workspaceName: inv.workspaceName,
          recipientEmail: inv.recipientEmail,
          invitedByUserId: inv.invitedByUserId,
          createdAt: inv.createdAt,
          expiresAt: inv.expiresAt,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/workspaces/:workspaceId/members', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const user = await authenticateBearer(extractBearer(req));
      if (!user) {
        sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
        return;
      }
      if (!recordRateHit(`invite-accept:${user.id}:${(req.ip || 'unknown').slice(0, 64)}`, 15)) {
        sendProblem(req, res, 429, 'Too Many Requests', 'Too many invitation attempts; retry in a minute.', 'rate-limited');
        return;
      }
      const workspaceId = String(req.params.workspaceId).trim();
      const role = await workspaceRepo.getMemberRole?.(workspaceId, user.id);
      if (!role) {
        sendProblem(req, res, 403, 'Forbidden', 'Workspace membership required.', 'forbidden');
        return;
      }
      const members = (await workspaceRepo.listMembers?.(workspaceId)) ?? [];
      const invitations =
        role === 'owner'
          ? ((await workspaceRepo.listInvitationsForWorkspace?.(workspaceId)) ?? []).map((inv) => ({
              id: inv.id,
              workspaceId: inv.workspaceId,
              recipientEmail: inv.recipientEmail,
              invitedByUserId: inv.invitedByUserId,
              createdAt: inv.createdAt,
              expiresAt: inv.expiresAt,
              acceptedAt: inv.acceptedAt ?? null,
              revokedAt: inv.revokedAt ?? null,
            }))
          : [];
      res.json({ members, invitations, role });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/workspaces/:workspaceId/invitations', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
        sendProblem(req, res, 403, 'Forbidden', 'Cross-origin request rejected.', 'csrf-rejected');
        return;
      }
      const user = await authenticateBearer(extractBearer(req));
      if (!user) {
        sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
        return;
      }
      if (!recordRateHit(`invite-accept:${user.id}:${(req.ip || 'unknown').slice(0, 64)}`, 15)) {
        sendProblem(req, res, 429, 'Too Many Requests', 'Too many invitation attempts; retry in a minute.', 'rate-limited');
        return;
      }
      const workspaceId = String(req.params.workspaceId).trim();
      const role = await workspaceRepo.getMemberRole?.(workspaceId, user.id);
      if (role !== 'owner') {
        sendProblem(req, res, 403, 'Forbidden', 'Only the workspace owner can create invitations.', 'forbidden');
        return;
      }
      if (!recordRateHit(`invite-create:${user.id}:${workspaceId}`, 20)) {
        sendProblem(req, res, 429, 'Too Many Requests', 'Too many invitation requests; retry in a minute.', 'rate-limited');
        return;
      }
      const recipientEmail =
        typeof req.body?.recipientEmail === 'string' ? req.body.recipientEmail.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail) || recipientEmail === user.email.trim().toLowerCase()) {
        sendProblem(req, res, 422, 'Unprocessable Content', 'Valid collaborator email required.', 'validation-error', {
          recipientEmail: 'Enter a valid email address different from your own.',
        });
        return;
      }
      if (!workspaceRepo.createInvitation) {
        sendProblem(req, res, 501, 'Not Implemented', 'Invitations are not supported.', 'not-implemented');
        return;
      }
      const rawToken = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
      const created = await workspaceRepo.createInvitation({
        id: `inv-${crypto.randomUUID().slice(0, 12)}`,
        workspaceId,
        invitedByUserId: user.id,
        recipientEmail,
        tokenHash,
        expiresAt,
      });
      res.status(201).json({
        invitation: {
          id: created.id,
          workspaceId: created.workspaceId,
          recipientEmail: created.recipientEmail,
          invitedByUserId: created.invitedByUserId,
          createdAt: created.createdAt,
          expiresAt: created.expiresAt,
        },
        inviteToken: rawToken,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/workspaces/invitations/accept', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
        sendProblem(req, res, 403, 'Forbidden', 'Cross-origin request rejected.', 'csrf-rejected');
        return;
      }
      const user = await authenticateBearer(extractBearer(req));
      if (!user) {
        sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
        return;
      }
      if (!recordRateHit(`invite-accept:${user.id}:${(req.ip || 'unknown').slice(0, 64)}`, 15)) {
        sendProblem(req, res, 429, 'Too Many Requests', 'Too many invitation attempts; retry in a minute.', 'rate-limited');
        return;
      }
      const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      if (!token) {
        sendProblem(req, res, 422, 'Unprocessable Content', 'Invitation token required.', 'validation-error', {
          token: 'Invitation token is required.',
        });
        return;
      }
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const accepted = await workspaceRepo.acceptInvitationByTokenHash?.(
        tokenHash,
        user.id,
        user.email,
        new Date().toISOString()
      );
      if (!accepted) {
        sendProblem(
          req,
          res,
          400,
          'Invalid Invitation',
          'Invitation is invalid, expired, revoked, or not addressed to this account.',
          'invalid-invitation'
        );
        return;
      }
      res.json({ ok: true, workspaceId: accepted.workspaceId });
    } catch (err) {
      next(err);
    }
  });

  app.delete(
    '/api/workspaces/:workspaceId/invitations/:invitationId',
    async (req: TracedRequest, res: Response, next: NextFunction) => {
      try {
        if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
          sendProblem(req, res, 403, 'Forbidden', 'Cross-origin request rejected.', 'csrf-rejected');
          return;
        }
        const user = await authenticateBearer(extractBearer(req));
        if (!user) {
          sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
          return;
        }
        const workspaceId = String(req.params.workspaceId).trim();
        const role = await workspaceRepo.getMemberRole?.(workspaceId, user.id);
        if (role !== 'owner') {
          sendProblem(req, res, 403, 'Forbidden', 'Only the workspace owner can revoke invitations.', 'forbidden');
          return;
        }
        const ok = await workspaceRepo.revokeInvitation?.(
          workspaceId,
          String(req.params.invitationId).trim(),
          new Date().toISOString()
        );
        if (!ok) {
          sendProblem(req, res, 404, 'Not Found', 'Pending invitation not found.', 'invitation-not-found');
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete(
    '/api/workspaces/:workspaceId/members/me',
    async (req: TracedRequest, res: Response, next: NextFunction) => {
      try {
        if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
          sendProblem(req, res, 403, 'Forbidden', 'Cross-origin request rejected.', 'csrf-rejected');
          return;
        }
        const user = await authenticateBearer(extractBearer(req));
        if (!user) {
          sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
          return;
        }
        const workspaceId = String(req.params.workspaceId).trim();
        const role = await workspaceRepo.getMemberRole?.(workspaceId, user.id);
        if (!role) {
          sendProblem(req, res, 403, 'Forbidden', 'Workspace membership required.', 'forbidden');
          return;
        }
        if (role === 'owner') {
          sendProblem(req, res, 409, 'Conflict', 'Workspace owners cannot leave their own workspace.', 'owner-cannot-leave');
          return;
        }
        const removed = await workspaceRepo.removeCollaborator?.(workspaceId, user.id);
        if (!removed) {
          sendProblem(req, res, 404, 'Not Found', 'Collaborator membership not found.', 'member-not-found');
          return;
        }
        webSocketGateway.revokeWorkspaceMember(workspaceId, user.id);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete(
    '/api/workspaces/:workspaceId/members/:memberUserId',
    async (req: TracedRequest, res: Response, next: NextFunction) => {
      try {
        if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
          sendProblem(req, res, 403, 'Forbidden', 'Cross-origin request rejected.', 'csrf-rejected');
          return;
        }
        const user = await authenticateBearer(extractBearer(req));
        if (!user) {
          sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
          return;
        }
        const workspaceId = String(req.params.workspaceId).trim();
        const role = await workspaceRepo.getMemberRole?.(workspaceId, user.id);
        if (role !== 'owner') {
          sendProblem(req, res, 403, 'Forbidden', 'Only the workspace owner can remove collaborators.', 'forbidden');
          return;
        }
        const memberUserId = String(req.params.memberUserId).trim();
        const removed = await workspaceRepo.removeCollaborator?.(workspaceId, memberUserId);
        if (!removed) {
          sendProblem(req, res, 404, 'Not Found', 'Collaborator not found.', 'member-not-found');
          return;
        }
        webSocketGateway.revokeWorkspaceMember(workspaceId, memberUserId);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
}
