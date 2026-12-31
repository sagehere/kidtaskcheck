import { useEffect, useState } from "react";
import { ChevronDown, Download, Printer, Sparkles } from "lucide-react";
import { CartoonReportResponse, Child, ReportContentSettings } from "../types/api";
import { Toggle } from "../components/UI";

export const DEFAULT_REPORT_CONTENT_SETTINGS: ReportContentSettings = {
  checklist: { taskSets: true, tasks: true, rewards: true, feedback: true },
  weekly: {
    actionItems: true,
    aiCommentary: true,
    comparison: true,
    taskDetails: true,
    categorySummary: true,
    pointSources: true,
    requiredTaskExceptions: true,
    ledgerDetails: true,
    rewards: true,
    feedback: true,
    achievements: true,
    scheduleTemplate: true
  },
  monthly: {
    actionItems: true,
    aiCommentary: true,
    comparison: true,
    taskDetails: true,
    categorySummary: true,
    pointSources: true,
    requiredTaskExceptions: true,
    ledgerDetails: true,
    rewards: true,
    feedback: true,
    achievements: true,
    scheduleTemplate: true
  }
};

export function cloneReportContentSettings(value: ReportContentSettings = DEFAULT_REPORT_CONTENT_SETTINGS): ReportContentSettings {
  return { checklist: { ...value.checklist }, weekly: { ...value.weekly }, monthly: { ...value.monthly } };
}

function reportGrowthSettingSections() {
  return [
    { key: "actionItems", label: "待处理与改进" },
    { key: "aiCommentary", label: "AI 评语" },
    { key: "comparison", label: "与上一周期对比" },
    { key: "taskDetails", label: "任务明细" },
    { key: "categorySummary", label: "分类完成" },
    { key: "pointSources", label: "积分来源" },
    { key: "requiredTaskExceptions", label: "必做任务异常" },
    { key: "ledgerDetails", label: "积分明细" },
    { key: "rewards", label: "奖励记录" },
    { key: "feedback", label: "表扬与批评" },
    { key: "achievements", label: "成就解锁" },
    { key: "scheduleTemplate", label: "当前日程模板" }
  ];
}

