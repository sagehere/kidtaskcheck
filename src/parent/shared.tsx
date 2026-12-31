import { ReactNode } from "react";
import { Plus } from "lucide-react";
import { Child } from "../types/api";
import { Field } from "../components/UI";

export type CompletionStandard = { label: string; points: number };

export function parseCompletionStandards(item: any): CompletionStandard[] {
  if (Array.isArray(item?.completionStandards)) return item.completionStandards;
  try {
    return JSON.parse(item?.completion_standards_json || "[]");
  } catch {
    return [];
  }
}

export function cleanCompletionStandards(rows: CompletionStandard[]) {
  return rows
    .map((row) => ({ label: String(row.label || "").trim(), points: Math.max(0, Number(row.points || 0)) }))
    .filter((row) => row.label);
}

export type SubmissionDeadline = { weekday?: number; day?: number; time?: string; at?: string };

export function parseSubmissionDeadline(item: any): SubmissionDeadline | null {
  if (item?.submissionDeadline && typeof item.submissionDeadline === "object") return item.submissionDeadline;
  try {
    return JSON.parse(item?.submission_deadline_json || "null");
  } catch {
    return null;
  }
}

export function defaultSubmissionDeadline(period: string): SubmissionDeadline {
  if (period === "daily") return { time: "23:59" };
  if (period === "weekly") return { weekday: 7, time: "23:59" };
  if (period === "monthly") return { day: 31, time: "23:59" };
  return { at: "" };
}

export function SubmissionDeadlineFields({
  period,
  value,
  onChange
}: {
  period: string;
  value: SubmissionDeadline;
  onChange: (value: SubmissionDeadline) => void;
}) {
  if (period === "daily") {
    return (
      <Field label="截止时刻">
        <input required type="time" value={value.time || ""} onChange={(e) => onChange({ time: e.target.value })} />
      </Field>
    );
  }
  if (period === "weekly") {
    return (
      <div className="grid two compact-fields">
        <Field label="截止星期">
          <select value={value.weekday ?? 7} onChange={(e) => onChange({ ...value, weekday: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5, 6, 7].map((day) => (
              <option key={day} value={day}>周{["一", "二", "三", "四", "五", "六", "日"][day - 1]}</option>
            ))}
          </select>
        </Field>
        <Field label="截止时刻">
          <input required type="time" value={value.time || ""} onChange={(e) => onChange({ ...value, time: e.target.value })} />
        </Field>
      </div>
    );
  }
  if (period === "monthly") {
    return (
      <div className="grid two compact-fields">
        <Field label="截止日期">
          <input required type="number" min="1" max="31" value={value.day ?? 31} onChange={(e) => onChange({ ...value, day: Number(e.target.value) })} />
        </Field>
        <Field label="截止时刻">
          <input required type="time" value={value.time || ""} onChange={(e) => onChange({ ...value, time: e.target.value })} />
        </Field>
      </div>
    );
  }
  return (
    <Field label="截止日期和时间">
      <input required type="datetime-local" value={value.at || ""} onChange={(e) => onChange({ at: e.target.value })} />
    </Field>
  );
}

export function CompletionStandardsEditor({
  value,
  onChange
}: {
  value: CompletionStandard[];
  onChange: (value: CompletionStandard[]) => void;
}) {
  const rows = value.length ? value : [{ label: "完成", points: 0 }];
  function updateRow(index: number, patch: Partial<CompletionStandard>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }
  return (
    <div className="stack">
      {rows.map((row, index) => (
        <div className="grid two compact-fields" key={index}>
          <Field label="标准">
            <input required value={row.label} onChange={(e) => updateRow(index, { label: e.target.value })} />
          </Field>
          <Field label="分值">
            <input type="number" min="0" value={row.points} onChange={(e) => updateRow(index, { points: Number(e.target.value) })} />
          </Field>
        </div>
      ))}
      <div className="actions">
        <button type="button" className="secondary" onClick={() => onChange([...rows, { label: "", points: 0 }])}>
          <Plus size={16} />添加标准
        </button>
        {rows.length > 1 && (
          <button type="button" className="secondary" onClick={() => onChange(rows.slice(0, -1))}>
            删除最后一项
          </button>
        )}
      </div>
    </div>
  );
}

export function ChildPicker({
  children,
  value,
  onChange
}: {
  children: Child[];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <fieldset className="picker">
      <legend>适用孩子</legend>
      {children.map((child) => (
        <label key={child.id}>
          <input
            type="checkbox"
            checked={value.includes(child.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, child.id] : value.filter((id) => id !== child.id))}
          />
          {child.display_name}
        </label>
      ))}
    </fieldset>
  );
}

export function FormPanel({
  title,
  icon,
  children,
  onSubmit,
  submitLabel = "保存"
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
  onSubmit: () => void;
  submitLabel?: string;
}) {
  return (
    <section className="panel">
      <div className="panel-title">{icon}<h2>{title}</h2></div>
      <form className="stack compact" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
        {children}
        <button className="primary"><Plus size={18} />{submitLabel}</button>
      </form>
    </section>
  );
}
