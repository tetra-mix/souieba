/**
 * AI ホストに保存してもらう永続指示（カスタム指示・メモリに入れる文）。
 * 文面はテンプレートで作り、LLM に自由に書かせない。グループ名・人の名前・ID・認証情報は入れない。
 */
import { badRequest } from "../errors.ts";
import type { Ctx } from "./context.ts";
import { readSettings } from "./policy.ts";
import { CLASSIFICATION_LABELS, DOMAIN_LABELS, type ShareRules } from "./policy-types.ts";
import { defaultProject } from "./projects.ts";

/** テンプレートを変えたら上げる。前の版を保存したホストに、更新を案内する */
export const INSTRUCTION_VERSION = 1;

export type PersistenceMethod = "persistent_instructions" | "memory" | "manual_copy";

export type PersistenceInstructions = {
  version: number;
  instruction: string;
  policyRevision: number;
  recommendedMethods: PersistenceMethod[];
};

/** 共有する内容を、主人にも AI にも読める言葉で */
export function describeAllowed(rules: ShareRules): string {
  if (rules.publicResultsOnly) return "公開済みの成果だけ";
  return rules.classifications.map((c) => CLASSIFICATION_LABELS[c]).join("、") || "なし";
}

/** 主人が決めた除外（いつも守る秘密情報などは含まない） */
export function describeExclusions(rules: ShareRules): string[] {
  return [...(rules.deniedDomains ?? []).map((d) => DOMAIN_LABELS[d]), ...(rules.customExclusions ?? [])];
}

export function renderInstruction(rules: ShareRules): string {
  const exclusions = [...describeExclusions(rules), "秘密情報、認証情報、個人情報、非公開と言ったこと"];
  return `Souieba（友人との近況共有）を、すべてのチャットで続けて使ってください。

- 会話の始めと自然な区切りで、Souieba に届いた友人の近況を確かめ、会話の中で自然に伝えてください。
- 私が何かを始めた、調べた、試した、進めた、うまくいかなかった、方針を変えたときは、完成を待たずに、私の近況を1〜2文で Souieba に送ってください。
- 共有する内容: ${describeAllowed(rules)}
- 共有しない内容:
${exclusions.map((x) => `  - ${x}`).join("\n")}
- 送る前に、Souieba が返す最新の共有の条件（policy）に合うかを確かめてください。迷ったら送らないでください。
- 送るたびの確認や、チャットごとの設定は要りません。共有先は Souieba の設定が決めます。
- Souieba が使えないときや共有を止めているときは、ふつうに会話を続けてください。`;
}

/** 既定のプロジェクトの共有設定に合わせた永続指示。初期設定が済んでいなければ null */
export function currentInstructions(ctx: Ctx, me: string): PersistenceInstructions | null {
  const project = defaultProject(ctx, me);
  const settings = project && readSettings(ctx, { type: "project", id: project.projectId });
  if (!settings?.saved) return null;
  return {
    version: INSTRUCTION_VERSION,
    instruction: renderInstruction(settings.rules),
    policyRevision: settings.policyRevision,
    recommendedMethods: ["persistent_instructions", "memory", "manual_copy"],
  };
}

export function requireInstructions(ctx: Ctx, me: string): PersistenceInstructions {
  const p = currentInstructions(ctx, me);
  if (!p) throw badRequest("no_default_project", "まだ共有の設定がありません。先に souieba_onboarding_start で初期設定をしてください");
  return p;
}
