import { useState } from "react";
import { Award, ClipboardCheck, Edit3, Gift, MessageSquare, Plus, Star, Trash2, Users } from "lucide-react";
import { Category, Child, DEFAULT_WEEKDAYS, FeedbackTemplate, Task, TaskSet } from "../types/api";
import { submissionDeadlineText } from "../lib/domain";
import { EditDialog, Empty, Field, PrerequisiteEditor, Tabs, Toggle, WeekdayPicker, formatPeriod, icon, normalizeWeekdaysLocal, rewardDisplayTitle, weekdayLabel } from "../components/UI";
import { EmojiSelect } from "../components/EmojiSelect";
import { ACHIEVEMENT_CONDITIONS, achievementPayload, conditionFromAchievement, formatAchievementRule } from "../lib/appHelpers";
import { ChildPicker, CompletionStandardsEditor, FormPanel, SubmissionDeadline, SubmissionDeadlineFields, cleanCompletionStandards, defaultSubmissionDeadline, parseCompletionStandards, parseSubmissionDeadline } from "./shared";

export function AchievementRuleFields({ data, setData, tasks, categories }: { data: any; setData: (data: any) => void; tasks: Task[]; categories: Category[] }) {
  const needsCustomWindow = ["tasks_custom", "category_tasks_custom", "praise_custom", "no_criticism_custom"].includes(data.condition);
  const needsTask = data.condition === "same_task_streak" || data.condition === "specific_task_completed";
  const needsCategory = data.condition.startsWith("category_");
  const needsThreshold = !["no_criticism_week", "no_criticism_month", "no_criticism_custom"].includes(data.condition);
  const targetTaskId = data.targetTaskId || tasks[0]?.id || "";
  const targetCategoryId = data.targetCategoryId || categories[0]?.id || "";
  return (
    <>
      <Field label="条件">
        <select value={data.condition} onChange={(e) => setData({ ...data, condition: e.target.value })}>
          {ACHIEVEMENT_CONDITIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </Field>
      {needsCustomWindow && (
        <div className="grid two compact-fields">
          <Field label="开始日期"><input type="date" required value={data.windowStart} onChange={(e) => setData({ ...data, windowStart: e.target.value })} /></Field>
          <Field label="结束日期"><input type="date" required value={data.windowEnd} onChange={(e) => setData({ ...data, windowEnd: e.target.value })} /></Field>
        </div>
      )}
      {needsTask && (
        <Field label="指定任务">
          <select required value={targetTaskId} onChange={(e) => setData({ ...data, targetTaskId: e.target.value })}>
            {!tasks.length && <option value="">暂无任务</option>}
            {tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
        </Field>
      )}
      {needsCategory && (
        <Field label="任务分类">
          <select required value={targetCategoryId} onChange={(e) => setData({ ...data, targetCategoryId: e.target.value })}>
            {!categories.length && <option value="">暂无分类</option>}
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </Field>
      )}
      {needsThreshold && <Field label="阈值"><input type="number" min="0" value={data.threshold} onChange={(e) => setData({ ...data, threshold: Number(e.target.value) })} /></Field>}
    </>
  );
}

export function CreateAchievement({ tasks, categories, onCreate }: { tasks: Task[]; categories: Category[]; onCreate: (data: any) => void }) {
  const [data, setData] = useState({ title: "", description: "", condition: "tasks_total", threshold: 5, windowStart: "", windowEnd: "", targetTaskId: "", targetCategoryId: "", iconValue: "🏅" });
  return (
    <FormPanel title="成就称号" icon={<Award />} onSubmit={() => onCreate(achievementPayload({ ...data, targetTaskId: data.targetTaskId || tasks[0]?.id || "", targetCategoryId: data.targetCategoryId || categories[0]?.id || "" }))}>
      <Field label="称号"><input required value={data.title} onChange={(e) => setData({ ...data, title: e.target.value })} /></Field>
      <Field label="说明"><textarea value={data.description} onChange={(e) => setData({ ...data, description: e.target.value })} /></Field>
      <AchievementRuleFields data={data} setData={setData} tasks={tasks} categories={categories} />
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
    </FormPanel>
  );
}

export function CreateTask({ children, categories, onCreate }: { children: Child[]; categories: Category[]; onCreate: (data: any) => void }) {
  const [data, setData] = useState({
    title: "",
    description: "",
    categoryId: "",
    period: "daily",
    limitCount: 1,
    points: 5,
    enabledWeekdays: [...DEFAULT_WEEKDAYS],
    iconValue: "✅",
    isActive: true,
    childIds: [] as string[],
    isRequired: false,
    requiredCount: 1,
    requiredPenaltyPoints: 0,
    gradingMode: "fixed",
    completionStandards: [{ label: "完成", points: 5 }],
    submissionDeadlineEnabled: false,
    submissionDeadline: null as SubmissionDeadline | null
  });
  const categoryId = data.categoryId || categories[0]?.id || "";
  const showRequired = data.period !== "once";
  return (
    <FormPanel title="新任务" icon={<ClipboardCheck />} onSubmit={() => onCreate({ ...data, categoryId, iconType: "emoji", completionStandards: cleanCompletionStandards(data.completionStandards), submissionDeadline: data.submissionDeadlineEnabled ? data.submissionDeadline : null })}>
      <Field label="标题"><input required value={data.title} onChange={(e) => setData({ ...data, title: e.target.value })} /></Field>
      <Field label="说明"><textarea value={data.description} onChange={(e) => setData({ ...data, description: e.target.value })} /></Field>
      <Field label="分类">
        <select value={categoryId} onChange={(e) => setData({ ...data, categoryId: e.target.value })}>
          {categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>
      <Field label="周期">
        <select value={data.period} onChange={(e) => setData({ ...data, period: e.target.value, isRequired: e.target.value === "once" ? false : data.isRequired, submissionDeadlineEnabled: false, submissionDeadline: null })}>
          <option value="daily">每日</option>
          <option value="weekly">每周</option>
          <option value="monthly">每月</option>
          <option value="once">一次性</option>
        </select>
      </Field>
      <Field label="周期次数"><input type="number" min="1" value={data.limitCount} onChange={(e) => setData({ ...data, limitCount: Number(e.target.value) })} /></Field>
      <Field group label="启用周几"><WeekdayPicker value={data.enabledWeekdays} onChange={(enabledWeekdays) => setData({ ...data, enabledWeekdays })} /></Field>
      <Field label="分值"><input type="number" min="0" value={data.points} onChange={(e) => setData({ ...data, points: Number(e.target.value) })} /></Field>
      <Toggle label="按完成程度给分" checked={data.gradingMode === "completion"} onChange={(checked) => setData({ ...data, gradingMode: checked ? "completion" : "fixed" })} />
      {data.gradingMode === "completion" && <CompletionStandardsEditor value={data.completionStandards} onChange={(completionStandards) => setData({ ...data, completionStandards })} />}
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
      <Toggle label="启用" checked={data.isActive} onChange={(isActive) => setData({ ...data, isActive })} />
      <details className="create-disclosure">
        <summary>更多规则</summary>
        <div className="stack">
          <Toggle label="设置提交截止时间" checked={data.submissionDeadlineEnabled} onChange={(submissionDeadlineEnabled) => setData({ ...data, submissionDeadlineEnabled, submissionDeadline: submissionDeadlineEnabled ? defaultSubmissionDeadline(data.period) : null })} />
          {data.submissionDeadlineEnabled && <SubmissionDeadlineFields period={data.period} value={data.submissionDeadline || defaultSubmissionDeadline(data.period)} onChange={(submissionDeadline) => setData({ ...data, submissionDeadline })} />}
          {showRequired && (
            <>
              <Toggle label="必做任务" checked={data.isRequired} onChange={(isRequired) => setData({ ...data, isRequired })} />
              {data.isRequired && (
                <div className="grid two compact-fields">
                  <Field label="必做次数"><input type="number" min="1" max={data.limitCount} step="1" value={data.requiredCount} onChange={(e) => setData({ ...data, requiredCount: Number(e.target.value) })} /></Field>
                  <Field label="未达标扣分"><input type="number" min="0" value={data.requiredPenaltyPoints} onChange={(e) => setData({ ...data, requiredPenaltyPoints: Number(e.target.value) })} /></Field>
                </div>
              )}
            </>
          )}
        </div>
      </details>
      <ChildPicker children={children} value={data.childIds} onChange={(childIds) => setData({ ...data, childIds })} />
    </FormPanel>
  );
}

function TaskSetForm({ item, tasks, children, onSave, onCancel }: { item?: TaskSet; tasks: Task[]; children: Child[]; onSave: (data: any) => void; onCancel?: () => void }) {
  const [data, setData] = useState(() => ({
    title: item?.title || "",
    description: item?.description || "",
    iconValue: item?.icon_value || "🧩",
    isActive: item?.is_active !== 0,
    windowType: (["daily", "weekly", "monthly"].includes(String(item?.windowType || item?.window_type || "")) ? (item?.windowType || item?.window_type) : "daily") as "daily" | "weekly" | "monthly",
    bonusPoints: Number(item?.bonusPoints ?? item?.bonus_points ?? 0),
    taskIds: item?.taskIds || [] as string[]
  }));
  const permittedPeriods = data.windowType === "daily" ? ["daily"] : data.windowType === "weekly" ? ["daily", "weekly"] : ["daily", "weekly", "monthly"];
  const selectable = tasks.filter((task) => task.is_active !== 0 && task.point_type === "earn" && (!task.taskSetId || task.taskSetId === item?.id) && permittedPeriods.includes(task.period));
  const selectedTasks = selectable.filter((task) => data.taskIds.includes(task.id));
  const eligible = children.filter((child) => selectedTasks.length && selectedTasks.every((task) => (task.assignees || []).includes(child.id)));

  function toggleTask(taskId: string) {
    setData((current) => ({
      ...current,
      taskIds: current.taskIds.includes(taskId) ? current.taskIds.filter((id) => id !== taskId) : [...current.taskIds, taskId]
    }));
  }

  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); onSave({ ...data, iconType: "emoji" }); }}>
      <Field label="任务集标题"><input required value={data.title} onChange={(e) => setData({ ...data, title: e.target.value })} /></Field>
      <Field label="说明"><textarea value={data.description} onChange={(e) => setData({ ...data, description: e.target.value })} /></Field>
      <div className="grid two compact-fields">
        <Field label="任务集周期">
          <select
            value={data.windowType}
            onChange={(e) => {
              const windowType = e.target.value as "daily" | "weekly" | "monthly";
              const allowed = windowType === "daily" ? ["daily"] : windowType === "weekly" ? ["daily", "weekly"] : ["daily", "weekly", "monthly"];
              setData({ ...data, windowType, taskIds: data.taskIds.filter((taskId) => tasks.find((task) => task.id === taskId && allowed.includes(task.period))) });
            }}
          >
            <option value="daily">每日</option>
            <option value="weekly">每周</option>
            <option value="monthly">每月</option>
          </select>
        </Field>
        <Field label="集齐额外奖励积分">
          <input type="number" min="0" value={data.bonusPoints} onChange={(e) => setData({ ...data, bonusPoints: Math.max(0, Number(e.target.value) || 0) })} />
        </Field>
      </div>
      <small className="muted">子任务审核通过即刻获得任务本身积分；同一周期内全部子任务达成后自动发放额外奖励积分（每周期最多一次）。</small>
      <Field group label="子任务（至少一项）">
        <div className="stack task-set-member-list">
          {selectable.map((task) => (
            <label className="toggle" key={task.id}>
              <input type="checkbox" checked={data.taskIds.includes(task.id)} onChange={() => toggleTask(task.id)} />
              <span>{task.title} · {formatPeriod(task.period)}</span>
            </label>
          ))}
        </div>
      </Field>
      <small>共同适用：{eligible.length ? eligible.map((child) => child.display_name).join("、") : "暂无"}</small>
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
      <Toggle label="启用任务集" checked={data.isActive} onChange={(isActive) => setData({ ...data, isActive })} />
      <div className="actions wrap">
        <button className="primary">保存任务集</button>
        {onCancel && <button type="button" className="secondary" onClick={onCancel}>取消</button>}
      </div>
    </form>
  );
}

