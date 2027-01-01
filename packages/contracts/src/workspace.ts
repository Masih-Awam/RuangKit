export const WORKSPACE_ACCESS_ROLES = ['owner', 'collaborator'] as const;
export type WorkspaceAccessRole = (typeof WORKSPACE_ACCESS_ROLES)[number];

export interface WorkspaceSummary {
  id: string;
  name: string;
  role: WorkspaceAccessRole;
  ownerUserId: string;
}

export interface WorkspaceMemberInfo {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceAccessRole;
  joinedAt: string;
}

export interface WorkspaceInvitationInfo {
  id: string;
  workspaceId: string;
  workspaceName?: string;
  recipientEmail: string;
  invitedByUserId: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string | null;
  revokedAt?: string | null;
}
