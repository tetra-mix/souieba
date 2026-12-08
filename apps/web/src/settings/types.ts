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

export type Role = "owner" | "admin" | "member";
export type FriendRequestPolicy = "everyone" | "groups" | "nobody";
export type Profile = PersonRef & { handle: string | null; discoverable: boolean; friendRequests: FriendRequestPolicy };

export type Channel = { channelId: string; name: string; muted: boolean; memberCount: number };

export type Snapshot = {
  webUrl: string;
  me: Profile;
  projects: { projectId: string; name: string; createdAt: string; settings: ScopeView }[];
  threads: { bindingId: string; projectId: string; label: string; lastUsedAt: string | null; settings: ScopeView }[];
  connections: {
    connectionId: string;
    personId: string;
    displayName: string;
    handle: string | null;
    status: "pending" | "accepted" | "blocked";
    direction: "incoming" | "outgoing" | null;
    updatedAt: string;
  }[];
  groups: {
    groupId: string;
    name: string;
    role: Role;
    deniedClassifications: Classification[];
    members: (PersonRef & { handle: string | null; role: Role })[];
    channels: Channel[];
  }[];
  /** 自分に届いた、グループへの直接の招待 */
  groupInvites: { inviteId: string; group: { groupId: string; name: string }; inviter: PersonRef; expiresAt: string }[];
  /** 自分が作った、まだ使える招待 */
  invites: {
    inviteId: string;
    kind: "connection" | "group";
    groupId: string | null;
    inviteeId: string | null;
    uses: number;
    maxUses: number;
    expiresAt: string;
  }[];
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

/** 保存はすぐ適用される（確認待ちはない） */
export type SaveResult = { applied: true; revision: number; summary: string; diff: { addedRecipients: PersonRef[]; removedRecipients: PersonRef[]; addedContents: string[] } };

export type FoundPerson = { personId: string; handle: string | null; displayName: string; friendStatus: "none" | "pending" | "accepted" | "blocked" };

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