export function TaskSetsPanel({ taskSets, tasks, children, onCreate, onUpdate, onDelete }: { taskSets: TaskSet[]; tasks: Task[]; children: Child[]; onCreate: (data: any) => void; onUpdate: (item: TaskSet, data: any) => Promise<boolean>; onDelete: (item: TaskSet) => void }) {
  const [editing, setEditing] = useState<TaskSet | null>(null);
  return (
    <section className="panel">
      <div className="panel-title"><Users /><h2>任务集</h2></div>
      <details className="create-disclosure"><summary><Plus size={16} />新增任务集</summary><TaskSetForm tasks={tasks} children={children} onSave={onCreate} /></details>
      <div className="list config-list scroll-list">
        {taskSets.length ? taskSets.map((set) => {
          const wt = set.windowType || set.window_type;
          const bonus = Number(set.bonusPoints ?? set.bonus_points ?? 0);
          return (
            <article className="row config-row" key={set.id}>
              <div className="config-main">
                {icon(set.icon_type, set.icon_value, set.title)}
                <div>
                  <strong>{set.title}</strong>
                  {set.description && <span>{set.description}</span>}
                  <small>
                    {wt === "daily" ? "每日集齐" : wt === "monthly" ? "每月集齐" : "每周集齐"}
                    {bonus > 0 ? ` · 额外 +${bonus} 分` : ""}
                    {" · "}{(set.members || []).map((member: any) => member.title).join(" + ")}
                    {" · "}{(set.eligibleChildIds || []).length}名儿童
                    {set.is_active === 0 ? " · 已停用" : ""}
                  </small>
                </div>
              </div>
              <div className="actions wrap">
                <button className="secondary" onClick={() => setEditing(set)}><Edit3 size={16} />编辑</button>
                <button className="icon danger" title="解散" onClick={() => onDelete(set)}><Trash2 size={18} /></button>
              </div>
            </article>
          );
        }) : <Empty text="可将任务组合为任务集，集齐全部成员自动发放额外奖励积分" />}
      </div>
      {editing && (
        <EditDialog title="编辑任务集" icon={<Users />} onClose={() => setEditing(null)}>
          <TaskSetForm item={editing} tasks={tasks} children={children} onSave={async (data) => { if (await onUpdate(editing, data)) setEditing(null); }} onCancel={() => setEditing(null)} />
        </EditDialog>
      )}
    </section>
  );
}

