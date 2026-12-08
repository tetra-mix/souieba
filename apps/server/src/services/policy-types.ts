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
  return {
    enabled: r.enabled,
    targets: { groups: u(r.targets.groups), persons: u(r.targets.persons) },
    excludes: u(r.excludes),
    classifications: CLASSIFICATIONS.filter((c) => r.classifications.includes(c)),
    allowSensitive: r.allowSensitive,
  };
}
