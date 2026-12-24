import { useState } from "react";
import { Button, RadioGroupField, TextField } from "../ui/kit.tsx";
import type { StepProps } from "./types.ts";

/** 1つを選ぶ画面。自由入力（グループの名前・追加の除外）があれば、選択肢の下に出す */
export function ChoiceStep({ view, busy, answer }: StepProps) {
  const { step } = view;
  const [choice, setChoice] = useState("");
  const [custom, setCustom] = useState<string | null>(null);
  const input = step.customInput;
  // 名前は、選んだ種類に合わせた候補を入れておく。書き換えたら、選び直しても残す
  const value = custom ?? input?.defaults?.[choice] ?? "";
  const showInput = input && (!input.defaults || choice);
  return (
    // <form> にしない。ホストの iframe が allow-forms を付けていないと、送信のイベントごと止められる
    <div className="flex flex-col gap-5">
      <RadioGroupField legend="1つ選んでください" value={choice} onChange={setChoice} options={step.options.map((o) => ({ value: o.id, label: o.label, description: o.description }))} />
      {showInput && (
        <TextField
          label={input.label}
          placeholder={input.placeholder}
          maxLength={input.maxLength}
          value={value}
          onChange={(e) => setCustom(e.currentTarget.value)}
          {...(input.defaults ? {} : { render: <textarea rows={2} className="resize-y py-2" />, description: "複数あれば、改行で区切ってください。" })}
        />
      )}
      <Button busy={busy} disabled={!choice} className="self-start" onClick={() => void answer(choice, input ? value.trim() || undefined : undefined)}>
        次へ
      </Button>
    </div>
  );
}