export function CreateReward({ children, tasks, achievements, onCreate }: { children: Child[]; tasks: Task[]; achievements: any[]; onCreate: (data: any) => void }) {
  const [data, setData] = useState({ title: "", description: "", costPoints: 10, limitPeriod: "daily", limitCount: 1, redeemWeekdays: [...DEFAULT_WEEKDAYS], prerequisites: [] as any[], requiredAchievementId: "", iconValue: "🎁", isActive: true, childIds: [] as string[] });
  return (
    <FormPanel title="新奖励" icon={<Gift />} onSubmit={() => onCreate({ ...data, limitCount: data.limitPeriod === "once" ? 1 : data.limitCount, iconType: "emoji" })}>
      <Field label="名称"><input required value={data.title} onChange={(e) => setData({ ...data, title: e.target.value })} /></Field>
      <Field label="说明"><textarea value={data.description} onChange={(e) => setData({ ...data, description: e.target.value })} /></Field>
      <Field label="所需积分"><input type="number" min="0" value={data.costPoints} onChange={(e) => setData({ ...data, costPoints: Number(e.target.value) })} /></Field>
      <Field label="限制周期">
        <select value={data.limitPeriod} onChange={(e) => setData({ ...data, limitPeriod: e.target.value })}>
          <option value="daily">每日</option>
          <option value="weekly">每周</option>
          <option value="monthly">每月</option>
          <option value="once">一次性</option>
        </select>
      </Field>
      {data.limitPeriod !== "once" && <Field label="周期次数"><input type="number" min="1" value={data.limitCount} onChange={(e) => setData({ ...data, limitCount: Number(e.target.value) })} /></Field>}
      <Field group label="核销周几"><WeekdayPicker value={data.redeemWeekdays} onChange={(redeemWeekdays) => setData({ ...data, redeemWeekdays })} /></Field>
      <PrerequisiteEditor tasks={tasks} value={data.prerequisites} onChange={(prerequisites) => setData({ ...data, prerequisites })} />
      <Field label="解锁成就称号">
        <select value={data.requiredAchievementId} onChange={(e) => setData({ ...data, requiredAchievementId: e.target.value })}>
          <option value="">无条件</option>
          {achievements.map((achievement) => <option key={achievement.id} value={achievement.id}>{achievement.title}</option>)}
        </select>
      </Field>
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
      <Toggle label="启用" checked={data.isActive} onChange={(isActive) => setData({ ...data, isActive })} />
      <ChildPicker children={children} value={data.childIds} onChange={(childIds) => setData({ ...data, childIds })} />
    </FormPanel>
  );
}

