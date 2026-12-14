/**
 * 管理画面（/admin）。管理者（SOUIEBA_ADMIN_ACCOUNT_IDS）だけが使える。
 *  - 概要: 人数（アクティブを含む）・近況・届いた数・断った数・ツールの失敗
 *  - 近況: 「改善に協力する」がオンの人の記録。1件を開くと本文の全体（開いたことはサーバの監査に残る）
 *  - 改善要求: MCP から届いた要求。状態とメモを変える
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { Badge, Button, Card, ErrorNotice, Loading, Notice, PageTitle, formatDate } from "../ui/kit.tsx";

type Tab = "overview" | "records" | "feedback";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "概要" },
  { id: "records", label: "近況" },
  { id: "feedback", label: "改善要求" },
];

export function Admin() {
  const [tab, setTab] = useState<Tab>("overview");
  const [openRecord, setOpenRecord] = useState<string | null>(null);

  return (
    <>
      <PageTitle lead="近況の本文を開くと、開いたことが記録に残ります。">管理画面</PageTitle>
      <div role="tablist" aria-label="管理画面" className="mb-6 flex gap-2 border-b border-line">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-11 cursor-pointer border-b-2 px-4 text-[15px] font-semibold ${tab === t.id ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === "overview" && <Overview />}
        {tab === "records" && <Records openId={openRecord} setOpenId={setOpenRecord} />}
        {tab === "feedback" && (
          <FeedbackList
            openRecord={(id) => {
              setOpenRecord(id);
              setTab("records");
            }}
          />
        )}
      </div>
    </>
  );
}

// ---- 概要 ----

type OverviewData = {
  days: number;
  accounts: number;
  activeAccounts: number;
  newAccounts: number;
  connectedAccounts: number;
  improvementOptIn: number;
  contexts: number;
  rejectedContexts: number;
  deliveries: number;
  told: number;
  newFeedback: number;
  daily: { day: string; active: number; contexts: number; rejected: number }[];
  toolErrors: { tool: string; code: string; count: number }[];
};

function Overview() {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setData(null);
    api<OverviewData>("GET", `/api/admin/overview?days=${days}`).then(setData, setError);
  }, [days]);
  if (error) return <ErrorNotice error={error} />;
  if (!data) return <Loading />;
  const tiles: { label: string; value: number; note?: string }[] = [
    { label: "利用者", value: data.accounts, note: `うち ${data.days} 日の新規 ${data.newAccounts}` },
    { label: "アクティブ", value: data.activeAccounts, note: `${data.days} 日に使った人` },
    { label: "AI をつないだ人", value: data.connectedAccounts },
    { label: "改善に協力", value: data.improvementOptIn },
    { label: "近況", value: data.contexts, note: `${data.days} 日` },
    { label: "断った近況", value: data.rejectedContexts, note: `${data.days} 日` },
    { label: "届けた・伝わった", value: data.deliveries, note: `うち伝わった ${data.told}` },
    { label: "新しい改善要求", value: data.newFeedback },
  ];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-2">
        <label htmlFor="days" className="text-[15px] font-semibold">
          期間
        </label>
        <select id="days" value={days} onChange={(e) => setDays(Number(e.currentTarget.value))} className="min-h-11 rounded-lg border border-line bg-surface px-3">
          <option value={7}>7 日</option>
          <option value={30}>30 日</option>
          <option value={90}>90 日</option>
        </select>
      </div>
      <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4">
        {tiles.map((t) => (
          <li key={t.label} className="rounded-lg border border-line bg-surface px-4 py-3">
            <p className="m-0 text-sm text-muted">{t.label}</p>
            <p className="m-0 text-2xl font-bold tabular-nums">{t.value}</p>
            {t.note && <p className="m-0 text-xs text-muted">{t.note}</p>}
          </li>
        ))}
      </ul>
      <Card labelledBy="daily-h">
        <h2 id="daily-h" className="m-0 mb-3 text-lg font-bold">
          日ごとの利用と近況
        </h2>
        <Table head={["日付", "アクティブ", "近況", "断った"]} rows={[...data.daily].reverse().map((d) => [d.day, d.active, d.contexts, d.rejected])} numeric={[1, 2, 3]} />
        <p className="mt-3 mb-0 text-sm text-muted">アクティブは、AI（MCP）か Web 画面で認証が通った人の数です（日付は UTC）。</p>
      </Card>
      <Card labelledBy="errors-h">
        <h2 id="errors-h" className="m-0 mb-3 text-lg font-bold">
          ツールの失敗
        </h2>
        {data.toolErrors.length === 0 ? (
          <p className="m-0 text-[15px] text-muted">この期間の失敗はありません。</p>
        ) : (
          <Table head={["ツール", "エラー", "回数"]} rows={data.toolErrors.map((e) => [e.tool, e.code, e.count])} numeric={[2]} />
        )}
        <p className="mt-3 mb-0 text-sm text-muted">詳しいログは Cloudflare の Workers Logs で、msg が tool の行を探します。</p>
      </Card>
    </div>
  );
}

// ---- 近況 ----

type RecordRow = {
  recordId: string;
  createdAt: string;
  author: string;
  clientName: string;
  classification: string;
  sensitivity: string;
  outcome: "shared" | "not_shared" | "rejected";
  reason: string | null;
  recipients: number;
  preview: string | null;
};
type RecordDetail = Omit<RecordRow, "preview"> & { contextId: string | null; body: string | null; deliveries: Record<string, number> };

const OUTCOME: Record<RecordRow["outcome"], { label: string; tone: "ok" | "info" | "danger" }> = {
  shared: { label: "届けた", tone: "ok" },
  not_shared: { label: "届けなかった", tone: "info" },
  rejected: { label: "断った", tone: "danger" },
};

/** 理由のコードを読める言葉にする */
function reasonLabel(code: string): string {
  if (code.startsWith("secret:")) return `秘密・個人情報（${code.slice(7)}）`;
  if (code.startsWith("instruction:")) return `指示に見える（${code.slice(12)}）`;
  return (
    {
      auto_share_off: "自動共有がオフ",
      no_recipients: "届く人がいない",
      content_not_allowed: "分類が許可されていない",
      url: "URL",
      markup: "記号・タグ",
      too_long: "長すぎる",
      too_short: "短すぎる",
      invisible_or_control_chars: "見えない文字",
    }[code] ?? code
  );
}
const reasons = (r: string | null) => (r ? r.split(",").map(reasonLabel).join("、") : "");

