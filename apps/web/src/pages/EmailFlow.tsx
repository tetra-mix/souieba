/**
 * 新規登録と復旧の画面。メールの確認コード（8桁）で本人を確かめ、Passkey を作る。
 * メールはこの2つの用途だけに使い、ふだんのログインは Passkey だけで行う。
 */
import { Form } from "@base-ui/react/form";
import { Field } from "@base-ui/react/field";
import { OTPField } from "@base-ui/react/otp-field";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, pendingInvite, takeNext } from "../lib/api.ts";
import { passkeySupported, registerPasskey } from "../lib/passkey.ts";
import { navigate } from "../lib/router.ts";
import { Button, Card, ErrorNotice, Link, Notice, PageTitle, TextField } from "../ui/kit.tsx";

const CODE_LENGTH = 8;
type Step = "email" | "code" | "passkey";

export function EmailFlow({ purpose, registration }: { purpose: "signup" | "recover"; registration: "open" | "invite" | "closed" }) {
  const inviteCode = purpose === "signup" ? pendingInvite.get() : undefined;
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [code, setCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);

  // 段階が進んだら、その段階の見出しにフォーカスを移す（読み上げで今どこかが分かるように）
  useEffect(() => {
    if (step !== "email") stepHeading.current?.focus();
  }, [step]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const title = purpose === "signup" ? "Souieba に登録" : "Passkey を失くしたとき";
  if (purpose === "signup" && registration === "closed") {
    return (
      <>
        <PageTitle>{title}</PageTitle>
        <Notice tone="warn">いまは新しい登録を受け付けていません。</Notice>
      </>
    );
  }
  if (!passkeySupported()) {
    return (
      <>
        <PageTitle>{title}</PageTitle>
        <Notice tone="warn" title="このブラウザでは Passkey を使えません">
          <p>Souieba のログインには Passkey を使います。最新の Safari・Chrome・Edge・Firefox でお試しください。</p>
        </Notice>
      </>
    );
  }

  return (
    <>
      <PageTitle
        lead={
          purpose === "signup"
            ? "メールアドレスを確かめてから、この端末に Passkey を作ります。パスワードは使いません。"
            : "登録したメールアドレスで本人を確かめ、新しい Passkey を作ります。"
        }
      >
        {title}
      </PageTitle>

      {purpose === "signup" && registration === "invite" && !inviteCode && (
        <div className="mb-6">
          <Notice title="Beta は招待制です">
            <p>
              友だちから届いた招待リンクを開くと、この画面に戻って登録を続けられます。アカウントがあるなら <Link href="/login">ログイン</Link> してください。
            </p>
          </Notice>
        </div>
      )}

      <ol aria-label="手順" className="mb-6 flex list-none gap-2 p-0 text-sm">
        {(["email", "code", "passkey"] as const).map((s, i) => {
          const labels = { email: "メールアドレス", code: "確認コード", passkey: "Passkey" };
          const current = s === step;
          return (
            <li
              key={s}
              aria-current={current ? "step" : undefined}
              className={`flex-1 rounded-md border px-3 py-2 ${current ? "border-accent font-semibold text-fg" : "border-line text-muted"}`}
            >
              {i + 1}. {labels[s]}
            </li>
          );
        })}
      </ol>

      <Card>
        {step === "email" && (
          <Form
            className="flex flex-col gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
                setFieldError("メールアドレスの形で入力してください");
                return;
              }
              void run(async () => {
                const r = await api<{ challengeId: string }>("POST", "/api/email/start", { email: email.trim(), purpose, inviteCode });
                setChallengeId(r.challengeId);
                setStep("code");
              });
            }}
          >
            <TextField
              label="メールアドレス"
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.currentTarget.value);
                setFieldError(null);
              }}
              error={fieldError}
              description={purpose === "signup" ? "確認コードを送ります。ほかの人には見えません。" : "登録したアドレスなら、確認コードが届きます。"}
            />
            <ErrorNotice error={error} />
            <Button type="submit" busy={busy} busyLabel="送っています…">
              確認コードを送る
            </Button>
          </Form>
        )}

        {step === "code" && (
          <Form
            className="flex flex-col gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (code.length !== CODE_LENGTH) {
                setFieldError(`${CODE_LENGTH}桁の数字を入力してください`);
                return;
              }
              void run(async () => {
                await api("POST", "/api/email/verify", { challengeId, code, inviteCode });
                setStep("passkey");
              });
            }}
          >
            <h2 ref={stepHeading} tabIndex={-1} className="m-0 text-lg font-bold outline-none">
              確認コードを入力
            </h2>
            <p className="m-0 text-[15px] text-muted">
              {email} に届いた {CODE_LENGTH} 桁の数字を入力してください。届かないときは迷惑メールのフォルダも確かめてください。
            </p>
            <Field.Root invalid={!!fieldError} className="flex flex-col gap-2">
              <Field.Label className="text-[15px] font-semibold">確認コード（{CODE_LENGTH}桁）</Field.Label>
              <OTPField.Root
                length={CODE_LENGTH}
                value={code}
                onValueChange={(v) => setCode(v)}
                validationType="numeric"
                inputMode="numeric"
                autoComplete="one-time-code"
                name="code"
                className="flex gap-1.5 sm:gap-2"
              >
                {Array.from({ length: CODE_LENGTH }, (_, i) => (
                  <OTPField.Input
                    key={i}
                    aria-label={i === 0 ? undefined : `${CODE_LENGTH}桁のうち${i + 1}桁目`}
                    className="h-12 w-full min-w-0 rounded-lg border border-line bg-surface text-center font-mono text-xl text-fg data-[invalid]:border-danger"
                  />
                ))}
              </OTPField.Root>
              <Field.Error match={!!fieldError} className="text-sm font-medium text-danger">
                {fieldError}
              </Field.Error>
            </Field.Root>
            <ErrorNotice error={error} />
            <div className="flex flex-wrap gap-3">
              <Button type="submit" busy={busy} busyLabel="確かめています…">
                確かめる
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setCode("");
                  setError(null);
                  setFieldError(null);
                  setStep("email");
                }}
              >
                アドレスを入れ直す
              </Button>
            </div>
          </Form>
        )}

        {step === "passkey" && (
          <Form
            className="flex flex-col gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (purpose === "signup" && !displayName.trim()) {
                setFieldError("表示名を入力してください");
                return;
              }
              void run(async () => {
                await registerPasskey(purpose === "signup" ? { displayName: displayName.trim() } : {});
                navigate(takeNext(pendingInvite.get() ? "/invite" : "/account"), true);
              });
            }}
          >
            <h2 ref={stepHeading} tabIndex={-1} className="m-0 text-lg font-bold outline-none">
              {purpose === "signup" ? "表示名と Passkey" : "新しい Passkey を作る"}
            </h2>
            {purpose === "signup" ? (
              <TextField
                label="表示名"
                name="displayName"
                autoComplete="nickname"
                maxLength={40}
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.currentTarget.value)}
                error={fieldError}
                description="友だちの AI に、あなたの近況の差出人として見える名前です。あとで変えられます。"
              />
            ) : (
              <Notice tone="warn">
                <p>新しい Passkey を作ると、これまでの Passkey はすべて使えなくなり、ほかの端末のログインも終わります。</p>
              </Notice>
            )}
            <p className="m-0 text-[15px] text-muted">
              次へ進むと、端末の画面ロック（指紋・顔・PIN）で Passkey を作ります。Passkey はこの端末とパスワード管理アプリに保存されます。
            </p>
            <ErrorNotice error={error} />
            {error instanceof ApiError && error.status === 400 && (
              <p className="m-0 text-sm text-muted">
                時間が経ちすぎたときは、<Link href={purpose === "signup" ? "/signup" : "/recover"}>最初からやり直して</Link>ください。
              </p>
            )}
            <Button type="submit" busy={busy} busyLabel="Passkey を作っています…">
              Passkey を作る
            </Button>
          </Form>
        )}
      </Card>

      <p className="mt-6 text-[15px] text-muted">
        {purpose === "signup" ? (
          <>
            アカウントがあるなら <Link href="/login">ログイン</Link>
          </>
        ) : (
          <>
            Passkey があるなら <Link href="/login">ログイン</Link>
          </>
        )}
      </p>
    </>
  );
}