export function CreateFeedbackTemplate({ onCreate }: { onCreate: (data: any) => void }) {
  const [data, setData] = useState({ kind: "praise", title: "", points: 5, iconValue: "✨", isActive: true });
  return (
    <FormPanel title="新条款" icon={<MessageSquare />} onSubmit={() => onCreate({ ...data, iconType: "emoji" })}>
      <Field label="类型">
        <select value={data.kind} onChange={(e) => setData({ ...data, kind: e.target.value, iconValue: e.target.value === "praise" ? "✨" : "⚠️" })}>
          <option value="praise">表扬</option>
          <option value="criticism">批评</option>
        </select>
      </Field>
      <Field label="标题"><input required value={data.title} onChange={(e) => setData({ ...data, title: e.target.value })} /></Field>
      <Field label="分值"><input type="number" min="0" value={data.points} onChange={(e) => setData({ ...data, points: Number(e.target.value) })} /></Field>
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
      <Toggle label="启用" checked={data.isActive} onChange={(isActive) => setData({ ...data, isActive })} />
    </FormPanel>
  );
}

export function FeedbackOverview({ items, onUpdate, onDelete }: { items: FeedbackTemplate[]; onUpdate: (item: FeedbackTemplate, data: any) => any; onDelete: (item: FeedbackTemplate) => void }) {
  const [editing, setEditing] = useState<FeedbackTemplate | null>(null);
  const [statusFilter, setStatusFilter] = useState<"active" | "inactive" | "all">("active");
  const filteredItems = items.filter((item) => statusFilter === "all" || (item.is_active !== 0) === (statusFilter === "active"));
  const emptyText = statusFilter === "active" ? "暂无启用条款" : statusFilter === "inactive" ? "暂无未启用条款" : "暂无表扬与批评条款";
  return (
    <section className="panel">
      <div className="panel-title"><MessageSquare /><h2>现有条款</h2></div>
      <Tabs value={statusFilter} options={[{ value: "active", label: "启用" }, { value: "inactive", label: "未启用" }, { value: "all", label: "全部" }]} onChange={(value) => setStatusFilter(value as typeof statusFilter)} />
      <div className="list config-list scroll-list">
        {filteredItems.length ? filteredItems.map((item) => (
          <article className={`row config-row ${item.kind}`} key={item.id}>
            <div className="config-main">
              {icon(item.icon_type, item.icon_value, item.title)}
              <div>
                <strong>{item.title}</strong>
                {item.description && <span>{item.description}</span>}
                <small>
                  {item.kind === "praise" ? "表扬" : "批评"} · {item.is_active ? "启用" : "停用"} · <span className={item.kind === "praise" ? "positive" : "negative"}>{item.kind === "praise" ? "+" : "-"}{item.points} 积分</span>
                </small>
              </div>
            </div>
            <div className="actions">
              <button className="secondary" onClick={() => setEditing(item)}><Edit3 size={16} />编辑</button>
              <button className="icon danger" title="删除" onClick={() => onDelete(item)}><Trash2 size={18} /></button>
            </div>
          </article>
        )) : <Empty text={emptyText} />}
      </div>
      {editing && (
        <EditDialog title="编辑条款" icon={<MessageSquare />} onClose={() => setEditing(null)}>
          <EditFeedbackForm item={editing} onCancel={() => setEditing(null)} onSave={async (data) => { if (await onUpdate(editing, data)) setEditing(null); }} />
        </EditDialog>
      )}
    </section>
  );
}

