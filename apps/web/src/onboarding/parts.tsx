import { useState } from "react";
import { Button } from "../ui/kit.tsx";
import type { Summary } from "./types.ts";

export function SummaryList({ items }: { items: Summary }) {
  return (
    <dl className="m-0 flex flex-col gap-3 rounded-lg bg-subtle px-4 py-3 text-[15px]">
      {items.map((x) => (
        <div key={x.label}>
          <dt className="text-sm text-muted">{x.label}</dt>
          <dd className="m-0 break-words">{x.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** コピーして使う文。ホストの iframe ではクリップボードを使えないことがあるので、失敗したら全体を選択して手でコピーしてもらう */
export function CopyText({ label, text, rows }: { label: string; text: string; rows: number }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const [field, setField] = useState<HTMLTextAreaElement | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
        {label}
        <textarea
          ref={setField}
          readOnly
          rows={rows}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full resize-y rounded-lg border border-line bg-subtle px-3 py-2.5 text-sm font-normal break-all text-fg"
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setState("copied");
            } catch {
              field?.focus();
              field?.select();
              setState("manual");
            }
          }}
        >
          コピー
        </Button>
        <span role="status" className="text-sm text-muted">
          {state === "copied" ? "コピーしました" : state === "manual" ? "選択した文を、コピーしてください" : ""}
        </span>
      </div>
    </div>
  );
}
