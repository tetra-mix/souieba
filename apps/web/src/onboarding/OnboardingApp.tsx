/**
 * 初期設定の画面。Web（/start）と MCP Apps で同じものを使う。
 * 質問・選択肢・今どこかはサーバが持つので、ここは受け取った1画面を出し、答えを送るだけ。
 * サーバの成功の結果が返るまで、画面を進めない。
 */
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../lib/api.ts";
import type { Transport } from "../settings/types.ts";
import { Button, ErrorNotice, Loading, Notice } from "../ui/kit.tsx";
import { ChoiceStep } from "./ChoiceStep.tsx";
import { CompletionStep } from "./CompletionStep.tsx";
import { PersistenceStep } from "./PersistenceStep.tsx";
import { ReviewStep } from "./ReviewStep.tsx";
import type { OnboardingView } from "./types.ts";

/** 今の画面を取り直せば続けられるエラー（ほかのチャット・画面で進んだ、期限が切れた） */
const RELOADABLE = new Set(["onboarding_conflict", "onboarding_expired", "not_found"]);

// randomUUID は安全なコンテキストでしか使えず、ホストの iframe では保証がない
const newKey = () => `ui_${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

export function OnboardingApp({
  transport: t,
  askToRemember,
  footer,
}: {
  transport: Transport;
  /** AI に、指示を覚えるよう会話で頼む（MCP Apps だけ）。頼めなければ投げる */
  askToRemember?: (p: NonNullable<OnboardingView["persistence"]>) => Promise<void>;
  /** 完了の画面の終わりに出すもの */
  footer?: ReactNode;
}) {
  const [view, setView] = useState<OnboardingView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refreshed, setRefreshed] = useState(false);
  const [asked, setAsked] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  // 応答を受け取れずに押し直したときは、同じキーで送る（サーバが1回だけ適用する）
  const attempt = useRef<{ answer: string; key: string } | null>(null);

  const run = useCallback(
    async (fn: () => Promise<OnboardingView>): Promise<OnboardingView | undefined> => {
      setBusy(true);
      setError(null);
      setRefreshed(false);
      try {
        const v = await fn();
        setView(v);
        return v;
      } catch (e) {
        if (!(e instanceof ApiError && RELOADABLE.has(e.code))) {
          setError(e);
          return undefined;
        }
        try {
          setView(await t.call<OnboardingView>("souieba_onboarding_start", {}));
          setRefreshed(true);
        } catch (e2) {
          setError(e2);
        }
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [t],
  );
  const start = useCallback((args: { restart?: true } = {}) => run(() => t.call<OnboardingView>("souieba_onboarding_start", args)), [run, t]);
  useEffect(() => {
    void start();
  }, [start]);

  // 画面が進んだら見出しに移す。最初の表示では、会話の入力欄からフォーカスを奪わない
  const shown = view && `${view.sessionId}:${view.revision}`;
  useEffect(() => {
    if (!shown) return;
    if (moved.current) heading.current?.focus({ preventScroll: true });
    moved.current = true;
  }, [shown]);

  if (!view) {
    if (!error) return <Loading />;
    return (
      <div className="flex flex-col gap-4">
        <ErrorNotice error={error} />
        <Button variant="secondary" busy={busy} onClick={() => void start()} className="self-start">
          もう一度試す
        </Button>
      </div>
    );
  }

  const { step } = view;
  const answer = async (optionId: string, customValue?: string) => {
    const args = { sessionId: view.sessionId, stepId: step.id, revision: view.revision, optionId, ...(customValue ? { customValue } : {}) };
    const same = JSON.stringify(args);
    if (attempt.current?.answer !== same) attempt.current = { answer: same, key: newKey() };
    const idempotencyKey = attempt.current.key;
    const next = await run(() => t.call<OnboardingView>("souieba_onboarding_submit", { ...args, idempotencyKey }));
    if (next?.persistence && step.id === "host_persistence" && optionId === "remember" && askToRemember) {
      await askToRemember(next.persistence).then(
        () => setAsked(true),
        () => setError(new Error("AI に頼めませんでした。下の文をコピーして、AI の設定画面に貼り付けてください")),
      );
    }
    return next;
  };
  const confirmSaved = (p: NonNullable<OnboardingView["persistence"]>) =>
    run(async () => {
      await t.call("souieba_host_persistence_report", { instructionVersion: p.version, policyRevision: p.policyRevision, status: "user_confirmed", ...(asked ? {} : { method: "manual_copy" }) });
      return t.call<OnboardingView>("souieba_onboarding_start", {});
    });

  const props = { view, busy, answer };
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        {step.id !== "completed" && step.total > 1 && (
          <p className="m-0 text-sm text-muted">
            {step.total} のうち {step.current}
          </p>
        )}
        <h1 ref={heading} tabIndex={-1} className="m-0 text-xl font-bold tracking-tight outline-none sm:text-2xl">
          {step.title}
        </h1>
        {step.description && <p className="m-0 text-[15px] text-muted">{step.description}</p>}
      </div>
      {refreshed && <Notice tone="warn">ほかの画面で進んだか、時間が経ったので、今の状態を表示しました。</Notice>}
      <ErrorNotice error={error} />
      {step.id === "completed" ? (
        <CompletionStep
          view={view}
          busy={busy}
          asked={asked}
          footer={footer}
          onConfirmSaved={t.kind === "mcp-app" && view.persistence ? () => void confirmSaved(view.persistence!) : undefined}
          onRestart={() => void start({ restart: true })}
        />
      ) : step.inputType === "persistence" ? (
        <PersistenceStep {...props} />
      ) : step.inputType === "review" ? (
        <ReviewStep key={shown} {...props} />
      ) : (
        <ChoiceStep key={shown} {...props} />
      )}
      {step.canGoBack && (
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void run(() => t.call<OnboardingView>("souieba_onboarding_back", { sessionId: view.sessionId, revision: view.revision }))}
          className="self-start"
        >
          前の画面に戻る
        </Button>
      )}
    </div>
  );
}