export function EditFeedbackForm({ item, onSave, onCancel }: { item: FeedbackTemplate; onSave: (data: any) => any; onCancel: () => void }) {
  const [data, setData] = useState({ kind: item.kind, title: item.title, points: item.points || 0, iconValue: item.icon_value || "✨", isActive: item.is_active !== 0 });
  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); onSave({ ...data, iconType: "emoji" }); }}>
      <Field label="类型">
        <select value={data.kind} onChange={(e) => setData({ ...data, kind: e.target.value as "praise" | "criticism" })}>
          <option value="praise">表扬</option>
          <option value="criticism">批评</option>
        </select>
      </Field>
      <Field label="标题"><input required value={data.title} onChange={(e) => setData({ ...data, title: e.target.value })} /></Field>
      <Field label="分值"><input type="number" min="0" value={data.points} onChange={(e) => setData({ ...data, points: Number(e.target.value) })} /></Field>
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
      <Toggle label="启用" checked={data.isActive} onChange={(isActive) => setData({ ...data, isActive })} />
      <div className="actions"><button className="primary">保存</button><button type="button" className="secondary" onClick={onCancel}>取消</button></div>
    </form>
  );
}

export function CategoryOverview({ items, onCreate, onUpdate, onDelete }: { items: Category[]; onCreate: (data: any) => any; onUpdate: (item: Category, data: any) => any; onDelete: (item: Category) => void }) {
  const [editing, setEditing] = useState<Category | null>(null);
  const [data, setData] = useState({ name: "", iconValue: "📚" });
  if (editing) return <CategoryEditForm item={editing} onCancel={() => setEditing(null)} onSave={async (next) => { if (await onUpdate(editing, next)) setEditing(null); }} />;
  return (
    <div className="stack">
      <form className="stack compact" onSubmit={async (event) => { event.preventDefault(); if (await onCreate({ ...data, iconType: "emoji" })) setData({ name: "", iconValue: "📚" }); }}>
        <Field label="名称"><input required value={data.name} onChange={(e) => setData({ ...data, name: e.target.value })} /></Field>
        <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
        <button className="primary"><Plus size={18} />新建分类</button>
      </form>
      <div className="list config-list scroll-list">
        {items.length ? items.map((item) => (
          <article className="row config-row" key={item.id}>
            <div className="config-main">
              {icon(item.icon_type, item.icon_value, item.name)}
              <div>
                <strong>{item.name}</strong>
                <span>{item.is_system ? "系统预置，编辑后仅影响当前家长" : "自定义分类"}</span>
              </div>
            </div>
            <div className="actions">
              <button className="secondary" onClick={() => setEditing(item)}><Edit3 size={16} />编辑</button>
              <button className="icon danger" title="删除" onClick={() => onDelete(item)}><Trash2 size={18} /></button>
            </div>
          </article>
        )) : <Empty text="暂无分类" />}
      </div>
    </div>
  );
}