function Records({ openId, setOpenId }: { openId: string | null; setOpenId: (id: string | null) => void }) {
  const [filter, setFilter] = useState({ outcome: "", client: "", reason: "", q: "" });
  const [rows, setRows] = useState<RecordRow[] | null>(null);
  const [clients, setClients] = useState<string[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    async (before?: string) => {
      setError(null);
      const qs = new URLSearchParams(Object.entries({ ...filter, ...(before ? { before } : {}) }).filter(([, v]) => v));
      try {
        const r = await api<{ records: RecordRow[]; nextBefore: string | null; clients: string[] }>("GET", `/api/admin/records?${qs}`);
        setRows((prev) => (before && prev ? [...prev, ...r.records] : r.records));
        setNext(r.nextBefore);
        setClients(r.clients);
      } catch (e) {
        setError(e);
      }
    },
    [filter],
  );
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex flex-col gap-4">
      {openId && <RecordPanel id={openId} close={() => setOpenId(null)} />}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setFilter({ outcome: String(f.get("outcome")), client: String(f.get("client")), reason: String(f.get("reason")).trim(), q: String(f.get("q")).trim() });
        }}
      >
        <Select name="outcome" label="結果" defaultValue={filter.outcome} options={[["", "すべて"], ["rejected", "断った"], ["not_shared", "届けなかった"], ["shared", "届けた"]]} />
        <Select name="client" label="AI" defaultValue={filter.client} options={[["", "すべて"], ...clients.map((c) => [c, c] as [string, string])]} />
        <Input name="reason" label="理由のコード" defaultValue={filter.reason} placeholder="instruction など" />
        <Input name="q" label="本文の言葉" defaultValue={filter.q} placeholder="卒論 など" />
        <Button type="submit" variant="secondary">
          絞り込む
        </Button>
      </form>
      <ErrorNotice error={error} />
      {!rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Notice>記録はありません。「改善に協力する」がオンの人の近況だけが記録されます。</Notice>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-subtle text-left">
              <tr>
                {["日時", "書いた人", "AI", "結果", "理由", "届けた", "本文"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 font-semibold whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.recordId} className="border-t border-line align-top">
                  <td className="px-3 py-2 whitespace-nowrap">{formatDate(r.createdAt)}</td>
                  <td className="px-3 py-2 font-mono text-xs">{r.author}</td>
                  <td className="px-3 py-2">{r.clientName}</td>
                  <td className="px-3 py-2">
                    <Badge tone={OUTCOME[r.outcome].tone}>{OUTCOME[r.outcome].label}</Badge>
                  </td>
                  <td className="px-3 py-2 text-muted">{reasons(r.reason)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.recipients}</td>
                  <td className="px-3 py-2">
                    <button type="button" className="cursor-pointer text-left text-accent underline-offset-4 hover:underline" onClick={() => setOpenId(r.recordId)}>
                      {r.preview ?? "（本文は残していません）"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && (
        <div>
          <Button variant="secondary" onClick={() => load(next)}>
            もっと見る
          </Button>
        </div>
      )}
    </div>
  );
}