export function ReportDialog({
  child,
  onPrint,
  onReport,
  onCartoonReport,
  onSchedulePrint,
  generating,
  onClose
}: {
  child: Child;
  onPrint: (child: Child) => void;
  onReport: (child: Child, period: "weekly" | "monthly") => void;
  onCartoonReport: (child: Child, period: "weekly" | "monthly") => void;
  onSchedulePrint: (child: Child) => void;
  generating: "" | "weekly" | "monthly";
  onClose: () => void;
}) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="panel refund-modal">
        <div className="panel-title compact-title">
          <Printer />
          <h2>报表</h2>
          <button type="button" className="secondary" onClick={onClose}>关闭</button>
        </div>
        <p className="muted-text">{child.display_name} 的打印清单、日程表、周报和月报都从这里进入。</p>
        <div className="report-actions stack" style={{ marginTop: 12 }}>
          <div className="report-action-row">
            <button className="primary" onClick={() => { onPrint(child); onClose(); }}>
              <Printer size={18} />打印清单
            </button>
            <button className="secondary" onClick={() => { onSchedulePrint(child); onClose(); }}>
              <Printer size={18} />打印日程表
            </button>
          </div>
          <hr className="report-divider" />
          <div className="report-action-row">
            <button className="secondary" onClick={() => { onReport(child, "weekly"); onClose(); }}>
              <Printer size={18} />上周周报
            </button>
            <button className="secondary" disabled={!!generating} onClick={() => onCartoonReport(child, "weekly")}>
              <Sparkles size={18} />{generating === "weekly" ? "绘制中..." : "绘制卡通周报"}
            </button>
          </div>
          <div className="report-action-row">
            <button className="secondary" onClick={() => { onReport(child, "monthly"); onClose(); }}>
              <Printer size={18} />上月月报
            </button>
            <button className="secondary" disabled={!!generating} onClick={() => onCartoonReport(child, "monthly")}>
              <Sparkles size={18} />{generating === "monthly" ? "绘制中..." : "绘制卡通月报"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

export function ReportContentSettingsPanel({ value, onSave }: { value: ReportContentSettings; onSave: (type: keyof ReportContentSettings, sections: any) => Promise<void> }) {
  const [draft, setDraft] = useState(() => cloneReportContentSettings(value));
  const [saving, setSaving] = useState<"" | "checklist" | "growth">("");
  useEffect(() => setDraft(cloneReportContentSettings(value)), [value]);
  const groups: { type: "checklist" | "growth"; title: string; sections: { key: string; label: string }[] }[] = [
    { type: "checklist", title: "打印清单", sections: [{ key: "taskSets", label: "任务集" }, { key: "tasks", label: "任务目标" }, { key: "rewards", label: "可兑换奖励" }, { key: "feedback", label: "行为约定" }] },
    { type: "growth", title: "周报与月报", sections: reportGrowthSettingSections() }
  ];
  function checked(type: "checklist" | "growth", key: string) {
    return type === "checklist"
      ? Boolean(draft.checklist[key as keyof typeof draft.checklist])
      : Boolean(draft.weekly[key as keyof typeof draft.weekly] && draft.monthly[key as keyof typeof draft.monthly]);
  }
  function change(type: "checklist" | "growth", key: string, enabled: boolean) {
    setDraft((current) => type === "checklist"
      ? { ...current, checklist: { ...current.checklist, [key]: enabled } }
      : { ...current, weekly: { ...current.weekly, [key]: enabled }, monthly: { ...current.monthly, [key]: enabled } });
  }
  async function save(type: "checklist" | "growth") {
    setSaving(type);
    if (type === "checklist") await onSave("checklist", draft.checklist);
    else {
      const sections = { ...draft.weekly };
      await onSave("weekly", sections);
      await onSave("monthly", sections);
    }
    setSaving("");
  }
  return (
    <details className="panel-disclosure">
      <summary>
        <Printer size={20} />
        <span className="disclosure-head">
          <span className="disclosure-title">报表内容设置</span>
          <span className="disclosure-sub">自定义打印清单与周/月报展示章节</span>
        </span>
        <ChevronDown className="disclosure-chevron" size={20} />
      </summary>
      <div className="panel-disclosure-body">
        <p className="muted">标题、周期信息和周/月报核心摘要会始终保留。</p>
        <div className="grid two compact-fields">
          {groups.map((group) => (
            <div className="setting-section" key={group.type}>
              <h3>{group.title}</h3>
              <div className="grid two compact-fields">
                {group.sections.map((section) => (
                  <Toggle key={section.key} label={section.label} checked={checked(group.type, section.key)} onChange={(enabled) => change(group.type, section.key, enabled)} />
                ))}
              </div>
              <div className="actions">
                <button type="button" className="secondary" disabled={saving === group.type} onClick={() => void save(group.type)}>
                  {saving === group.type ? "保存中..." : "保存" + group.title + "设置"}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}

export function CartoonReportDialog({
  result,
  onRetry,
  onRegenerate,
  onClose
}: {
  result: CartoonReportResponse & { title: string };
  onRetry: (result: CartoonReportResponse & { title: string }) => void;
  onRegenerate: (result: CartoonReportResponse & { title: string }) => void;
  onClose: () => void;
}) {
  const working = result.status === "pending" || result.status === "processing" || (!result.status && !result.imageUrl);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="panel refund-modal cartoon-report-modal">
        <div className="panel-title compact-title">
          <Sparkles />
          <h2>{result.title}</h2>
          <button type="button" className="secondary" onClick={onClose}>关闭</button>
        </div>
        {working && <div className="info">卡通报告正在生成，完成后会自动显示。</div>}
        {result.status === "failed" && <div className="error">{result.lastError || "卡通报告生成失败，请稍后重试"}</div>}
        {result.imageUrl && <img className="cartoon-report-image" src={result.imageUrl} alt={result.title} />}
        <div className="actions">
          {result.imageUrl && (
            <a className="primary download-link" href={result.imageUrl} download={result.filename}>
              <Download size={18} />下载图片
            </a>
          )}
          {result.status === "failed" && <button type="button" className="primary" onClick={() => onRetry(result)}><Sparkles size={18} />重试生成</button>}
          {result.status === "completed" && <button type="button" className="primary" onClick={() => onRegenerate(result)}><Sparkles size={18} />重新生成</button>}
          <button type="button" className="secondary" onClick={onClose}>完成</button>
        </div>
      </section>
    </div>
  );
}