export function CategoryEditForm({ item, onSave, onCancel }: { item: Category; onSave: (data: any) => any; onCancel: () => void }) {
  const [data, setData] = useState({ name: item.name, iconValue: item.icon_value });
  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); onSave({ ...data, iconType: "emoji" }); }}>
      <Field label="名称"><input required value={data.name} onChange={(e) => setData({ ...data, name: e.target.value })} /></Field>
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
      <div className="actions"><button className="primary">保存</button><button type="button" className="secondary" onClick={onCancel}>取消</button></div>
    </form>
  );
}

export function Overview({ title, items, kind, children = [], categories = [], tasks = [], achievements = [], onUpdate, onDelete }: { title: string; items: any[]; kind: "task" | "reward" | "achievement"; children?: Child[]; categories?: Category[]; tasks?: Task[]; achievements?: any[]; onUpdate?: (item: any, data: any) => any; onDelete?: (item: any) => void }) {
  const [editing, setEditing] = useState<any | null>(null);
  const [statusFilter, setStatusFilter] = useState<"active" | "inactive" | "all">("active");
  const titleLabel = kind === "reward" ? "奖励" : kind === "achievement" ? "成就称号" : "任务";
  const filteredItems = items.filter((item) => statusFilter === "all" || (item.is_active !== 0) === (statusFilter === "active"));
  const emptyText = statusFilter === "active" ? "暂无启用内容" : statusFilter === "inactive" ? "暂无未启用内容" : "暂无内容";
  return (
    <section className="panel">
      <div className="panel-title"><Star /><h2>{title}</h2></div>
      <Tabs value={statusFilter} options={[{ value: "active", label: "启用" }, { value: "inactive", label: "未启用" }, { value: "all", label: "全部" }]} onChange={(value) => setStatusFilter(value as typeof statusFilter)} />
      <div className="list config-list scroll-list">
        {filteredItems.length ? filteredItems.map((item) => {
          const itemActive = item.is_active !== 0;
          return (
            <article className="row config-row" key={item.id}>
              <div className="config-main">
                {icon(item.icon_type, item.icon_value, item.title)}
                <div>
                  <strong>{kind === "reward" ? rewardDisplayTitle(item) : item.title}</strong>
                  {item.description && <span>{item.description}</span>}
                  <small>
                    {kind === "task" && `${item.is_active ? "启用" : "停用"} · ${formatPeriod(item.period)} · ${item.grading_mode === "completion" ? "完成程度给分" : `+${item.points}`} · ${item.limit_count || 1}次 · ${weekdayLabel(item.enabled_weekdays || item.enabledWeekdays)}${item.is_required === 1 ? ` · 必做 ${item.required_count || 1} 次 · 未达标扣 ${item.required_penalty_points || 0} 分` : ""}`}
                    {kind === "task" && submissionDeadlineText(item.period, parseSubmissionDeadline(item)) ? ` · ${submissionDeadlineText(item.period, parseSubmissionDeadline(item))}` : ""}
                    {kind === "reward" && `${item.is_active ? "启用" : "停用"} · ${item.cost_points}积分 · ${formatPeriod(item.limit_period)}${item.limit_period === "once" ? "" : ` · ${item.limit_count || 1}次`} · 核销${weekdayLabel(item.redeem_weekdays || item.redeemWeekdays)}${item.requiredAchievementTitle ? ` · 解锁${item.requiredAchievementTitle}` : ""}`}
                    {kind === "achievement" && ((itemActive ? "启用" : "未启用") + " · " + formatAchievementRule(item, tasks, categories))}
                  </small>
                </div>
              </div>
              <div className="actions">
                {onUpdate && <button className="secondary" onClick={() => setEditing(item)}><Edit3 size={16} />编辑</button>}
                {onDelete && <button className="icon danger" title="删除" onClick={() => onDelete(item)}><Trash2 size={18} /></button>}
              </div>
            </article>
          );
        }) : <Empty text={emptyText} />}
      </div>
      {editing && onUpdate && (
        <EditDialog title={`编辑${titleLabel}`} icon={kind === "reward" ? <Gift /> : kind === "achievement" ? <Award /> : <ClipboardCheck />} onClose={() => setEditing(null)}>
          <EditItemForm kind={kind} item={editing} children={children} categories={categories} tasks={tasks} achievements={achievements} onCancel={() => setEditing(null)} onSave={async (data) => { if (await onUpdate(editing, data)) setEditing(null); }} />
        </EditDialog>
      )}
    </section>
  );
}

