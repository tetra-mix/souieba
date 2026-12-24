import { z } from "zod";

/** 近況の分類。共有設定で「共有する内容」として選ぶ */
export const CLASSIFICATIONS = ["progress", "method", "result", "life"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  progress: "作業の進捗",
  method: "試した手法・工夫",
  result: "公開済みの成果",
  life: "その他の近況",
};

/** 活動の領域。分類（何をしたか）とは別に、どこに属する活動かを表す */
export const ACTIVITY_DOMAINS = ["personal", "work", "education", "research", "hobby", "mixed", "unknown"] as const;
export type ActivityDomain = (typeof ACTIVITY_DOMAINS)[number];

/** 除外に選べる領域。mixed・unknown は、どれかを除外したときに必ず一緒に止まるので、選ばせない */
export const EXCLUDABLE_DOMAINS = ["work", "personal", "education", "research", "hobby"] as const satisfies readonly ActivityDomain[];

export const DOMAIN_LABELS: Record<(typeof EXCLUDABLE_DOMAINS)[number], string> = {
  work: "仕事（会社・業務・顧客に関すること）",
  personal: "私的な話（家族・健康・暮らしなど）",
  education: "学校・授業",
  research: "研究",
  hobby: "趣味・個人の活動",
};

/** 自然言語の除外条件の合計の長さ。永続指示に入れるので、ホストの入力欄（ChatGPT は1500字）に収まるようにする */
export const CUSTOM_EXCLUSIONS_MAX_CHARS = 500;

const id = z.string().regex(/^[a-z]{3}_[A-Za-z0-9_-]{8,40}$/);

/** Project またはスレッドの共有設定。既定は何も共有しない */
export const ShareRulesSchema = z.strictObject({
  enabled: z.boolean(),
  targets: z.strictObject({
    groups: z.array(id).max(50),
    /** 使わない（チャンネルをやめた）。古い設定の互換のため受け取るが、宛先には使わず、保存時に消す */
    groupProjects: z.array(id).max(50).optional(),
    persons: z.array(id).max(200),
  }),
  /** どの経路で候補に入っても除く人 */
  excludes: z.array(id).max(200),
  classifications: z.array(z.enum(CLASSIFICATIONS)).max(CLASSIFICATIONS.length),
  /** 本人が「機微」とした近況も共有するか */
  allowSensitive: z.boolean(),
  // 以下は省略できる。省略した保存では、今の値を残す（知らないホストが rules を丸ごと書き戻しても、除外が消えないように）
  /** 共有しない領域。1つでもあれば、mixed・unknown・領域の指定がない近況も届けない */
  deniedDomains: z.array(z.enum(EXCLUDABLE_DOMAINS)).max(EXCLUDABLE_DOMAINS.length).optional().describe("共有しない活動の領域。省略すると今の値を残す。[] で除外なし"),
  /** 自然言語の除外条件。送り手の AI が文脈を踏まえて守る（サーバは意味を判定しない） */
  customExclusions: z
    .array(z.string().min(1).max(CUSTOM_EXCLUSIONS_MAX_CHARS))
    .max(20)
    .refine((xs) => xs.reduce((n, x) => n + x.length, 0) <= CUSTOM_EXCLUSIONS_MAX_CHARS, `除外条件は合わせて ${CUSTOM_EXCLUSIONS_MAX_CHARS} 文字までです`)
    .optional()
    .describe("共有しない内容を言葉で書いたもの（例: 未公開の研究の内容は共有しない）。省略すると今の値を残す"),
  /** 公開済みの成果だけを共有する */
  publicResultsOnly: z.boolean().optional().describe("公開済みの成果だけを共有する。省略すると今の値を残す"),
});
export type ShareRules = z.infer<typeof ShareRulesSchema>;

export const DEFAULT_RULES: ShareRules = {
  enabled: false,
  targets: { groups: [], persons: [] },
  excludes: [],
  classifications: ["progress"],
  allowSensitive: false,
};

/** 重複を除き、並びを揃える（比較と保存のため） */
export function normalizeRules(r: ShareRules): ShareRules {
  const u = (xs: readonly string[]) => [...new Set(xs)].sort();
  const denied = EXCLUDABLE_DOMAINS.filter((d) => r.deniedDomains?.includes(d));
  // 改行や連続する空白をまとめ、1つの条件を1行にする（永続指示の中で、条件が別の指示に見えないように）
  const custom = [...new Set((r.customExclusions ?? []).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean))];
  return {
    enabled: r.enabled,
    targets: { groups: u(r.targets.groups), persons: u(r.targets.persons) },
    excludes: u(r.excludes),
    classifications: CLASSIFICATIONS.filter((c) => r.classifications.includes(c)),
    allowSensitive: r.allowSensitive,
    ...(denied.length ? { deniedDomains: denied } : {}),
    ...(custom.length ? { customExclusions: custom } : {}),
    ...(r.publicResultsOnly ? { publicResultsOnly: true } : {}),
  };
}

/** 近況の中身のうち、共有の条件と照合するもの */
export type Content = {
  classification: Classification;
  sensitivity: "normal" | "sensitive";
  domain?: ActivityDomain | null;
  publicResult?: boolean;
};

export type RefusalReason = "auto_share_off" | "content_not_allowed" | "not_public_result" | "domain_excluded";

/** 共有の条件に合わない理由。合えば null。領域が分からない・混ざっている近況は、除外があるときは安全側で断る */
export function refusalReason(rules: ShareRules, c: Content): RefusalReason | null {
  if (!rules.enabled) return "auto_share_off";
  if (!rules.classifications.includes(c.classification) || (c.sensitivity === "sensitive" && !rules.allowSensitive)) return "content_not_allowed";
  if (rules.publicResultsOnly && !(c.classification === "result" && c.publicResult)) return "not_public_result";
  if (rules.deniedDomains?.length) {
    const d = c.domain ?? "unknown";
    if (d === "unknown" || d === "mixed" || rules.deniedDomains.includes(d)) return "domain_excluded";
  }
  return null;
}

/** 送る AI が知らないと守れない条件があるか。あれば、近況に最新の policyRevision を求める */
export function needsPolicyRevision(rules: ShareRules): boolean {
  return !!(rules.deniedDomains?.length || rules.customExclusions?.length || rules.publicResultsOnly);
}

/** AI に渡す、今の共有の条件 */
export type RuntimePolicy = {
  enabled: boolean;
  revision: number;
  allowedClassifications: Classification[];
  deniedDomains: ActivityDomain[];
  customExclusions: string[];
  publicResultsOnly: boolean;
};

export function toRuntimePolicy(rules: ShareRules, policyRevision: number): RuntimePolicy {
  return {
    enabled: rules.enabled,
    revision: policyRevision,
    allowedClassifications: rules.classifications,
    deniedDomains: rules.deniedDomains?.length ? [...rules.deniedDomains, "mixed", "unknown"] : [],
    customExclusions: rules.customExclusions ?? [],
    publicResultsOnly: rules.publicResultsOnly ?? false,
  };
}
