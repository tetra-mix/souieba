import { Notice } from "../ui/kit.tsx";
import { CopyText } from "./parts.tsx";
import { Options } from "./ReviewStep.tsx";
import type { StepProps } from "./types.ts";

/** 共有の設定が済んだあと、この AI に永続指示を覚えてもらう画面 */
export function PersistenceStep(props: StepProps) {
  const { view } = props;
  return (
    <div className="flex flex-col gap-5">
      <Notice tone="ok">共有設定は完了しています。</Notice>
      {view.inviteUrl && <InviteLink url={view.inviteUrl} />}
      <Options {...props} />
      {view.persistence && (
        <details className="rounded-lg border border-line px-4 py-2">
          <summary className="min-h-11 cursor-pointer py-2 text-[15px] font-semibold">覚えてもらう内容を見る</summary>
          <p className="mt-1 mb-2 text-sm whitespace-pre-wrap">{view.persistence.instruction}</p>
        </details>
      )}
    </div>
  );
}

export function InviteLink({ url }: { url: string }) {
  return (
    <div className="flex flex-col gap-1">
      <CopyText label="招待リンク" text={url} rows={2} />
      <p className="m-0 text-sm text-muted">共有したい人に渡してください。7日間、10回まで使えます。知らない人には渡さないでください。</p>
    </div>
  );
}