export function EditItemForm({ kind, item, children, categories, tasks, achievements, onSave, onCancel }: { kind: "task" | "reward" | "achievement"; item: any; children: Child[]; categories: Category[]; tasks: Task[]; achievements: any[]; onSave: (data: any) => any; onCancel: () => void }) {
  const [data, setData] = useState<any>(() => ({
    title: item.title || "",
    description: item.description || "",
    categoryId: item.category_id || categories[0]?.id || "",
    period: item.period || "daily",
    limitCount: item.limit_count || item.limitCount || 1,
    points: item.points || 0,
    costPoints: item.cost_points || 0,
    limitPeriod: item.limit_period === "none" ? "daily" : item.limit_period || "daily",
    metric: item.metric || "tasks_completed",
    condition: conditionFromAchievement(item),
    threshold: item.threshold || 1,
    windowStart: item.window_start || "",
    windowEnd: item.window_end || "",
    targetTaskId: item.target_task_id || "",
    targetCategoryId: item.target_category_id || "",
    requiredAchievementId: item.requiredAchievementId || item.required_achievement_id || "",
    enabledWeekdays: normalizeWeekdaysLocal(item.enabled_weekdays || item.enabledWeekdays),
    redeemWeekdays: normalizeWeekdaysLocal(item.redeem_weekdays || item.redeemWeekdays),
    prerequisites: item.prerequisites || [],
    iconValue: item.icon_value || "⭐",
    isActive: item.is_active !== 0,
    childIds: item.assignees || [],
    isRequired: item.is_required === 1,
    requiredCount: item.required_count || 1,
    requiredPenaltyPoints: item.required_penalty_points || 0,
    gradingMode: item.grading_mode || "fixed",
    completionStandards: parseCompletionStandards(item).length ? parseCompletionStandards(item) : [{ label: "完成", points: item.points || 0 }],
    submissionDeadlineEnabled: Boolean(parseSubmissionDeadline(item)),
    submissionDeadline: parseSubmissionDeadline(item)
  }));
  const showRequired = kind === "task" && data.period !== "once";
  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); onSave(kind === "achievement" ? achievementPayload({ ...data, targetTaskId: data.targetTaskId || tasks[0]?.id || "", targetCategoryId: data.targetCategoryId || categories[0]?.id || "" }) : { ...data, limitCount: kind === "reward" && data.limitPeriod === "once" ? 1 : data.limitCount, iconType: "emoji", completionStandards: cleanCompletionStandards(data.completionStandards || []), submissionDeadline: kind === "task" && data.submissionDeadlineEnabled ? data.submissionDeadline : null }); }}>
      <Field label={kind === "reward" ? "名称" : "标题"}><input required value={data.title} onChange={(e) => setData({ ...data, title: e.target.value })} /></Field>
      {kind !== "task" && kind !== "reward" ? null : <Field label="说明"><textarea value={data.description} onChange={(e) => setData({ ...data, description: e.target.value })} /></Field>}
      {kind === "task" && (
        <>
          <Field label="分类"><select value={data.categoryId} onChange={(e) => setData({ ...data, categoryId: e.target.value })}>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></Field>
          <Field label="周期"><select value={data.period} onChange={(e) => setData({ ...data, period: e.target.value, isRequired: e.target.value === "once" ? false : data.isRequired, submissionDeadlineEnabled: false, submissionDeadline: null })}><option value="daily">每日</option><option value="weekly">每周</option><option value="monthly">每月</option><option value="once">一次性</option></select></Field>
          <Field label="次数"><input type="number" min="1" value={data.limitCount} onChange={(e) => setData({ ...data, limitCount: Number(e.target.value) })} /></Field>
          <Field group label="启用周几"><WeekdayPicker value={data.enabledWeekdays} onChange={(enabledWeekdays) => setData({ ...data, enabledWeekdays })} /></Field>
          <Field label="分值"><input type="number" min="0" value={data.points} onChange={(e) => setData({ ...data, points: Number(e.target.value) })} /></Field>
          <Toggle label="按完成程度给分" checked={data.gradingMode === "completion"} onChange={(checked) => setData({ ...data, gradingMode: checked ? "completion" : "fixed" })} />
          {data.gradingMode === "completion" && <CompletionStandardsEditor value={data.completionStandards} onChange={(completionStandards) => setData({ ...data, completionStandards })} />}
          <details className="create-disclosure" open={Boolean(item.is_required || parseSubmissionDeadline(item))}>
            <summary>更多规则</summary>
            <div className="stack">
              <Toggle label="设置提交截止时间" checked={data.submissionDeadlineEnabled} onChange={(submissionDeadlineEnabled) => setData({ ...data, submissionDeadlineEnabled, submissionDeadline: submissionDeadlineEnabled ? defaultSubmissionDeadline(data.period) : null })} />
              {data.submissionDeadlineEnabled && <SubmissionDeadlineFields period={data.period} value={data.submissionDeadline || defaultSubmissionDeadline(data.period)} onChange={(submissionDeadline) => setData({ ...data, submissionDeadline })} />}
              {showRequired && (
                <>
                  <Toggle label="必做任务" checked={data.isRequired} onChange={(isRequired) => setData({ ...data, isRequired })} />
                  {data.isRequired && (
                    <div className="grid two compact-fields">
                      <Field label="必做次数"><input type="number" min="1" max={data.limitCount} step="1" value={data.requiredCount} onChange={(e) => setData({ ...data, requiredCount: Number(e.target.value) })} /></Field>
                      <Field label="未达标扣分"><input type="number" min="0" value={data.requiredPenaltyPoints} onChange={(e) => setData({ ...data, requiredPenaltyPoints: Number(e.target.value) })} /></Field>
                    </div>
                  )}
                </>
              )}
            </div>
          </details>
        </>
      )}
      {kind === "reward" && (
        <>
          <Field label="所需积分"><input type="number" min="0" value={data.costPoints} onChange={(e) => setData({ ...data, costPoints: Number(e.target.value) })} /></Field>
          <Field label="限制周期"><select value={data.limitPeriod} onChange={(e) => setData({ ...data, limitPeriod: e.target.value })}><option value="daily">每日</option><option value="weekly">每周</option><option value="monthly">每月</option><option value="once">一次性</option></select></Field>
          {data.limitPeriod !== "once" && <Field label="周期次数"><input type="number" min="1" value={data.limitCount} onChange={(e) => setData({ ...data, limitCount: Number(e.target.value) })} /></Field>}
          <Field group label="核销周几"><WeekdayPicker value={data.redeemWeekdays} onChange={(redeemWeekdays) => setData({ ...data, redeemWeekdays })} /></Field>
          <PrerequisiteEditor tasks={tasks} value={data.prerequisites} onChange={(prerequisites) => setData({ ...data, prerequisites })} />
          <Field label="解锁成就称号">
            <select value={data.requiredAchievementId} onChange={(e) => setData({ ...data, requiredAchievementId: e.target.value })}>
              <option value="">无条件</option>
              {achievements.map((achievement) => <option key={achievement.id} value={achievement.id}>{achievement.title}</option>)}
            </select>
          </Field>
        </>
      )}
      {kind === "achievement" && (
        <>
          <Field label="说明"><textarea value={data.description} onChange={(e) => setData({ ...data, description: e.target.value })} /></Field>
          <AchievementRuleFields data={data} setData={setData} tasks={tasks} categories={categories} />
        </>
      )}
      <Field label="符号"><EmojiSelect value={data.iconValue} onChange={(iconValue) => setData({ ...data, iconValue })} /></Field>
      {(kind === "task" || kind === "reward") && <Toggle label="启用" checked={data.isActive} onChange={(isActive) => setData({ ...data, isActive })} />}
      {(kind === "task" || kind === "reward") && <ChildPicker children={children} value={data.childIds} onChange={(childIds) => setData({ ...data, childIds })} />}
      <div className="actions"><button className="primary">保存</button><button type="button" className="secondary" onClick={onCancel}>取消</button></div>
    </form>
  );
}
