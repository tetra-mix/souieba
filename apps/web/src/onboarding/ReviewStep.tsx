import { Button } from "../ui/kit.tsx";
import { SummaryList } from "./parts.tsx";
import type { StepProps } from "./types.ts";

/** 適用する内容の確認。ここで選ぶまでは、参加も共有も始まらない */
export function ReviewStep({ view, busy, answer }: StepProps) {
  const { step } = view;
  return (
    <div className="flex flex-col gap-5">
      {step.summary && <SummaryList items={step.summary} />}
      <Options view={view} busy={busy} answer={answer} />
    </div>
  );
}

/** 押すとすぐ進む選択肢。先頭をいちばん目立たせる */
export function Options({ view, busy, answer }: StepProps) {
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {view.step.options.map((o, i) => (
        <li key={o.id} className="flex flex-col gap-1">
          <Button variant={i === 0 ? "primary" : "secondary"} disabled={busy} aria-describedby={o.description ? `opt-${o.id}` : undefined} onClick={() => void answer(o.id)}>
            {o.label}
          </Button>
          {o.description && (
            <span id={`opt-${o.id}`} className="text-sm text-muted">
              {o.description}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
