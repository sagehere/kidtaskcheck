import {api} from "../api/client";
import { useEffect, useState } from "react";
import { BadgeCheck, Calendar, Check, ChevronDown, ClipboardCheck, Gift, MessageSquare, Plus, RotateCcw, SlidersHorizontal, Trash2 } from "lucide-react";
import { Child, FeedbackTemplate, Task } from "../types/api";
import { submissionDeadlineText } from "../lib/domain";
import { Empty, Field, Tabs, formatPeriod, rewardDisplayTitle } from "../components/UI";
import { RejectButton } from "../components/Shell";
import { Leave } from "../components/Leave";
import { parseCompletionStandards, parseSubmissionDeadline } from "./shared";

const STARTER_SCENES = {
  "放学后": ["整理书包", "阅读", "选一次家庭游戏"],
  "起床": ["整理床铺", "洗漱", "选一首早餐音乐"],
  "阅读": ["读一章书", "分享一个故事", "挑一本新书"],
  "家务": ["擦桌子", "整理玩具", "一起玩桌游"]
};

export function Starter({ kids, onSave }: { kids: Child[]; onSave: (data: Record<string, unknown>) => Promise<boolean> }) {
  const [token, setToken] = useState("");
  const [scene, setScene] = useState<keyof typeof STARTER_SCENES>("放学后");
  const [names, setNames] = useState(STARTER_SCENES[scene]);
  const [scores, setScores] = useState([3, 5, 8]);
  const [busy, setBusy] = useState(false);
  const append = kids.length > 0;
  if (!token) {
    return (
      <div className="starter-bar">
        <button
          className="secondary"
          onClick={() => {
            setScene("放学后");
            setNames(STARTER_SCENES["放学后"]);
            setScores([3, 5, 8]);
            setToken(Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join(""));
          }}
        >
          <Plus size={16} />
          {append ? "追加起步模板" : "新家庭起步 · 放学后"}
        </button>
      </div>
    );
  }
  return (
    <form
      className="panel stack"
      style={{ marginTop: 16 }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const data = Object.fromEntries(new FormData(e.currentTarget));
        setBusy(true);
        try {
          if (await onSave({ ...data, token, scene, names, scores })) setToken("");
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="stack" disabled={busy}>
        <legend>{append ? "为孩子追加规则" : "创建第一个孩子"}</legend>
        {append ? (
          <Field label="选择孩子">
            <select name="childId">
              {kids.map((k) => <option key={k.id} value={k.id}>{k.display_name}</option>)}
            </select>
          </Field>
        ) : (
          <div className="grid three compact-fields">
            {Object.entries({ displayName: "孩子显示名", username: "登录账号", password: "登录密码（至少 6 位）" }).map(([key, label]) => (
              <Field key={key} label={label}>
                <input required name={key} maxLength={128} minLength={key === "password" ? 6 : undefined} type={key === "password" ? "password" : "text"} />
              </Field>
            ))}
          </div>
        )}
        <Field label="选择场景">
          <select
            value={scene}
            onChange={(e) => {
              const next = e.target.value as keyof typeof STARTER_SCENES;
              setScene(next);
              setNames(STARTER_SCENES[next]);
              setScores([3, 5, 8]);
            }}
          >
            {Object.keys(STARTER_SCENES).map((name) => <option key={name}>{name}</option>)}
          </select>
        </Field>
        {names.map((name, i) => (
          <div className="form-grid" key={i}>
            <Field label={["每日任务一", "每日任务二", "奖励"][i]}>
              <input required maxLength={100} value={name} onChange={(e) => setNames(names.map((n, j) => (i === j ? e.target.value : n)))} />
            </Field>
            <Field label={i === 2 ? "兑换所需积分" : "通过所得积分"}>
              <input required type="number" min="0" max="999999" value={scores[i]} onChange={(e) => setScores(scores.map((n, j) => (i === j ? Number(e.target.value) : n)))} />
            </Field>
          </div>
        ))}
        <div className="mini-card">
          <strong>今日预览 · 每日各一次</strong>
          <span>{names[0]} +{scores[0]} 分 · {names[1]} +{scores[1]} 分</span>
          <span>{names[2]} · {scores[2]} 分{scores[2] > scores[0] + scores[1] ? "（一天所得不足）" : ""}</span>
          <small>新规则不开启扣分和任务集，保留现有配置。</small>
        </div>
        <div className="actions wrap">
          <button type="button" className="secondary" onClick={() => setToken("")}>取消</button>
          <button className="primary">{append ? "确认追加" : "确认创建账号和规则"}</button>
        </div>
      </fieldset>
    </form>
  );
}

export function ReviewPanel({
  target,
  onLocated,
  title,
  items,
  empty,
  approve,
  reject
}: {
  target?: string;
  onLocated?: () => void;
  title: string;
  items: any[];
  empty: string;
  approve: (id: string, completionLabel?: string) => void;
  reject: (id: string, note: string) => void;
}) {
  const groups = [...new Map(items.map((item) => [item.child_id, { id: item.child_id, name: item.child_name }])).values()];
  const [activeChildId, setActiveChildId] = useState("");
  const [completionLabels, setCompletionLabels] = useState<Record<string, string>>({});
  const selected = activeChildId && groups.some((child) => child.id === activeChildId) ? activeChildId : groups[0]?.id || "";
  useEffect(() => {
    if (!target) return;
    const item = items.find((row) => row.id === target);
    if (!item) return;
    if (item.child_id !== selected) { setActiveChildId(item.child_id); return; }
    const node = document.getElementById("review-" + target);
    node?.scrollIntoView?.({ block: "center" });
    (node?.querySelector("select") || node)?.focus();
    onLocated?.();
  }, [target, selected, items]);
  const visible = selected ? items.filter((item) => item.child_id === selected) : items;
  return (
    <section className="panel">
      <div className="panel-title">
        <ClipboardCheck />
        <h2>{title}</h2>
      </div>
      {groups.length > 1 && <Tabs value={selected} onChange={setActiveChildId} options={groups.map((child) => ({ value: child.id, label: child.name }))} />}
      <div className="list scroll-list">
        {visible.length ? (
          visible.map((item: any) => {
            const standards = parseCompletionStandards(item);
            const needsCompletion = item.grading_mode === "completion" && standards.length > 0;
            const completionLabel = completionLabels[item.id] || "";
            return (
              <article id={"review-" + item.id} tabIndex={-1} className="row" key={item.id}>
                <div>
                  <strong>{item.title}</strong>
                  {!!item.makeup&&<div><small>{item.question} {item.answer||""}</small><button className="secondary" onClick={async()=>{const question=prompt("请孩子补充什么？");if(question)try{await api("/growth?child="+encodeURIComponent(item.child_id),{method:"POST",body:JSON.stringify({action:"ask",id:item.id,question})});alert("已请求补充")}catch(e){alert((e as Error).message)}}}>请孩子补充</button></div>}
                  {item.detail && <small>{item.makeup ? "补报待核实" : "完成时段"} · {item.growth_day} · {item.detail} · 申请于 {new Date(item.received).toLocaleString()}</small>}
                  <span>
                    {item.child_name} · {item.period_key}
                    {item.task_set_title ? ` · 任务集：${item.task_set_title}${item.taskSetProgress ? `（${item.taskSetProgress.completed || 0}/${item.taskSetProgress.total || 0}）` : ""}` : ""}
                    {needsCompletion ? " · 完成程度给分" : ` · ${item.points || 0}分`}
                  </span>
                  {item.task_set_title && Number(item.taskSetProgress?.bonusPoints || 0) > 0 && (
                    <small>通过即刻发放任务分，周期集齐自动额外 +{item.taskSetProgress.bonusPoints} 分。</small>
                  )}
                  {needsCompletion && (
                    <select aria-label="完成程度" value={completionLabel} onChange={(e) => setCompletionLabels({ ...completionLabels, [item.id]: e.target.value })}>
                      <option value="">请选择完成程度</option>
                      {standards.map((standard) => <option key={standard.label} value={standard.label}>{standard.label} · {standard.points}分</option>)}
                    </select>
                  )}
                </div>
                <div className="actions">
                  <button className="icon good" title="通过" disabled={needsCompletion && !completionLabel} onClick={() => approve(item.id, needsCompletion ? completionLabel : undefined)}>
                    <Check size={18} />
                  </button>
                  <RejectButton onReject={(note) => reject(item.id, note)} />
                </div>
              </article>
            );
          })
        ) : (
          <Empty text={empty} />
        )}
      </div>
    </section>
  );
}

export function RedemptionPanel({ items, onFinish }: { items: any[]; onFinish: (id: string, action: "redeem" | "cancel") => void }) {
  const groups = [...new Map(items.map((item) => [item.child_id, { id: item.child_id, name: item.child_name }])).values()];
  const [activeChildId, setActiveChildId] = useState("");
  const selected = activeChildId && groups.some((child) => child.id === activeChildId) ? activeChildId : groups[0]?.id || "";
  const visible = selected ? items.filter((item) => item.child_id === selected) : items;
  return (
    <section className="panel">
      <div className="panel-title">
        <Gift />
        <h2>奖励核销</h2>
      </div>
      {groups.length > 1 && <Tabs value={selected} onChange={setActiveChildId} options={groups.map((child) => ({ value: child.id, label: child.name }))} />}
      <div className="list scroll-list">
        {visible.length ? (
          visible.map((item: any) => (
            <article className="row" key={item.id}>
              <div>
                <strong>{rewardDisplayTitle(item)}</strong>
                <span>{item.child_name} · {item.period_key}</span>
              </div>
              <div className="actions">
                <button className="icon good" title="核销" onClick={() => onFinish(item.id, "redeem")}>
                  <BadgeCheck size={18} />
                </button>
                <button className="icon danger" title="取消" onClick={() => onFinish(item.id, "cancel")}>
                  <Trash2 size={18} />
                </button>
              </div>
            </article>
          ))
        ) : (
          <Empty text="没有待核销奖励" />
        )}
      </div>
    </section>
  );
}

export function PraiseCriticismPanel({
  children,
  templates,
  onSubmit
}: {
  children: Child[];
  templates: FeedbackTemplate[];
  onSubmit: (data: { childId: string; templateId: string }) => void;
}) {
  const [data, setData] = useState({ childId: "", templateId: "" });
  const [kind, setKind] = useState<"praise" | "criticism">("praise");
  const childId = data.childId || children[0]?.id || "";
  const visibleTemplates = templates.filter((item) => item.kind === kind);
  const templateId = visibleTemplates.some((item) => item.id === data.templateId) ? data.templateId : "";
  if (!children.length || !templates.length) {
    return (
      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-title"><MessageSquare /><h2>表扬与批评</h2></div>
        <Empty text={!children.length ? "先创建孩子账号后再操作" : "先在规则中创建表扬与批评条款"} />
      </section>
    );
  }
  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div className="panel-title"><MessageSquare /><h2>表扬与批评</h2></div>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); if (templateId && visibleTemplates.some((item) => item.id === templateId)) onSubmit({ childId, templateId }); }}>
        <div className="grid three compact-fields">
          <Field label="孩子">
            <select value={childId} onChange={(e) => setData({ ...data, childId: e.target.value })}>
              {children.map((child) => <option key={child.id} value={child.id}>{child.display_name}</option>)}
            </select>
          </Field>
          <div className="field">
            <span>类型</span>
            <Tabs
              value={kind}
              onChange={(value) => {
                setKind(value as "praise" | "criticism");
                setData({ ...data, templateId: "" });
              }}
              options={[
                { value: "praise", label: "表扬" },
                { value: "criticism", label: "批评" }
              ]}
            />
          </div>
          <Field label="条款">
            <select value={templateId} onChange={(e) => setData({ ...data, templateId: e.target.value })} disabled={!visibleTemplates.length}>
              <option value="">请选择{kind === "praise" ? "表扬" : "批评"}条款</option>
              {visibleTemplates.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.kind === "praise" ? "+" : "-"}{item.points}</option>)}
            </select>
          </Field>
        </div>
        {!visibleTemplates.length && <Empty text={`暂无可用${kind === "praise" ? "表扬" : "批评"}条款`} />}
        <div className="actions">
          <button className="primary" disabled={!templateId}><Plus size={18} />记录</button>
        </div>
      </form>
    </section>
  );
}

