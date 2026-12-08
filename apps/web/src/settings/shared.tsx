import { Form } from "@base-ui/react/form";
import { useState } from "react";
import { ApiError } from "../lib/api.ts";
import { Badge, Button, ErrorNotice, TextField } from "../ui/kit.tsx";
import { useAction } from "./context.tsx";
import type { Role, ScopeView } from "./types.ts";

export const toggle = <T extends string>(xs: T[], x: T, on: boolean): T[] => (on ? [...new Set([...xs, x])] : xs.filter((y) => y !== x));

/** 名前の入力の誤りは入力欄に結びつけて出す（スクリーンリーダーで欄と一緒に読まれる） */
const FIELD_ERRORS = new Set(["invalid_name", "duplicate"]);
const fieldError = (e: unknown) => (e instanceof ApiError && FIELD_ERRORS.has(e.code) ? e.message : null);

/** 名前を1つ入れて送るフォーム（プロジェクト・グループ・チャンネルの作成、名前の変更など） */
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

export function StatusBadge({ view }: { view: ScopeView }) {
  if (!view.effective.enabled) return <Badge>共有しない</Badge>;
  return <Badge tone="ok">{view.effective.recipients.length} 人に共有</Badge>;
}

export const ROLE_LABEL: Record<Role, string> = { owner: "オーナー", admin: "管理者", member: "メンバー" };
export const isAdmin = (role: Role) => role === "owner" || role === "admin";

/** 表示名と、その下にユーザー名（@handle） */
export function PersonName({ displayName, handle }: { displayName: string; handle: string | null }) {
  return (
    <span className="flex flex-col">
      <span className="font-semibold">{displayName}</span>
      {handle && <span className="text-sm text-muted">@{handle}</span>}
    </span>
  );
}
