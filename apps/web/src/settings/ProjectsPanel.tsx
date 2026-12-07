import { useEffect, useState } from "react";
import { Button, Card, ConfirmButton, ErrorNotice, Notice, formatDate } from "../ui/kit.tsx";
import { useAction, useSettings } from "./context.tsx";
import { ScopeEditor } from "./ScopeEditor.tsx";
import { NameForm, StatusBadge } from "./shared.tsx";
import type { SaveResult, Snapshot } from "./types.ts";

export function ProjectsPanel() {
  const { t, snap } = useSettings();
  return (
    <div className="flex flex-col gap-6">
      {snap.projects.length === 0 && (
        <Notice>
          <p>まだプロジェクトがありません。AI との会話で「この会話を〇〇プロジェクトにして」と頼むか、ここで作ってください。</p>
        </Notice>
      )}
      {snap.projects.map((p) => (
        <ProjectCard key={p.projectId} project={p} />
      ))}
      <Card labelledBy="new-project-h">
        <h3 id="new-project-h" className="m-0 mb-3 text-base font-bold">
          プロジェクトを作る
        </h3>
        <NameForm label="名前" submitLabel="作る" onSubmit={(name) => t.call("souieba_app_project", { action: "create", name })} />
      </Card>
    </div>
  );
}

function ProjectCard({ project }: { project: Snapshot["projects"][number] }) {
  const { t, snap, refresh } = useSettings();
  const threads = snap.threads.filter((x) => x.projectId === project.projectId);
  const [renaming, setRenaming] = useState(false);
  const headingId = `prj-${project.projectId}`;
  return (
    <Card labelledBy={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={headingId} className="m-0 text-lg font-bold">
          {project.name}
        </h3>
        <StatusBadge view={project.settings} />
      </div>
      <div className="mt-4">
        <ScopeEditor view={project.settings} />
      </div>

      {threads.length > 0 && (
        <section aria-label={`${project.name} の会話`} className="mt-6 border-t border-line pt-4">
          <h4 className="m-0 mb-2 text-base font-bold">このプロジェクトの会話</h4>
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {threads.map((th) => (
              <ThreadItem key={th.bindingId} thread={th} project={project} />
            ))}
          </ul>
        </section>
      )}

      <div className="mt-6 flex flex-wrap items-end gap-3 border-t border-line pt-4">
        {renaming ? (
          <NameForm
            label="新しい名前"
            submitLabel="変更"
            initial={project.name}
            onSubmit={(name) => t.call("souieba_app_project", { action: "rename", projectId: project.projectId, name }).then(() => setRenaming(false))}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <>
            <Button variant="secondary" onClick={() => setRenaming(true)}>
              名前を変える
            </Button>
            <ConfirmButton
              label="削除"
              title={`「${project.name}」を削除しますか`}
              description="このプロジェクトの共有設定と会話の紐づけが消え、以後の近況は共有されません。送った近況は期限まで残ります（「送った近況」から撤回できます）。"
              confirmLabel="削除する"
              onConfirm={() => t.call("souieba_app_project", { action: "delete", projectId: project.projectId }).then(refresh)}
            />
          </>
        )}
      </div>
    </Card>
  );
}

function ThreadItem({ thread, project }: { thread: Snapshot["threads"][number]; project: Snapshot["projects"][number] }) {
  const { t, snap, refresh } = useSettings();
  const inherited = thread.settings.inheritedFromProject;
  const [custom, setCustom] = useState(!inherited);
  const [reset, setReset] = useState<{ pendingId: string; summary: string } | null>(null);
  const { busy, error, run } = useAction();
  // ほかの画面で会話の設定を消した・作ったときは、表示もそれに合わせる
  useEffect(() => setCustom(!inherited), [inherited]);
  const resetPending = reset && snap.pending.some((p) => p.pendingId === reset.pendingId) ? reset : null;
  return (
    <li className="rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 font-semibold">{thread.label}</p>
        <span className="text-sm text-muted">最後に使用 {formatDate(thread.lastUsedAt)}</span>
      </div>
      {inherited && !custom ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="m-0 text-[15px] text-muted">プロジェクトの設定を使っています。</p>
          <Button variant="secondary" onClick={() => setCustom(true)}>
            この会話だけ変える
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          {/* Project の設定から始めるときは、Project の設定が変わったら出発点も作り直す */}
          <ScopeEditor
            key={inherited ? `project-${project.settings.revision}` : "thread"}
            view={thread.settings}
            initialRules={inherited ? project.settings.rules : undefined}
          />
          {thread.settings.saved && (
            <div className="flex flex-col gap-2">
              <div>
                <Button
                  variant="ghost"
                  busy={busy}
                  onClick={() =>
                    run(() =>
                      t.call<SaveResult>("souieba_app_save_settings", {
                        scope: { type: "thread", id: thread.bindingId },
                        rules: null,
                        baseRevision: thread.settings.revision,
                      }),
                    ).then((r) => {
                      if (!r) return;
                      // 戻すと共有が広がるときは確認待ちになる（上の「確認待ち」で確定する）
                      if (r.applied) setCustom(false);
                      else setReset({ pendingId: r.pendingId, summary: r.summary });
                    })
                  }
                >
                  プロジェクトの設定に戻す
                </Button>
              </div>
              {resetPending && (
                <Notice tone="warn" title="共有が広がるので、確認待ちにしました">
                  <p>{resetPending.summary}。画面の上の「確認待ち」で確定してください。</p>
                </Notice>
              )}
            </div>
          )}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-3">
        <ConfirmButton
          label="紐づけを外す"
          title={`「${thread.label}」の紐づけを外しますか`}
          description="この会話からは近況を送れなくなります。もう一度使うには、AI に紐づけを頼んでください。"
          confirmLabel="外す"
          onConfirm={() => t.call("souieba_app_project", { action: "unbind", bindingId: thread.bindingId }).then(refresh)}
        />
      </div>
      <ErrorNotice error={error} />
    </li>
  );
}
