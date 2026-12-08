/**
 * v3 のテーブル定義。マイグレーションはここから drizzle-kit で生成する（pnpm --filter @souieba/server db:generate）。
 * 時刻はすべて UTC の ISO 8601（ミリ秒つき、末尾 Z）の文字列で持ち、文字列の大小で比べる。
 * 設計: docs/design/data-model.md
 */
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// ---- アカウントと認証 ----

/** OAuth・Passkey でログインする主体。メールアドレスなどの連絡先は持たない（Passkey だけで登録・ログインする） */
export const accounts = sqliteTable("accounts", {
  id: text().primaryKey(),
  /** 招待制で登録に使った招待。登録で1回分を使い、その招待の受け入れでは数えない（1回だけ） */
  signupInviteId: text("signup_invite_id"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
});

/**
 * 人として表示される主体。表示名を変えても ID は変わらない。
 * ユーザー名（handle）は重ならない名前で、フレンド申請の宛先に使う（Discord のユーザー名と同じ）。検索は完全一致だけ
 */
export const persons = sqliteTable("persons", {
  id: text().primaryKey(),
  accountId: text("account_id").notNull().unique(),
  displayName: text("display_name").notNull(),
  /** 小文字・数字・_・. の 3〜32 文字。登録時に仮の名前を付け、本人が変えられる。削除後は null */
  handle: text().unique(),
  /** ユーザー名で検索したときに見つかるか */
  discoverable: integer({ mode: "boolean" }).notNull().default(true),
  /** フレンド申請を受ける相手。everyone（全員）・groups（同じグループのメンバーだけ）・nobody（受けない） */
  friendRequests: text("friend_requests", { enum: ["everyone", "groups", "nobody"] }).notNull().default("everyone"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
});

export const passkeys = sqliteTable(
  "passkeys",
  {
    /** WebAuthn の credential ID（base64url） */
    id: text().primaryKey(),
    accountId: text("account_id").notNull(),
    publicKey: text("public_key").notNull(),
    counter: integer().notNull(),
    transports: text().notNull().default("[]"),
    backedUp: integer("backed_up", { mode: "boolean" }).notNull(),
    name: text().notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at"),
  },
  (t) => [index("passkeys_account").on(t.accountId)],
);

/**
 * 登録・ログインの途中の状態（Passkey を作る・使う前）と、WebAuthn のチャレンジ。
 * ブラウザには ID だけを短命の Cookie で渡す
 */
export const authFlows = sqliteTable("auth_flows", {
  idHash: text("id_hash").primaryKey(),
  kind: text({ enum: ["register", "authenticate"] }).notNull(),
  /** signup（新規。account_id は作る予定の ID）・add（ログイン中に追加）・login */
  purpose: text({ enum: ["signup", "add", "login"] }).notNull(),
  accountId: text("account_id"),
  /** signup のとき、登録の画面から来た招待（招待制の登録で使う） */
  inviteId: text("invite_id"),
  challenge: text(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
});

/** ブラウザのログインセッション。トークンはハッシュだけを持つ。MCP には渡さない */
export const webSessions = sqliteTable(
  "web_sessions",
  {
    idHash: text("id_hash").primaryKey(),
    accountId: text("account_id").notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (t) => [index("web_sessions_account").on(t.accountId)],
);

// ---- OAuth 2.1（MCP ホスト向け） ----

export const oauthClients = sqliteTable("oauth_clients", {
  /** DCR では発行した ID、Client ID Metadata Document では URL そのもの */
  id: text().primaryKey(),
  kind: text({ enum: ["dcr", "cimd"] }).notNull(),
  name: text().notNull(),
  redirectUris: text("redirect_uris").notNull(),
  createdAt: text("created_at").notNull(),
  fetchedAt: text("fetched_at"),
});

export const oauthCodes = sqliteTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  accountId: text("account_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text().notNull(),
  resource: text().notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  consumedAt: text("consumed_at"),
});

/** AI ホストとの接続（アカウント × OAuth クライアント）。監査とホストごとの取り消しの単位 */
export const agentConnections = sqliteTable(
  "agent_connections",
  {
    id: text().primaryKey(),
    accountId: text("account_id").notNull(),
    clientId: text("client_id").notNull(),
    scope: text().notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at"),
    revokedAt: text("revoked_at"),
  },
  (t) => [uniqueIndex("agent_connections_account_client").on(t.accountId, t.clientId)],
);

export const oauthTokens = sqliteTable(
  "oauth_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    kind: text({ enum: ["access", "refresh"] }).notNull(),
    connectionId: text("connection_id").notNull(),
    /** リフレッシュトークンのローテーションの系列。使い回しを見つけたら系列ごと失効させる */
    familyId: text("family_id").notNull(),
    scope: text().notNull(),
    resource: text().notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("oauth_tokens_connection").on(t.connectionId), index("oauth_tokens_family").on(t.familyId)],
);

// ---- 人と人の関係 ----

/** Person 間の関係。person_a < person_b の順で1組に1行 */
export const connections = sqliteTable(
  "connections",
  {
    id: text().primaryKey(),
    personA: text("person_a").notNull(),
    personB: text("person_b").notNull(),
    requesterId: text("requester_id").notNull(),
    status: text({ enum: ["pending", "accepted", "rejected", "blocked", "revoked"] }).notNull(),
    blockedBy: text("blocked_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("connections_pair").on(t.personA, t.personB), index("connections_b").on(t.personB)],
);

export const invites = sqliteTable(
  "invites",
  {
    id: text().primaryKey(),
    codeHash: text("code_hash").notNull().unique(),
    inviterId: text("inviter_id").notNull(),
    kind: text({ enum: ["connection", "group"] }).notNull(),
    groupId: text("group_id"),
    /** 使わない（チャンネルをやめた）。表の互換のため残す */
    groupProjectIds: text("group_project_ids").notNull().default("[]"),
    /** フレンドを直接グループに招待したとき、招待された人。null ならリンクで渡す招待 */
    inviteeId: text("invitee_id"),
    maxUses: integer("max_uses").notNull(),
    uses: integer().notNull().default(0),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("invites_inviter").on(t.inviterId)],
);

/** 招待で参加する共同グループ（フラット） */
export const groups = sqliteTable("groups", {
  id: text().primaryKey(),
  name: text().notNull(),
  ownerId: text("owner_id").notNull(),
  /** グループ共通の方針: このグループ向けの近況に入れない分類（JSON の配列） */
  deniedClassifications: text("denied_classifications").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
});

export const groupMembers = sqliteTable(
  "group_members",
  {
    groupId: text("group_id").notNull(),
    personId: text("person_id").notNull(),
    /** owner（作った人。1人）・admin（招待・メンバー・方針の管理）・member */
    role: text({ enum: ["owner", "admin", "member"] }).notNull(),
    state: text({ enum: ["active", "left", "removed"] }).notNull(),
    /** ミュート中は、このグループ宛ての近況を受け取らない（メンバーのままでいる） */
    muted: integer({ mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.personId] }), index("group_members_person").on(t.personId)],
);

/** 使わない（0.9 の途中でチャンネルをやめ、グループだけにした）。戻すときのために表は残す */
export const groupProjects = sqliteTable(
  "group_projects",
  {
    id: text().primaryKey(),
    groupId: text("group_id").notNull(),
    name: text().notNull(),
    createdAt: text("created_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [index("group_projects_group").on(t.groupId)],
);

export const groupProjectMembers = sqliteTable(
  "group_project_members",
  {
    groupProjectId: text("group_project_id").notNull(),
    personId: text("person_id").notNull(),
    state: text({ enum: ["active", "left"] }).notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupProjectId, t.personId] }), index("group_project_members_person").on(t.personId)],
);

// ---- 共有設定と近況 ----

/** 自分の作業の単位。共有設定の既定はここに置く。default から自動では継承しない */
export const projects = sqliteTable(
  "projects",
  {
    id: text().primaryKey(),
    personId: text("person_id").notNull(),
    name: text().notNull(),
    createdAt: text("created_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [index("projects_person").on(t.personId)],
);

/**
 * 会話（スレッド）と Project の紐づけ。AI ホストとの接続ごとに持ち、他の接続・アカウントからは使えない。
 * スレッドごとの共有設定はこの ID に付ける
 */
export const bindings = sqliteTable(
  "bindings",
  {
    id: text().primaryKey(),
    personId: text("person_id").notNull(),
    connectionId: text("connection_id").notNull(),
    projectId: text("project_id").notNull(),
    /** ホストが渡した会話・作業場所の識別子（あれば）。同じものなら紐づけを使い回す */
    workKey: text("work_key"),
    label: text().notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [index("bindings_person").on(t.personId), index("bindings_connection_work").on(t.connectionId, t.workKey)],
);

/** Project またはスレッドの共有設定。revision で同時更新を検出する。中身は JSON（policy.ts の ShareSettings） */
export const shareSettings = sqliteTable(
  "share_settings",
  {
    id: text().primaryKey(),
    ownerId: text("owner_id").notNull(),
    scopeType: text("scope_type", { enum: ["project", "thread"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    rules: text().notNull(),
    revision: integer().notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("share_settings_scope").on(t.scopeType, t.scopeId)],
);

/** 共有設定の変更履歴（監査用。本文は持たない） */
export const shareSettingsHistory = sqliteTable(
  "share_settings_history",
  {
    id: text().primaryKey(),
    ownerId: text("owner_id").notNull(),
    scopeType: text("scope_type").notNull(),
    scopeId: text("scope_id").notNull(),
    rules: text().notNull(),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("share_settings_history_owner").on(t.ownerId, t.createdAt)],
);

/** 送られた近況（原文）。宛先ごとの Delivery とは分けて持つ */
export const sharedContexts = sqliteTable(
  "shared_contexts",
  {
    id: text().primaryKey(),
    ownerId: text("owner_id").notNull(),
    projectId: text("project_id").notNull(),
    bindingId: text("binding_id").notNull(),
    /** 削除・撤回したら null にする */
    body: text(),
    classification: text().notNull(),
    sensitivity: text({ enum: ["normal", "sensitive"] }).notNull(),
    status: text({ enum: ["active", "held", "revoked", "deleted"] }).notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    revision: integer().notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (t) => [uniqueIndex("shared_contexts_idempotency").on(t.ownerId, t.idempotencyKey), index("shared_contexts_owner").on(t.ownerId, t.createdAt)],
);

/** 宛先ごとの配信単位。受信側は created_at, id の順に1件ずつ取得する */
export const deliveries = sqliteTable(
  "deliveries",
  {
    id: text().primaryKey(),
    contextId: text("context_id").notNull(),
    recipientId: text("recipient_id").notNull(),
    /** Policy 適用後に配信する本文 */
    renderedBody: text("rendered_body"),
    status: text({ enum: ["pending", "told", "revoked", "skipped"] }).notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    reservedUntil: text("reserved_until"),
    reservedBy: text("reserved_by"),
    toldAt: text("told_at"),
  },
  (t) => [index("deliveries_recipient").on(t.recipientId, t.status, t.createdAt, t.id), index("deliveries_context").on(t.contextId)],
);

/** 確認が要る操作（共有範囲の拡大・接続の承認など）。本人が Web（Passkey でログイン）で確定するまで適用しない */
export const pendingActions = sqliteTable(
  "pending_actions",
  {
    id: text().primaryKey(),
    personId: text("person_id").notNull(),
    kind: text().notNull(),
    payload: text().notNull(),
    summary: text().notNull(),
    status: text({ enum: ["pending", "applied", "cancelled", "expired"] }).notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    decidedAt: text("decided_at"),
  },
  (t) => [index("pending_actions_person").on(t.personId, t.status)],
);

// ---- MCP Events（Webhook） ----

export const subscriptions = sqliteTable(
  "subscriptions",
  {
    id: text().primaryKey(),
    personId: text("person_id").notNull(),
    connectionId: text("connection_id").notNull(),
    eventName: text("event_name").notNull(),
    url: text().notNull(),
    /** 署名に使う秘密。SOUIEBA_SECRET_KEY で暗号化して持つ */
    secretEnc: text("secret_enc").notNull(),
    status: text({ enum: ["active", "stopped"] }).notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (t) => [index("subscriptions_person").on(t.personId, t.status)],
);

/** Webhook の送信待ち。payload は本文を含まない最小限のもの */
export const eventOutbox = sqliteTable(
  "event_outbox",
  {
    id: text().primaryKey(),
    subscriptionId: text("subscription_id").notNull(),
    payload: text().notNull(),
    attempts: integer().notNull().default(0),
    status: text({ enum: ["pending", "sent", "failed", "dropped"] }).notNull(),
    lastStatus: integer("last_status"),
    nextAttemptAt: text("next_attempt_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("event_outbox_due").on(t.status, t.nextAttemptAt)],
);

// ---- 監査 ----

/** 操作・認可・配送の証跡。本文・トークン・メールアドレスは入れない */
export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text().primaryKey(),
    actorId: text("actor_id"),
    action: text().notNull(),
    target: text(),
    decision: text({ enum: ["allow", "deny", "info"] }).notNull(),
    reason: text(),
    requestId: text("request_id"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("audit_events_actor").on(t.actorId, t.createdAt), index("audit_events_created").on(t.createdAt)],
);
