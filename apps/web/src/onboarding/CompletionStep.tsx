import type { ReactNode } from "react";
import { Button, Notice } from "../ui/kit.tsx";
import { CopyText, SummaryList } from "./parts.tsx";
import { InviteLink } from "./PersistenceStep.tsx";
import type { OnboardingView } from "./types.ts";

export function CompletionStep({
  view,
  busy,
  asked,
  footer,
  onConfirmSaved,
  onRestart,
}: {
  view: OnboardingView;
  busy: boolean;
  /** この画面から AI に、指示を覚えるよう頼んだ */
  asked: boolean;
  footer?: ReactNode;
  /** 主人が、指示を貼り付けた・AI が覚えたと確かめた（AI ホストの画面だけ） */
  onConfirmSaved?: () => void;
  onRestart: () => void;
}) {
  const { step, persistence, persistenceStatus: status } = view;
  const saved = status === "host_reported" || status === "user_confirmed";
  const showText = persistence && !saved && status !== "skipped";
  return (
    <div className="flex flex-col gap-5">
      {asked && !saved && (
        <Notice tone="ok" title="AI に頼みました">
          <p>会話のなかで、AI が保存の結果を伝えます。保存できなかったときは、下の文を AI の設定画面に貼り付けてください。</p>
        </Notice>
      )}
      {view.inviteUrl && <InviteLink url={view.inviteUrl} />}
      {showText && (
        <div className="flex flex-col gap-3">
          <CopyText label="AI に覚えてもらう文" text={persistence.instruction} rows={8} />
          {onConfirmSaved && (
            <Button variant="secondary" busy={busy} onClick={onConfirmSaved} className="self-start">
              AI の設定に保存できた
            </Button>
          )}
        </div>
      )}
      {step.summary && <SummaryList items={step.summary} />}
      {footer}
      {step.summary && (
        <Button variant="ghost" disabled={busy} onClick={onRestart} className="self-start">
          はじめから選び直す
        </Button>
      )}
    </div>
  );
}
