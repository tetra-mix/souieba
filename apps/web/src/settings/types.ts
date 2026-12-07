/** 設定画面が使うツールの入出力（apps/server の souieba_app_* と同じ形） */
export type Classification = "progress" | "method" | "result" | "life";

export type ShareRules = {
  enabled: boolean;
  targets: { groups: string[]; groupProjects: string[]; persons: string[] };
  excludes: string[];
  classifications: Classification[];
  allowSensitive: boolean;
};

export type SettingsScope = { type: "project" | "thread"; id: string };
export type PersonRef = { personId: string; displayName: string };

export type ScopeView = {
  scope: SettingsScope;
  saved: boolean;
  revision: number;
  rules: ShareRules;
  inheritedFromProject: boolean;
  effective: {
    enabled: boolean;
    recipients: (PersonRef & { via: { type: string; id: string }[] })[];
    excluded: PersonRef[];
    unreachable: { type: string; id: string; reason: string }[];
    contents: { classification: Classification; label: string }[];
    allowSensitive: boolean;
  };
};

export type Snapshot = {
  webUrl: string;
  me: PersonRef;
  projects: { projectId: string; name: string; createdAt: string; settings: ScopeView }[];
  threads: { bindingId: string; projectId: string; label: string; lastUsedAt: string | null; settings: ScopeView }[];
  connections: {
    connectionId: string;
    personId: string;
    displayName: string;
    status: "pending" | "accepted" | "blocked";
    direction: "incoming" | "outgoing" | null;
    updatedAt: string;
  }[];
  groups: {
    groupId: string;
    name: string;
    role: "owner" | "member";
    deniedClassifications: Classification[];
    members: PersonRef[];
    projects: { groupProjectId: string; name: string; joined: boolean; participantCount: number }[];
  }[];
  pending: { pendingId: string; kind: string; summary: string; createdAt: string; expiresAt: string }[];
  invites: { inviteId: string; kind: "connection" | "group"; groupId: string | null; uses: number; maxUses: number; expiresAt: string }[];
  classifications: { classification: Classification; label: string }[];
};

export type Preview = {
  expands: boolean;
  recipients: PersonRef[];
  excluded: PersonRef[];
  unreachable: { type: string; id: string; reason: string }[];
  contents: string[];
  addedRecipients: PersonRef[];
  removedRecipients: PersonRef[];
};

export type SaveResult =
  | { applied: true; revision: number }
  | { applied: false; pendingId: string; summary: string; diff: { addedRecipients: PersonRef[]; addedContents: string[] } };

export type History = {
  contexts: { contextId: string; text: string | null; classification: Classification; sensitivity: string; status: string; createdAt: string; expiresAt: string }[];
  agentConnections: { connectionId: string; clientName: string; scopes: string[]; createdAt: string; lastUsedAt: string | null }[];
};

/** 設定画面とサーバの間。Web では /api/app/call、MCP Apps ではホスト経由の tools/call */
export interface Transport {
  call<T>(name: string, args?: Record<string, unknown>): Promise<T>;
  openLink(url: string): void;
  /** MCP Apps のときだけ。Web では「アカウント」画面へのリンクを出す */
  kind: "web" | "mcp-app";
}