export function RequiredPenaltyExemptionPanel({
  children,
  tasks,
  exemptions = [],
  onSubmit,
  onRevoke
}: {
  children: Child[];
  tasks: Task[];
  exemptions?: { childId: string; taskId: string; periodKey?: string }[];
  onSubmit: (data: { childId: string; taskId: string }) => void;
  onRevoke: (data: { childId: string; taskId: string; periodKey?: string }) => void;
}) {
  const [data, setData] = useState({ childId: "", taskId: "" });
  const childId = data.childId || children[0]?.id || "";
  const requiredTasks = tasks.filter((task) => Number(task.is_required || 0) === 1 && task.is_active !== 0 && (task.assignees || []).includes(childId));
  const taskId = requiredTasks.some((task) => task.id === data.taskId) ? data.taskId : "";
  const exemptedTaskIds = new Set(exemptions.filter((item) => item.childId === childId).map((item) => item.taskId));
  const selectedExempted = taskId ? exemptedTaskIds.has(taskId) : false;
  return (
    <section className="setting-section">
      <div className="panel-title compact-title"><BadgeCheck size={18} /><h3>单任务必做免扣</h3></div>
      {!children.length ? <Empty text="先创建孩子账号后再操作" /> : (
        <form className="stack" onSubmit={(event) => { event.preventDefault(); if (childId && taskId && !selectedExempted) onSubmit({ childId, taskId }); }}>
          <Field label="孩子">
            <select value={childId} onChange={(e) => setData({ childId: e.target.value, taskId: "" })}>
              {children.map((child) => <option key={child.id} value={child.id}>{child.display_name}</option>)}
            </select>
          </Field>
          <Field label="必做任务">
            <select value={taskId} onChange={(e) => setData({ ...data, taskId: e.target.value })} disabled={!requiredTasks.length}>
              <option value="">请选择本周期豁免任务</option>
              {requiredTasks.map((task) => <option key={task.id} value={task.id}>{task.title} · {formatPeriod(task.period || "daily")}{exemptedTaskIds.has(task.id) ? " · 已豁免" : ""}</option>)}
            </select>
          </Field>
          {!requiredTasks.length && <Empty text="该孩子暂无可豁免的必做任务" />}
          <div className="actions wrap" style={{ alignItems: "center" }}>
            {selectedExempted && <span className="exempted-tag">已豁免</span>}
            {selectedExempted ? (
              <button type="button" className="secondary" disabled={!taskId} onClick={() => onRevoke({ childId, taskId, periodKey: exemptions.find((e) => e.childId === childId && e.taskId === taskId)?.periodKey })}>
                <RotateCcw size={18} />撤销豁免
              </button>
            ) : (
              <button className="secondary" disabled={!taskId}><BadgeCheck size={18} />豁免本周期</button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

export function SubmissionDeadlineExemptionPanel({
  children,
  tasks,
  exemptions = [],
  onSubmit,
  onRevoke
}: {
  children: Child[];
  tasks: Task[];
  exemptions?: { childId: string; taskId: string }[];
  onSubmit: (data: { childId: string; taskId: string }) => void;
  onRevoke: (data: { childId: string; taskId: string }) => void;
}) {
  const [data, setData] = useState({ childId: "", taskId: "" });
  const childId = data.childId || children[0]?.id || "";
  const deadlineTasks = tasks.filter((task) => task.is_active !== 0 && (task.assignees || []).includes(childId) && !!parseSubmissionDeadline(task));
  const taskId = deadlineTasks.some((task) => task.id === data.taskId) ? data.taskId : "";
  const exemptedTaskIds = new Set(exemptions.filter((item) => item.childId === childId).map((item) => item.taskId));
  const selectedExempted = taskId ? exemptedTaskIds.has(taskId) : false;
  return (
    <section className="setting-section">
      <div className="panel-title compact-title"><BadgeCheck size={18} /><h3>单任务截止放宽</h3></div>
      {!children.length ? <Empty text="先创建孩子账号后再操作" /> : (
        <form className="stack" onSubmit={(event) => { event.preventDefault(); if (childId && taskId && !selectedExempted) onSubmit({ childId, taskId }); }}>
          <Field label="孩子">
            <select value={childId} onChange={(e) => setData({ childId: e.target.value, taskId: "" })}>
              {children.map((child) => <option key={child.id} value={child.id}>{child.display_name}</option>)}
            </select>
          </Field>
          <Field label="有截止时间的任务">
            <select value={taskId} onChange={(e) => setData({ ...data, taskId: e.target.value })} disabled={!deadlineTasks.length}>
              <option value="">请选择本周期解除任务</option>
              {deadlineTasks.map((task) => <option key={task.id} value={task.id}>{task.title} · {submissionDeadlineText(task.period || "daily", parseSubmissionDeadline(task))}{exemptedTaskIds.has(task.id) ? " · 已解除" : ""}</option>)}
            </select>
          </Field>
          {!deadlineTasks.length && <Empty text="该孩子暂无设置提交截止时间的任务" />}
          <div className="actions wrap" style={{ alignItems: "center" }}>
            {selectedExempted && <span className="exempted-tag">截止已解除</span>}
            {selectedExempted ? (
              <button type="button" className="secondary" disabled={!taskId} onClick={() => onRevoke({ childId, taskId })}>
                <RotateCcw size={18} />撤销解除
              </button>
            ) : (
              <button className="secondary" disabled={!taskId}><BadgeCheck size={18} />解除本周期截止</button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

export function TodayAdjustmentsPanel({
  children,
  tasks,
  requiredPenaltyExemptions,
  submissionDeadlineExemptions,
  onRefresh,
  onExemptRequiredPenalty,
  onRevokeRequiredPenalty,
  onExemptSubmissionDeadline,
  onRevokeSubmissionDeadline
}: {
  children: Child[];
  tasks: Task[];
  requiredPenaltyExemptions: { childId: string; taskId: string; periodKey?: string }[];
  submissionDeadlineExemptions: { childId: string; taskId: string }[];
  onRefresh: () => Promise<unknown>;
  onExemptRequiredPenalty: (data: { childId: string; taskId: string }) => void;
  onRevokeRequiredPenalty: (data: { childId: string; taskId: string; periodKey?: string }) => void;
  onExemptSubmissionDeadline: (data: { childId: string; taskId: string }) => void;
  onRevokeSubmissionDeadline: (data: { childId: string; taskId: string }) => void;
}) {
  if (!children.length) return null;
  return (
    <details className="panel-disclosure">
      <summary>
        <SlidersHorizontal size={20} />
        <span className="disclosure-head">
          <span className="disclosure-title">今日临时调整</span>
          <span className="disclosure-sub">请假 / 单任务必做免扣 / 截止放宽</span>
        </span>
        <ChevronDown className="disclosure-chevron" size={20} />
      </summary>
      <div className="panel-disclosure-body">
        <section className="setting-section">
          <div className="panel-title compact-title"><Calendar size={18} /><h3>孩子请假与撤销</h3></div>
          <Leave kids={children} refresh={onRefresh} />
        </section>
        <div className="grid two compact-fields">
          <RequiredPenaltyExemptionPanel
            children={children}
            tasks={tasks}
            exemptions={requiredPenaltyExemptions}
            onSubmit={onExemptRequiredPenalty}
            onRevoke={onRevokeRequiredPenalty}
          />
          <SubmissionDeadlineExemptionPanel
            children={children}
            tasks={tasks}
            exemptions={submissionDeadlineExemptions}
            onSubmit={onExemptSubmissionDeadline}
            onRevoke={onRevokeSubmissionDeadline}
          />
        </div>
      </div>
    </details>
  );
}
