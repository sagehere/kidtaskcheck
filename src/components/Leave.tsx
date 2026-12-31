import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { Child } from "../types/api";
import { Field } from "./UI";

function request<T>(data: object) {
  return api<T>("/tasks/leave", { method: "POST", body: JSON.stringify(data) });
}

export function Leave({ kids, refresh }: { kids: Child[]; refresh: () => Promise<unknown> }) {
  const [childId, setChildId] = useState(kids[0]?.id || "");
  const [calendar, setCalendar] = useState<{ today: string; dates: string[] }>();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [revoke, setRevoke] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!kids.length) {
      setChildId("");
      return;
    }
    if (!kids.some((kid) => kid.id === childId)) {
      setChildId(kids[0].id);
    }
  }, [kids, childId]);

  useEffect(() => {
    let active = true;
    setCalendar(undefined);
    setError("");
    if (childId) {
      request<{ today: string; dates: string[] }>({ childId })
        .then((data) => {
          if (!active) return;
          setCalendar(data);
          setStart((prev) => (prev && prev >= data.today ? prev : data.today));
          setEnd((prev) => (prev && prev >= data.today ? prev : data.today));
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "加载请假记录失败");
        });
    }
    return () => {
      active = false;
    };
  }, [childId, version]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!calendar || !childId || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await request<{ changes?: string[]; resume?: string; dates?: string[] }>({
        childId,
        start: start || calendar.today,
        end: end || start || calendar.today,
        revoke
      });
      setVersion((n) => n + 1);
      setMessage(revoke
        ? `已撤销 ${result.changes?.length || 0} 天请假`
        : `请假已生效（共 ${result.changes?.length || 0} 天${result.resume ? `，${result.resume} 起恢复` : ""}）`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "请假操作失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack compact" onSubmit={submit}>
      <fieldset className="stack compact" disabled={busy}>
        <Field label="孩子">
          <select value={childId} onChange={(e) => { setChildId(e.target.value); setMessage(""); setError(""); }}>
            {kids.map((k) => <option key={k.id} value={k.id}>{k.display_name}</option>)}
          </select>
        </Field>
        {calendar && (
          <>
            <small className="muted">当前已请假：{calendar.dates.join("、") || "无"}</small>
            <div className="split">
              <Field label="开始日期">
                <input required type="date" name="start" min={calendar.today} value={start} onChange={(e) => { setStart(e.target.value); if (end && e.target.value > end) setEnd(e.target.value); }} />
              </Field>
              <Field label="结束日期">
                <input required type="date" name="end" min={start || calendar.today} value={end} onChange={(e) => setEnd(e.target.value)} />
              </Field>
            </div>
            <label className="toggle">
              <input type="checkbox" name="revoke" checked={revoke} onChange={(e) => setRevoke(e.target.checked)} />
              <span>撤销所选日期的请假</span>
            </label>
            <small className="muted">请假期间自动豁免当日必做要求并暂停提交，已有提交仍可正常审核计分。</small>
            <button className="primary" type="submit">{revoke ? "撤销请假" : "保存请假"}</button>
          </>
        )}
      </fieldset>
      {error && <div className="error" role="alert">{error}</div>}
      {message && <p role="status">{message}</p>}
    </form>
  );
}
