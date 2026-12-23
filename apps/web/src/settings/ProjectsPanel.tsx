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
          <p>まだプロジェクトがありません。ここで作るか、AI に「Souieba に〇〇プロジェクトを作って」と頼んでください。最初に作ったプロジェクトが、近況の既定の送り先になります。</p>
        </Notice>
      )}
      {snap.projects.map((p) => (
        <ProjectCard key={p.projectId} project={p} />
      ))}
      <Card labelledBy="new-project-h">
        <h3 id="new-project-h" className="m-0 mb-3 text-base font-bold">
          プロジェクトを作る
        </h3>
        <NameForm label="名前" submitLabel="作る" onSubmit={(name) => t.call("souieba_project_manage", { action: "create", name })} />
      </Card>
    </div>
  );
}

function ProjectCard({ project }: { project: Snapshot["projects"][number] }) {
  const { t, snap, refresh } = useSettings();
  const threads = snap.threads.filter((x) => x.projectId === project.projectId);
  const [renaming, setRenaming] = useState(false);
  const headingId = `prj-${project.projectId}`;
  const isDefault = snap.defaultProjectId === project.projectId;
  return (
    <Card labelledBy={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={headingId} className="m-0 flex flex-wrap items-center gap-2 text-lg font-bold">
          {project.name}
          {isDefault && <span className="rounded-full border border-line px-2 py-0.5 text-xs font-normal">既定の送り先</span>}
        </h3>
        <StatusBadge view={project.settings} />
      </div>
      {isDefault && <p className="m-0 mt-2 text-sm text-muted">AI が送り先を指定しない近況は、このプロジェクトに入ります。新しい会話でも同じです。</p>}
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
            onSubmit={(name) => t.call("souieba_project_manage", { action: "rename", projectId: project.projectId, name }).then(() => setRenaming(false))}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <>
            <Button variant="secondary" onClick={() => setRenaming(true)}>
              名前を変える
            </Button>
            {!isDefault && (
              <Button variant="secondary" onClick={() => t.call("souieba_project_manage", { action: "set_default", projectId: project.projectId }).then(refresh)}>
                既定の送り先にする
              </Button>
            )}
            <ConfirmButton
              label="削除"
              title={`「${project.name}」を削除しますか`}
              description="このプロジェクトの共有設定と会話の紐づけが消え、以後の近況は共有されません。送った近況は期限まで残ります（「送った近況」から撤回できます）。"
              confirmLabel="削除する"
              onConfirm={() => t.call("souieba_project_manage", { action: "delete", projectId: project.projectId }).then(refresh)}
            />
          </>
        )}
      </div>
    </Card>
  );
}

function ThreadItem({ thread, project }: { thread: Snapshot["threads"][number]; project: Snapshot["projects"][number] }) {
  const { t, refresh } = useSettings();
  const inherited = thread.settings.inheritedFromProject;
  const [custom, setCustom] = useState(!inherited);
  const { busy, error, run } = useAction();
  // ほかの画面で会話の設定を消した・作ったときは、表示もそれに合わせる
  useEffect(() => setCustom(!inherited), [inherited]);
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
                      t.call<SaveResult>("souieba_policy_set", {
                        scope: { type: "thread", id: thread.bindingId },
                        rules: null,
                        baseRevision: thread.settings.revision,
                      }),
                    ).then((r) => r && setCustom(false))
                  }
                >
                  プロジェクトの設定に戻す
                </Button>
              </div>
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
          onConfirm={() => t.call("souieba_project_manage", { action: "unbind", bindingId: thread.bindingId }).then(refresh)}
        />
      </div>
      <ErrorNotice error={error} />
    </li>
  );
}