function RecordPanel({ id, close }: { id: string; close: () => void }) {
  const [r, setR] = useState<RecordDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [who, setWho] = useState<{ displayName: string; handle: string | null } | null>(null);
  useEffect(() => {
    setR(null);
    setWho(null);
    api<RecordDetail>("GET", `/api/admin/records/${encodeURIComponent(id)}`).then(setR, setError);
  }, [id]);
  return (
    <Card labelledBy="record-h">
      <div className="flex items-start justify-between gap-3">
        <h2 id="record-h" className="m-0 text-lg font-bold">
          記録の詳細
        </h2>
        <Button variant="ghost" onClick={close}>
          閉じる
        </Button>
      </div>
      <ErrorNotice error={error} />
      {!r ? (
        !error && <Loading />
      ) : (
        <div className="mt-3 flex flex-col gap-3 text-[15px]">
          <p className="m-0 rounded-lg border border-line bg-subtle px-4 py-3 whitespace-pre-wrap">{r.body ?? "（秘密・個人情報らしき文字列で断ったため、本文は残していません）"}</p>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">日時</dt>
            <dd className="m-0">{formatDate(r.createdAt)}</dd>
            <dt className="text-muted">書いた人</dt>
            <dd className="m-0">
              <span className="font-mono">{r.author}</span>
              {who && ` → ${who.displayName}${who.handle ? `（@${who.handle}）` : ""}`}
            </dd>
            <dt className="text-muted">AI</dt>
            <dd className="m-0">{r.clientName}</dd>
            <dt className="text-muted">分類</dt>
            <dd className="m-0">
              {r.classification}
              {r.sensitivity === "sensitive" && "（慎重に扱う）"}
            </dd>
            <dt className="text-muted">結果</dt>
            <dd className="m-0">
              {OUTCOME[r.outcome].label}
              {r.reason && `（${reasons(r.reason)}）`}
            </dd>
            <dt className="text-muted">届けた人数</dt>
            <dd className="m-0">
              {r.recipients}
              {Object.keys(r.deliveries).length > 0 && `（伝わった ${r.deliveries.told ?? 0}・待ち ${r.deliveries.pending ?? 0}・取りやめ ${(r.deliveries.skipped ?? 0) + (r.deliveries.revoked ?? 0)}）`}
            </dd>
          </dl>
          {!who && (
            <div>
              <Button
                variant="secondary"
                onClick={async () => {
                  const reason = window.prompt("誰の記録かを確かめる理由を書いてください（記録に残ります）");
                  if (!reason?.trim()) return;
                  try {
                    setWho(await api("POST", `/api/admin/records/${encodeURIComponent(id)}/reveal`, { reason }));
                  } catch (e) {
                    setError(e);
                  }
                }}
              >
                誰の記録かを確かめる
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ---- 改善要求 ----

type FeedbackRow = {
  feedbackId: string;
  createdAt: string;
  author: string;
  kind: string;
  kindLabel: string;
  text: string;
  contextId: string | null;
  toolName: string | null;
  errorCode: string | null;
  clientName: string;
  version: string;
  status: "new" | "in_progress" | "done" | "wontfix";
  statusLabel: string;
  adminNote: string | null;
  recordId: string | null;
};

const STATUS_OPTIONS: [FeedbackRow["status"], string][] = [
  ["new", "新規"],
  ["in_progress", "対応中"],
  ["done", "対応済み"],
  ["wontfix", "見送り"],
];

function FeedbackList({ openRecord }: { openRecord: (recordId: string) => void }) {
  const [status, setStatus] = useState("new");
  const [kind, setKind] = useState("");
  const [rows, setRows] = useState<FeedbackRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    setRows(null);
    const qs = new URLSearchParams(Object.entries({ status, kind }).filter(([, v]) => v));
    api<{ feedback: FeedbackRow[] }>("GET", `/api/admin/feedback?${qs}`).then((r) => setRows(r.feedback), setError);
  }, [status, kind]);
  useEffect(load, [load]);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Select label="状態" value={status} onChange={setStatus} options={[["", "すべて"], ...STATUS_OPTIONS]} />
        <Select
          label="種類"
          value={kind}
          onChange={setKind}
          options={[
            ["", "すべて"],
            ["bug", "不具合"],
            ["request", "要望"],
            ["confusing", "分かりにくい"],
            ["other", "その他"],
          ]}
        />
      </div>
      <ErrorNotice error={error} />
      {!rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Notice>この条件の改善要求はありません。</Notice>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {rows.map((f) => (
            <li key={f.feedbackId}>
              <FeedbackItem f={f} openRecord={openRecord} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FeedbackItem({ f, openRecord }: { f: FeedbackRow; openRecord: (recordId: string) => void }) {
  const [status, setStatus] = useState(f.status);
  const [note, setNote] = useState(f.adminNote ?? "");
  // 最後に保存した値（変えたかどうかの比べ先）
  const [base, setBase] = useState({ status: f.status, note: f.adminNote ?? "" });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const changed = status !== base.status || note !== base.note;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={f.kind === "bug" ? "danger" : "info"}>{f.kindLabel}</Badge>
        <span className="text-muted">
          {formatDate(f.createdAt)}・<span className="font-mono">{f.author}</span>・{f.clientName}・v{f.version}
        </span>
      </div>
      <p className="my-3 text-[15px] whitespace-pre-wrap">{f.text}</p>
      {(f.toolName || f.errorCode || f.recordId) && (
        <p className="mt-0 mb-3 text-sm text-muted">
          {f.toolName && <>ツール {f.toolName} </>}
          {f.errorCode && <>エラー {f.errorCode} </>}
          {f.recordId && (
            <button type="button" className="cursor-pointer text-accent underline-offset-4 hover:underline" onClick={() => openRecord(f.recordId!)}>
              関係する近況を開く
            </button>
          )}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <Select
          label="状態"
          value={status}
          onChange={(v) => {
            setStatus(v as FeedbackRow["status"]);
            setSaved(false);
          }}
          options={STATUS_OPTIONS}
        />
        <label className="flex min-w-60 flex-1 flex-col gap-1.5 text-[15px] font-semibold">
          メモ（本人には見えません）
          <input
            value={note}
            maxLength={2000}
            onChange={(e) => {
              setNote(e.currentTarget.value);
              setSaved(false);
            }}
            className="min-h-11 rounded-lg border border-line bg-surface px-3 font-normal"
          />
        </label>
        <Button
          busy={busy}
          disabled={!changed}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await api("PATCH", `/api/admin/feedback/${encodeURIComponent(f.feedbackId)}`, { status, adminNote: note });
              setBase({ status, note });
              setSaved(true);
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          保存
        </Button>
      </div>
      <ErrorNotice error={error} />
      {saved && (
        <p role="status" className="mt-2 mb-0 text-sm text-ok">
          保存しました。
        </p>
      )}
    </Card>
  );
}

// ---- 小さな部品 ----

function Table({ head, rows, numeric = [] }: { head: string[]; rows: (string | number)[][]; numeric?: number[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead className="text-left">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`border-b border-line px-3 py-2 font-semibold ${numeric.includes(i) ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.join("\u0000")} className="border-b border-line last:border-0">
              {r.map((c, i) => (
                <td key={i} className={`px-3 py-1.5 ${numeric.includes(i) ? "text-right tabular-nums" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Select({
  label,
  options,
  name,
  defaultValue,
  value,
  onChange,
}: {
  label: string;
  options: [string, string][];
  name?: string;
  defaultValue?: string;
  value?: string;
  onChange?: (v: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
      {label}
      <select
        name={name}
        defaultValue={defaultValue}
        value={value}
        onChange={onChange ? (e) => onChange(e.currentTarget.value) : undefined}
        className="min-h-11 rounded-lg border border-line bg-surface px-3 font-normal"
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function Input({ label, name, defaultValue, placeholder }: { label: string; name: string; defaultValue?: string; placeholder?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
      {label}
      <input name={name} defaultValue={defaultValue} placeholder={placeholder} maxLength={200} className="min-h-11 rounded-lg border border-line bg-surface px-3 font-normal placeholder:text-muted" />
    </label>
  );
}
