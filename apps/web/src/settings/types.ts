/** 設定画面が使うツールの入出力（apps/server/src/mcp/tools.ts と同じ形） */
export type Classification = "progress" | "method" | "result" | "life";

/** 共有しない領域に選べるもの（mixed・unknown は、どれかを選ぶとサーバが自動で止める） */
export type ActivityDomain = "personal" | "work" | "education" | "research" | "hobby";

export type ShareRules = {
  enabled: boolean;
  targets: { groups: string[]; persons: string[] };
  excludes: string[];
  classifications: Classification[];
  allowSensitive: boolean;
  /** ここから下は、ないときは除外なし。保存で省くと今の値が残るので、消すときは空を渡す */
  deniedDomains?: ActivityDomain[];
  customExclusions?: string[];
  publicResultsOnly?: boolean;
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

export type Snapshot = {
  webUrl: string;
  me: Profile;
  projects: { projectId: string; name: string; createdAt: string; settings: ScopeView }[];
  /** 送り先を指定しない近況の届け先 */
  defaultProjectId: string | null;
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
    /** ミュート中は、このグループ宛ての近況を受け取らない（メンバーのまま） */
    muted: boolean;
    deniedClassifications: Classification[];
    members: (PersonRef & { handle: string | null; role: Role })[];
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
  domains: { domain: ActivityDomain; label: string }[];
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
