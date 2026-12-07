import { Form } from "@base-ui/react/form";
import { useState } from "react";
import { ApiError } from "../lib/api.ts";
import { Badge, Button, ErrorNotice, TextField } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import type { ScopeView } from "./types.ts";

export const toggle = <T extends string>(xs: T[], x: T, on: boolean): T[] => (on ? [...new Set([...xs, x])] : xs.filter((y) => y !== x));

/** 名前の入力の誤りは入力欄に結びつけて出す（スクリーンリーダーで欄と一緒に読まれる） */
const FIELD_ERRORS = new Set(["invalid_name", "duplicate"]);
const fieldError = (e: unknown) => (e instanceof ApiError && FIELD_ERRORS.has(e.code) ? e.message : null);

/** 名前を1つ入れて送るフォーム（プロジェクト・グループの作成、名前の変更など） */
export function NameForm({
  label,
  submitLabel,
  initial = "",
  secondary,
  onSubmit,
  onCancel,
}: {
  label: string;
  submitLabel: string;
  initial?: string;
  secondary?: boolean;
  onSubmit: (name: string) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial);
  const { busy, error, run, setError } = useAction();
  const inField = fieldError(error);
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => onSubmit(name.trim())).then((r) => r !== undefined && !onCancel && setName(""));
        }}
      >
        <TextField
          label={label}
          className="min-w-56 flex-1"
          maxLength={60}
          value={name}
          error={inField}
          onChange={(e) => {
            setName(e.currentTarget.value);
            if (inField) setError(null);
          }}
        />
        <Button type="submit" variant={secondary ? "secondary" : "primary"} busy={busy} disabled={!name.trim()}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            やめる
          </Button>
        )}
      </Form>
      {!inField && <ErrorNotice error={error} />}
    </div>
  );
}

/**
 * 共有を広げる操作のボタン。Web ではその場で行い、AI ホストの中（MCP Apps）ではブラウザの Souieba を開く。
 * サーバも Web 以外からの確定を断る（confirm_on_web）
 */
export function WebOnlyButton({ label, webLabel, busy, onWeb, variant }: { label: string; webLabel?: string; busy?: boolean; onWeb: () => void; variant?: "primary" | "secondary" }) {
  const { t, snap } = useSettings();
  if (t.kind === "web") {
    return (
      <Button variant={variant} busy={busy} disabled={busy} onClick={onWeb}>
        {label}
      </Button>
    );
  }
  return (
    <Button variant={variant} onClick={() => t.openLink(snap.webUrl)}>
      {webLabel ?? `ブラウザで${label}`}
    </Button>
  );
}

export function StatusBadge({ view }: { view: ScopeView }) {
  if (!view.effective.enabled) return <Badge>共有しない</Badge>;
  return <Badge tone="ok">{view.effective.recipients.length} 人に共有</Badge>;
}
