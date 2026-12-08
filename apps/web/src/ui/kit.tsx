/**
 * 画面の部品。操作とアクセシビリティ（ラベルの関連付け・フォーカス管理・キーボード操作）は Base UI に任せ、
 * 見た目は Tailwind とデザイントークン（styles.css）で付ける。
 */
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Button as BaseButton } from "@base-ui/react/button";
import { Checkbox } from "@base-ui/react/checkbox";
import { Field } from "@base-ui/react/field";
import { Fieldset } from "@base-ui/react/fieldset";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Switch } from "@base-ui/react/switch";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError } from "../lib/api.ts";

const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

type Variant = "primary" | "secondary" | "danger" | "ghost";
const VARIANT: Record<Variant, string> = {
  primary: "bg-primary text-on-primary hover:opacity-90",
  secondary: "bg-surface text-fg border border-line hover:bg-subtle",
  danger: "bg-danger text-on-primary hover:opacity-90",
  ghost: "text-accent hover:bg-subtle",
};

export function Button({
  variant = "primary",
  busy,
  busyLabel,
  className,
  children,
  disabled,
  ...rest
}: ComponentProps<typeof BaseButton> & { variant?: Variant; busy?: boolean; busyLabel?: string }) {
  return (
    <BaseButton
      {...rest}
      disabled={disabled || busy}
      focusableWhenDisabled={busy}
      aria-busy={busy || undefined}
      className={cx(
        "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg px-4 text-[15px] font-semibold transition-colors duration-150",
        "disabled:cursor-not-allowed disabled:opacity-60 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-60",
        VARIANT[variant],
        className as string,
      )}
    >
      {busy ? (busyLabel ?? "処理しています…") : children}
    </BaseButton>
  );
}

export function TextField({
  label,
  description,
  error,
  className,
  ...input
}: { label: string; description?: ReactNode; error?: string | null } & ComponentProps<typeof Field.Control>) {
  return (
    <Field.Root invalid={!!error} className={cx("flex flex-col gap-1.5", className as string)}>
      <Field.Label className="text-[15px] font-semibold">{label}</Field.Label>
      <Field.Control
        {...input}
        className="min-h-11 rounded-lg border border-line bg-surface px-3 text-base text-fg placeholder:text-muted data-[invalid]:border-danger"
      />
      {description && <Field.Description className="text-sm text-muted">{description}</Field.Description>}
      <Field.Error match={!!error} className="text-sm font-medium text-danger">
        {error}
      </Field.Error>
    </Field.Root>
  );
}

export function CheckboxField({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <Field.Root className="flex items-start gap-3 py-1">
      <Checkbox.Root
        checked={checked}
        onCheckedChange={(v) => onChange(v)}
        disabled={disabled}
        className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border-2 border-muted bg-surface data-[checked]:border-accent data-[checked]:bg-accent data-[disabled]:opacity-60"
      >
        <Checkbox.Indicator className="text-on-primary">
          <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true">
            <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Checkbox.Indicator>
      </Checkbox.Root>
      <div className="flex flex-col">
        <Field.Label className="cursor-pointer text-[15px]">{label}</Field.Label>
        {description && <Field.Description className="text-sm text-muted">{description}</Field.Description>}
      </div>
    </Field.Root>
  );
}

export function SwitchField({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: ReactNode }) {
  return (
    <Field.Root className="flex items-start justify-between gap-4 py-1">
      <div className="flex flex-col">
        <Field.Label className="text-[15px] font-semibold">{label}</Field.Label>
        {description && <Field.Description className="text-sm text-muted">{description}</Field.Description>}
      </div>
      <Switch.Root
        checked={checked}
        onCheckedChange={(v) => onChange(v)}
        className="relative flex h-7 w-12 shrink-0 rounded-full border-2 border-muted bg-subtle p-0.5 transition-colors duration-150 data-[checked]:border-accent data-[checked]:bg-accent"
      >
        <Switch.Thumb className="size-5 rounded-full bg-muted transition-transform duration-150 data-[checked]:translate-x-5 data-[checked]:bg-on-primary" />
      </Switch.Root>
    </Field.Root>
  );
}

/** 1つを選ぶ選択肢。Fieldset の見出しがグループの名前になり、各選択肢はラベルで読まれる */
export function RadioGroupField<T extends string>({
  legend,
  value,
  onChange,
  options,
}: {
  legend: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; description?: string }[];
}) {
  return (
    <Field.Root>
      <Fieldset.Root render={<RadioGroup value={value} onValueChange={(v) => onChange(v as T)} />} className="m-0 flex flex-col gap-1 border-0 p-0">
        <Fieldset.Legend className="mb-1 text-[15px] font-semibold">{legend}</Fieldset.Legend>
        {options.map((o) => (
          <Field.Item key={o.value} className="py-1">
            <Field.Label className="flex cursor-pointer items-start gap-3 text-[15px]">
              <Radio.Root
                value={o.value}
                className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-muted bg-surface data-[checked]:border-accent"
              >
                <Radio.Indicator className="size-3 rounded-full bg-accent" />
              </Radio.Root>
              <span className="flex flex-col">
                {o.label}
                {o.description && <span className="text-sm text-muted">{o.description}</span>}
              </span>
            </Field.Label>
          </Field.Item>
        ))}
      </Fieldset.Root>
    </Field.Root>
  );
}

/** 状態の知らせ。エラーは role="alert"、結果（ok・warn）は role="status" で読み上げる。info は静的な説明なので読み上げ領域にしない */
export function Notice({ tone = "info", children, title }: { tone?: "info" | "ok" | "warn" | "error"; children: ReactNode; title?: string }) {
  const style = {
    info: "border-line bg-subtle text-fg",
    ok: "border-ok/40 bg-ok-bg text-fg",
    warn: "border-warn/40 bg-warn-bg text-fg",
    error: "border-danger/40 bg-danger-bg text-fg",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : tone === "info" ? undefined : "status"} className={cx("rounded-lg border px-4 py-3 text-[15px]", style)}>
      {title && <p className="m-0 font-semibold">{title}</p>}
      <div className="[&>p]:m-0">{children}</div>
    </div>
  );
}

export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof ApiError || error instanceof Error ? error.message : String(error);
  return <Notice tone="error">{message}</Notice>;
}

export function Card({ children, className, as: As = "section", labelledBy }: { children: ReactNode; className?: string; as?: "section" | "div"; labelledBy?: string }) {
  return (
    <As aria-labelledby={labelledBy} className={cx("rounded-xl border border-line bg-surface p-5 sm:p-6", className)}>
      {children}
    </As>
  );
}

/** 画面の見出し。ページを移ったら見出しにフォーカスを移し、スクリーンリーダーに新しい画面を知らせる */
export function PageTitle({ children, lead }: { children: ReactNode; lead?: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="mb-6 flex flex-col gap-2">
      <h1 ref={ref} tabIndex={-1} className="m-0 text-2xl font-bold tracking-tight outline-none sm:text-3xl">
        {children}
      </h1>
      {lead && <p className="m-0 text-muted">{lead}</p>}
    </div>
  );
}

export function Loading({ label = "読み込んでいます…" }: { label?: string }) {
  return (
    <p role="status" className="text-muted">
      {label}
    </p>
  );
}

/** 取り消せない操作の確認。Base UI の AlertDialog（フォーカスの閉じ込めと Esc、開いたボタンへのフォーカスの戻り） */
export function ConfirmButton({
  label,
  title,
  description,
  confirmLabel,
  onConfirm,
  variant = "danger",
  triggerVariant = "secondary",
}: {
  label: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<unknown> | void;
  variant?: Variant;
  triggerVariant?: Variant;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <AlertDialog.Root open={open} onOpenChange={(v) => !busy && (setOpen(v), setError(null))}>
      <AlertDialog.Trigger render={<Button variant={triggerVariant} />}>{label}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/50" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 w-[min(92vw,28rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-line bg-surface p-6 text-fg shadow-xl">
          <AlertDialog.Title className="m-0 text-lg font-bold">{title}</AlertDialog.Title>
          <AlertDialog.Description render={<div />} className="mt-2 text-[15px] text-muted [&>p]:m-0">
            {description}
          </AlertDialog.Description>
          {error ? (
            <div className="mt-3">
              <ErrorNotice error={error} />
            </div>
          ) : null}
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <AlertDialog.Close render={<Button variant="secondary" disabled={busy} />}>やめる</AlertDialog.Close>
            <Button
              variant={variant}
              busy={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await onConfirm();
                  setOpen(false);
                } catch (e) {
                  setError(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function Badge({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "ok" | "warn" | "danger" }) {
  const style = { info: "bg-subtle text-muted", ok: "bg-ok-bg text-ok", warn: "bg-warn-bg text-warn", danger: "bg-danger-bg text-danger" }[tone];
  return <span className={cx("inline-flex items-center rounded-full px-2.5 py-0.5 text-[13px] font-semibold", style)}>{children}</span>;
}

export function Link({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={href}
      className={cx("font-semibold text-accent underline underline-offset-4", className)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || !href.startsWith("/")) return;
        e.preventDefault();
        history.pushState(null, "", href);
        window.dispatchEvent(new PopStateEvent("popstate"));
        window.scrollTo(0, 0);
      }}
    >
      {children}
    </a>
  );
}

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) : "—";
