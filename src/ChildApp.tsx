import { Growth, PocketPartner } from "./Growth";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Award, ClipboardCheck, PawPrint, Coins, Eye, EyeOff, Gift, Package, Pin, Star } from "lucide-react";
import { Me, LedgerRow, LedgerResponse, WarehouseItem, REFRESH_INTERVAL_MS, DailyReview } from "./types/api";
import { api } from "./api/client";
import { Empty, FeedbackToast, Tabs, icon, formatPeriod, formatReset, formatTime, rewardDisplayTitle } from "./components/UI";
import { LedgerModal } from "./components/LedgerModal";
import { Shell } from "./components/Shell";

export function roundTaskIds(ordered: string[], tasks: { id: string; canSubmit: boolean }[]) {
  const available = new Set(tasks.filter((t) => t.canSubmit).map((t) => t.id));
  return [...new Set([...ordered, ...available])].filter((id) => available.has(id));
}

function daysText(days: number | null) {
  return days == null ? "记录不足" : days + " 天";
}

function formatClockCountdown(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const time = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return days ? `${days}天 ${time}` : time;
}

function DeadlineCountdown({
  deadlineAt,
  exempted,
  onExpire
}: {
  deadlineAt: number;
  exempted: boolean;
  onExpire: () => void;
}) {
  const [remainingMs, setRemainingMs] = useState(() => deadlineAt - Date.now());
  const expiredNotifiedRef = useRef(false);

  useEffect(() => {
    expiredNotifiedRef.current = false;
    setRemainingMs(deadlineAt - Date.now());
    if (exempted) return;
    if (deadlineAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      const next = deadlineAt - Date.now();
      setRemainingMs(next);
      if (next <= 0) {
        window.clearInterval(timer);
        if (!expiredNotifiedRef.current) {
          expiredNotifiedRef.current = true;
          onExpire();
        }
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deadlineAt, exempted, onExpire]);

  if (exempted) return <span>本周期截止已解除</span>;
  if (remainingMs <= 0) return <span className="negative">已截止</span>;
  return <span>剩余：{formatClockCountdown(remainingMs)}</span>;
}

export function ChildApp({ me, refresh }: { me: NonNullable<Me>; refresh: () => void }) {
  const [dash, setDash] = useState<any>({ tasks: [], rewards: [], achievements: [], balance: 0 });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [checkView, setCheckView] = useState("home");
  const focused = checkView !== "home";
  useEffect(() => { setCheckView("home"); }, [dash?.growth?.day]);
  const [wallFilter, filterWall] = useState("全部");
  const [activeTab, setActiveTab] = useState<"tasks" | "partner" | "rewards" | "warehouse">("tasks");
  useEffect(() => { try { localStorage.removeItem("task-wall-schedule:" + me.id); } catch { /* Storage disabled */ } }, [me.id]);
  const [taskOrderIds, setTaskOrderIds] = useState<string[]>([]);
  const [dragTaskId, setDragTaskId] = useState("");
  const [dragTargetId, setDragTargetId] = useState("");
  const [historyIncomplete, setHistoryIncomplete] = useState(false);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [warehouse, setWarehouse] = useState<WarehouseItem[]>([]);
  const [warehouseAchievements, setWarehouseAchievements] = useState<any[]>([]);
  const [warehouseTab, setWarehouseTab] = useState<"rewards" | "achievements">("rewards");
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [achievementTipId, setAchievementTipId] = useState("");
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const loadDashLockRef = useRef<Promise<void> | null>(null);
  const dailyReviewEntryRef = useRef(true);
  const taskOrderRef = useRef<string[]>([]);
  const taskOrderSavingRef = useRef(false);
  const dragTimerRef = useRef<number | null>(null);
  const dragStateRef = useRef<{ taskId: string; group: string; required: boolean; activated: boolean; previous: string[]; startX: number; startY: number } | null>(null);
  const pollingRef = useRef<number | null>(null);
  const [round, setRound] = useState<{ ids: string[]; later: string[]; total: number } | null>(null);
  const roundTitle = useRef<HTMLHeadingElement>(null);
  const [readTitles, setReadTitles] = useState(false);
  useEffect(() => () => { if (readTitles) window.speechSynthesis?.cancel(); }, [readTitles]);
  const returnTask = useRef("");
  const tokens = useRef(new Map<string, string>());
  const [habit, setHabit] = useState("");
  const [stats, setStats] = useState<any>(null);

  async function loadWarehouse() {
    setWarehouse(await api<WarehouseItem[]>("/warehouse").catch(() => []));
    setWarehouseAchievements(await api<any[]>("/warehouse/achievements").catch(() => []));
  }

  async function togglePin(kind: "task" | "reward", item: any) {
    const itemId = item.isPinned ? null : item.id;
    await run(
      `pin:${kind}:${item.id}`,
      () => api(`/child-pins/${kind}`, { method: "PATCH", body: JSON.stringify({ itemId }) }),
      itemId ? "已置顶" : "已取消置顶"
    );
  }

  function pinButton(kind: "task" | "reward", item: any) {
    const busyId = busy === `pin:${kind}:${item.id}`;
    return (
      <button
        type="button"
        className={`icon pin-action ${item.isPinned ? "is-pinned" : ""}`}
        title={item.isPinned ? "取消置顶" : "置顶"}
        disabled={busyId}
        onClick={() => void togglePin(kind, item)}
      >
        <Pin size={18} />
      </button>
    );
  }

  function rewardProgress(reward: any) {
    const cost = Number(reward.cost_points || 0);
    const current = Number(dash.balance || 0);
    const complete = cost <= 0 || current >= cost;
    const percent = cost <= 0 ? 100 : Math.min(100, Math.max(0, (current / cost) * 100));
    return (
      <div className={`reward-progress ${complete ? "is-complete" : ""}`}>
        <div>
          <span>兑换进度</span>
          <strong>{current}/{cost} 积分</strong>
        </div>
        <div className="progress-track" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </div>
      </div>
    );
  }

  function clearTaskWallDragTimer() {
    if (dragTimerRef.current !== null) window.clearTimeout(dragTimerRef.current);
    dragTimerRef.current = null;
  }

  function moveTaskWallTask(targetId: string) {
    const state = dragStateRef.current;
    if (!state || state.taskId === targetId) return;
    setTaskOrderIds((current) => {
      const from = current.indexOf(state.taskId);
      const to = current.indexOf(targetId);
      if (from < 0 || to < 0) return current;
      const next = [...current];
      next.splice(from, 1);
      next.splice(to, 0, state.taskId);
      taskOrderRef.current = next;
      return next;
    });
  }

  async function saveTaskWallOrder(next: string[], previous: string[]) {
    taskOrderSavingRef.current = true;
    try {
      const result = await api<{ taskIds: string[] }>("/child-task-wall-order", { method: "PATCH", body: JSON.stringify({ taskIds: next }) });
      taskOrderRef.current = result.taskIds;
      setTaskOrderIds(result.taskIds);
      setMessage("任务顺序已保存");
      await loadDashboard();
    } catch (err) {
      taskOrderRef.current = previous;
      setTaskOrderIds(previous);
      setError(err instanceof Error ? err.message : "任务顺序保存失败");
    } finally {
      taskOrderSavingRef.current = false;
    }
  }

  function endTaskWallDrag(save: boolean) {
    const state = dragStateRef.current;
    clearTaskWallDragTimer();
    dragStateRef.current = null;
    setDragTaskId("");
    setDragTargetId("");
    if (!state || !state.activated) return;
    const next = taskOrderRef.current;
    if (!save) {
      taskOrderRef.current = state.previous;
      setTaskOrderIds(state.previous);
      return;
    }
    if (next.join("|") !== state.previous.join("|")) void saveTaskWallOrder(next, state.previous);
  }

  function startTaskWallDrag(event: PointerEvent<HTMLElement>, task: any, group: string) {
    if (event.button !== 0 || (event.target as Element).closest("button, input, select, textarea, a")) return;
    const state = { taskId: task.id, group, required: Number(task.is_required) !== 0, activated: false, previous: taskOrderRef.current, startX: event.clientX, startY: event.clientY };
    dragStateRef.current = state;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragTimerRef.current = window.setTimeout(() => {
      if (dragStateRef.current !== state) return;
      state.activated = true;
      setDragTaskId(task.id);
    }, 450);
  }

  function moveTaskWallDrag(event: PointerEvent<HTMLElement>) {
    const state = dragStateRef.current;
    if (!state) return;
    if (!state.activated) {
      if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > 8) {
        clearTaskWallDragTimer();
        dragStateRef.current = null;
      }
      return;
    }
    event.preventDefault();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-wall-task-id]");
    if (!target || target.dataset.wallGroup !== state.group || target.dataset.wallRequired !== (state.required ? "1" : "0")) return;
    const targetId = target.dataset.wallTaskId || "";
    if (targetId && targetId !== state.taskId) {
      setDragTargetId(targetId);
      moveTaskWallTask(targetId);
    }
  }

  function sortButtons(task: any) {
    const peers = sortedTasks.filter((t) => t.taskSetId === task.taskSetId && t.is_required === task.is_required);
    const index = peers.indexOf(task);
    if (peers.length < 2) return null;
    return (
      <div className="actions">
        {[-1, 1].map((step) => {
          const other = peers[index + step];
          const label = step < 0 ? "上移" : "下移";
          return (
            <button
              key={label}
              className="secondary"
              aria-label={label + task.title}
              disabled={!other}
              onClick={(event) => {
                if (taskOrderSavingRef.current) return;
                const next = [...taskOrderIds];
                const from = next.indexOf(task.id);
                const to = next.indexOf(other.id);
                if (from < 0 || to < 0) return;
                [next[from], next[to]] = [next[to], next[from]];
                event.currentTarget.closest("article")?.focus();
                void saveTaskWallOrder(next, taskOrderIds);
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
    );
  }

  function renderTaskCard(task: any, pinned = false, sortGroup = "") {
    const now = Date.now();
    const deadlineAt = task.deadlineAt ? Date.parse(task.deadlineAt) : NaN;
    const resetAt = task.resetAt ? Date.parse(task.resetAt) : NaN;
    const deadlineActive = Number.isFinite(deadlineAt) && (!Number.isFinite(resetAt) || now < resetAt);
    const deadlineLocked = !task.submissionDeadlineExempted && (
      (deadlineActive && deadlineAt <= now) ||
      (task.submitLockReason === "deadline" && (!Number.isFinite(resetAt) || now < resetAt))
    );
    const limited = task.onLeave || deadlineLocked || (task.submitLockReason !== "deadline" && !task.canSubmit);
    const busyId = busy === "task:" + task.id;
    const points = (task.point_type === "earn" ? "+" : "-") + task.points;
    const isRequired = task.is_required === 1;
    const sortable = !!sortGroup && !pinned;
    return (
      <article
        tabIndex={-1}
        data-task-card={pinned ? undefined : task.id}
        className={["task-card", "wall-card", pinned ? "pinned-card" : "", limited ? "is-muted" : "", isRequired ? "required-card" : "", sortable ? "is-sortable" : "", dragTaskId === task.id ? "is-dragging" : "", dragTargetId === task.id ? "is-drag-target" : ""].filter(Boolean).join(" ")}
        key={task.id}
        data-wall-task-id={sortable ? task.id : undefined}
        data-wall-group={sortable ? sortGroup : undefined}
        data-wall-required={sortable ? (isRequired ? "1" : "0") : undefined}
        onPointerDown={sortable ? (event) => startTaskWallDrag(event, task, sortGroup) : undefined}
        onPointerMove={sortable ? moveTaskWallDrag : undefined}
        onPointerUp={sortable ? () => endTaskWallDrag(true) : undefined}
        onPointerCancel={sortable ? () => endTaskWallDrag(false) : undefined}
      >
        <div className="card-head wall-card-head with-pin">
          {icon(task.icon_type, task.icon_value, task.title)}
          <div>
            <strong>{task.title}</strong>
            <small>{formatPeriod(task.period)}</small>
          </div>
          {pinButton("task", task)}
        </div>
        {readTitles && (
          <button
            className="secondary"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              speechSynthesis.cancel();
              const speech = new SpeechSynthesisUtterance(task.title);
              speech.lang = "zh-CN";
              speech.onerror = (e) => {
                if (e.error !== "canceled" && e.error !== "interrupted") setError("当前设备无法朗读，请检查语音设置");
              };
              speechSynthesis.speak(speech);
            }}
          >
            朗读任务名
          </button>
        )}
        {task.description && <small className="card-description">{task.description}</small>}
        {task.submissionStatus && (
          <strong>
            {task.submissionStatus === "rejected"
              ? (task.onLeave && task.period === "daily" ? "已驳回，无需重做" : "需重做") + (task.rejectionNote ? " · " + task.rejectionNote : "")
              : task.submissionStatus === "approved"
                ? "已通过"
                : "已提交，等待审核"}
          </strong>
        )}
        <div className="card-meta">
          <span className={task.point_type === "earn" ? "positive" : "negative"}>{points} 积分</span>
          <span>{task.usedCount}/{task.limitCount} 次</span>
          {task.taskSetTitle && <span className="required-tag">任务集：{task.taskSetTitle}</span>}
          {isRequired && !(task.onLeave && task.period === "daily") && <span className="required-tag">须完成{task.required_count || 1}次</span>}
          {task.requiredPenaltyExempted && <span className="exempted-tag">已豁免</span>}
          {task.submissionDeadlineExempted && <span className="exempted-tag">截止已解除</span>}
          <span>{task.periodKey}</span>
          {deadlineActive && <span>截止：{task.localDeadlineAt || formatTime(task.deadlineAt)}</span>}
          {deadlineActive && (
            <DeadlineCountdown
              deadlineAt={deadlineAt}
              exempted={Boolean(task.submissionDeadlineExempted)}
              onExpire={() => void loadDashboard()}
            />
          )}
        </div>
        {sortable && sortButtons(task)}
        {task.helpStatus === "pending" ? (
          <span role="status">已求助，等待家长回应</span>
        ) : (
          <details onPointerDown={(event) => event.stopPropagation()}>
            <summary>{task.helpStatus === "received" ? "家长已收到 · 再次求助" : "需要帮忙"}</summary>
            <div className="actions">
              {["看不懂步骤", "缺少物品", "需要一起做"].map((reason) => (
                <button
                  key={reason}
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => run("help:" + task.id, () => api("/task-submissions/help", { method: "POST", body: JSON.stringify({ taskId: task.id, reason }) }), "已向家长求助")}
                >
                  {reason}
                </button>
              ))}
            </div>
          </details>
        )}
        <button disabled={limited || !!busy} className="primary card-action" onClick={() => submitTask(task)}>
          {busyId ? "提交中..." : task.onLeave ? "今日请假" : limited ? (deadlineLocked ? formatReset(task.resetAt, "距提交解锁", "已截止") : formatReset(task.resetAt)) : "提交完成"}
        </button>
      </article>
    );
  }

  function renderRewardCard(reward: any, pinned = false) {
    const limited = !reward.canRedeem;
    const disabled = dash.balance < reward.cost_points || limited || !!reward.soldOut || !!reward.missingTasks?.length || busy === "reward:" + reward.id;
    return (
      <article className={["mini-card", "wall-card", "reward-wall-card", pinned ? "pinned-card" : "", disabled ? "is-muted" : ""].filter(Boolean).join(" ")} key={reward.id}>
        <div className="card-head wall-card-head with-pin">
          {icon(reward.icon_type, reward.icon_value, reward.title)}
          <div>
            <strong>{rewardDisplayTitle(reward)}</strong>
            <small>{formatPeriod(reward.limit_period)}</small>
          </div>
          {pinButton("reward", reward)}
        </div>
        {reward.description && <small className="card-description">{reward.description}</small>}
        <div className="card-meta">
          <span className="cost"><Coins size={16} />{reward.cost_points} 积分</span>
          {reward.limitCount !== null && <span>{reward.usedCount}/{reward.limitCount} 次</span>}
        </div>
        {rewardProgress(reward)}
        {dash.balance < reward.cost_points && <small>还差 {reward.cost_points - dash.balance} 分</small>}
        {reward.missingTasks?.map((task: any, i: number) => (
          <small key={i}>
            {task.title}还差 {task.required_count - task.completed} 次
            {task.taskId && (
              <button
                className="secondary"
                onClick={() => {
                  setRound(null);
                  setActiveTab("tasks");
                  requestAnimationFrame(() => {
                    const el = document.querySelector<HTMLElement>('[data-task-card="' + CSS.escape(task.taskId) + '"]');
                    el?.focus();
                    el?.scrollIntoView({ block: "center" });
                  });
                }}
              >
                查看任务
              </button>
            )}
          </small>
        ))}
        {!!reward.soldOut && <small>库存不足</small>}
        <button className="secondary card-action" disabled={disabled} onClick={() => redeem(reward)}>
          {busy === "reward:" + reward.id ? "兑换中..." : limited ? formatReset(reward.resetAt) : disabled ? "暂不可兑换" : "兑换"}
        </button>
      </article>
    );
  }

  const taskRows = dash.tasks || [];
  const taskSets = dash.taskSets || [];
  const rewardRows = dash.rewards || [];

  const pinnedReward = activeTab==="rewards" && rewardRows.find((reward: any) => reward.isPinned);

  const taskOrderRanks = new Map(taskOrderIds.map((taskId, index) => [taskId, index]));
  const sortedTasks = [...taskRows].sort((a: any, b: any) => {
    const required = Number(b.is_required || 0) - Number(a.is_required || 0);
    if (required) return required;
    return (taskOrderRanks.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (taskOrderRanks.get(b.id) ?? Number.MAX_SAFE_INTEGER);
  });
  const taskOrderKey = taskRows.map((task: any) => task.id + ":" + (task.wallSortOrder ?? "")).join("|");
  const visibleTasks = sortedTasks.filter((t:any)=>wallFilter==="全部" || (wallFilter==="待打卡" ? t.canSubmit : t.submissionStatus===(wallFilter==="待审核"?"pending":"approved")));
  const pinnedTask = activeTab === "tasks" && visibleTasks.find((task: any) => task.isPinned);
  const groupedTaskIds = new Set(taskSets.flatMap((set: any) => set.taskIds || []));
  const taskById = new Map(taskRows.map((task: any) => [task.id, task]));
  const currentTask = round?.ids.map((id) => taskById.get(id)).find(Boolean) as any;

  function startRound() {
    const ordered = taskSets.flatMap((set: any) => sortedTasks.filter((t) => t.taskSetId === set.id).map((t) => t.id));
    const ids = roundTaskIds(ordered, sortedTasks);
    setRound({ ids, later: [], total: ids.length });
  }

  function advance(id: string, later = false) {
    returnTask.current = id;
    setRound((prev) => prev && ({ ...prev, ids: prev.ids.filter((key) => key !== id), later: later ? [...prev.later, id] : prev.later }));
  }

  useEffect(() => {
    if (round) roundTitle.current?.focus();
    else if (returnTask.current) {
      const target = document.querySelector<HTMLElement>('[data-task-card="' + CSS.escape(returnTask.current) + '"]');
      (target || document.getElementById("start-round"))?.focus();
      returnTask.current = "";
    }
  }, [round, currentTask?.id]);

  useEffect(() => {
    if (!habit) return;
    let active = true;
    api("/child-progress?taskId=" + encodeURIComponent(habit))
      .then((data) => { if (active) setStats(data); })
      .catch(() => { if (active) setStats({ error: true }); });
    return () => { active = false; };
  }, [habit, dash]);


  function loadDashboard() {
    if (!loadDashLockRef.current) loadDashLockRef.current = readDashboard();
    return loadDashLockRef.current;
  }

  async function reloadAfterGrowth() {
    // A poll started before the write cannot confirm its result.
    if (loadDashLockRef.current) await loadDashLockRef.current;
    await loadDashboard();
  }

  async function readDashboard() {
    try {
      const dailyReviewEntry = dailyReviewEntryRef.current;
      const dashData = await api<any>(`/dashboard/child${dailyReviewEntry ? "?dailyReviewEntry=1" : ""}`);
      setDash(dashData);
      if (dailyReviewEntry) dailyReviewEntryRef.current = false;
    } catch {
      setError("加载数据失败，可点击重试");
    } finally {
      setDashboardLoading(false);
      loadDashLockRef.current = null;
    }
  }

  async function load() {
    await loadDashboard();
  }

  useEffect(() => {
    void loadDashboard();
    pollingRef.current = window.setInterval(() => void loadDashboard(), REFRESH_INTERVAL_MS);
    function onVisibility() {
      if (document.hidden) {
        if (pollingRef.current !== null) { window.clearInterval(pollingRef.current); pollingRef.current = null; }
      } else if (pollingRef.current === null) {
        void loadDashboard();
        pollingRef.current = window.setInterval(() => void loadDashboard(), REFRESH_INTERVAL_MS);
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (pollingRef.current !== null) { window.clearInterval(pollingRef.current); pollingRef.current = null; }
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (activeTab === "warehouse") void loadWarehouse();
  }, [activeTab]);


  useEffect(() => {
    if (dragStateRef.current || taskOrderSavingRef.current) return;
    const next = [...taskRows].sort((a: any, b: any) => {
      const required = Number(b.is_required || 0) - Number(a.is_required || 0);
      if (required) return required;
      const aOrder = a.wallSortOrder ?? Number.MAX_SAFE_INTEGER;
      const bOrder = b.wallSortOrder ?? Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder;
    }).map((task: any) => task.id);
    taskOrderRef.current = next;
    setTaskOrderIds(next);
  }, [taskOrderKey]);


  useEffect(() => {
    if (ledgerOpen) void api<LedgerResponse>("/points/ledger").then((data) => setLedger(data.items)).catch(() => setLedger([]));
  }, [dash, ledgerOpen]);

  async function openLedger() {
    const data = await api<LedgerResponse>("/points/ledger").catch(() => ({ items: [], timezoneOffsetMinutes: 480, timezoneLabel: "UTC+08:00" }));
    setLedger(data.items);
    setHistoryIncomplete("historyIncomplete" in data && !!data.historyIncomplete);
    setLedgerOpen(true);
  }

  async function run(id: string, action: () => Promise<void>, note: string) {
    setBusy(id);
    setError("");
    try {
      await action();
      setMessage(note);
      await load();
      window.dispatchEvent(new CustomEvent("app:refresh-notifications"));
    } catch (err) {
      if (id.startsWith("reward:") || id.startsWith("task:")) await loadDashboard();
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy("");
    }
  }

  async function setAchievementHidden(item: any, hidden: boolean) {
    await run(`achievement:${item.id}`, () => api(`/child-achievements/${item.id}/visibility`, { method: "PATCH", body: JSON.stringify({ hidden }) }), hidden ? "称号已隐藏" : "称号已展示");
    await loadWarehouse();
  }

  async function submitTask(task: any) {
    if (!window.confirm(`确认提交任务“${task.title}”？`)) return;
    const key = task.id + ":" + task.periodKey;
    const token = tokens.current.get(key) || Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    tokens.current.set(key, token);
    await run("task:" + task.id, async () => {
      await api("/task-submissions", { method: "POST", body: JSON.stringify({ taskId: task.id, token }) });
      tokens.current.delete(key);
      if (round) advance(task.id);
    }, "已交给家长，等待审核");
  }

  async function redeem(reward: any) {
    if (!window.confirm(`确认兑换“${reward.title}”？将扣除 ${reward.cost_points} 积分。`)) return;
    await run(`reward:${reward.id}`, () => api("/reward-redemptions", { method: "POST", body: JSON.stringify({ rewardId: reward.id }) }), "奖励已兑换，等待家长核销");
  }

  async function clearRedeemedWarehouse() {
    if (!window.confirm("确认清理仓库内已核销奖励的显示？历史记录和积分不会删除。")) return;
    await run("warehouse:clear", () => api("/warehouse/clear-redeemed", { method: "PATCH", body: JSON.stringify({}) }), "已清理已核销奖励");
    await loadWarehouse();
  }

  const dailyReview = dash.dailyReview as DailyReview | null | undefined;
  const dailyReviewPraise = dailyReview?.praiseItems || [];
  const dailyReviewDeductions = (dailyReview?.items || []).filter((item) => Number(item.amount) < 0 && ["criticism", "task_required_penalty"].includes(item.source_type));
  const dailyReviewOther = (dailyReview?.items || []).filter((item) => item.source_type !== "praise" && !dailyReviewDeductions.includes(item));

  async function acknowledgeDailyReview() {
    if (!dailyReview) return;
    setBusy("daily-review:acknowledge");
    setError("");
    try {
      await api("/child-daily-review/acknowledge", { method: "PATCH", body: JSON.stringify({ reviewDate: dailyReview.reviewDate }) });
      setDash((current: any) => ({ ...current, dailyReview: null }));
      setMessage("昨日表现已签收，消息中心已同步更新");
      window.dispatchEvent(new CustomEvent("app:refresh-notifications"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "签收失败，请重试");
    } finally {
      setBusy("");
    }
  }

  if (dashboardLoading) return <div className="loading">加载中...</div>;

  return (
    <Shell
      me={me}
      refresh={refresh}
      onQuickAction={() => void loadDashboard()}
      navigation={[
        { value: "tasks", label: "今日", icon: <ClipboardCheck /> },
        { value: "rewards", label: "奖励", icon: <Gift /> },
        ...(dash.growth && !dash.growth.settings.off ? [{value:"partner",label:"伙伴",icon:<PawPrint/>}] : []),
        { value: "warehouse", label: "仓库", icon: <Package /> },
      ]}
      activeNavigation={activeTab}
      onNavigate={(value) => {if(value!=="tasks")setRound(null);setCheckView("home");setActiveTab(value as typeof activeTab)}}
    >
      {!focused && <section className="hero-band child slim-header">
        <div>
          <h1>{me.displayName}</h1>
        </div>
        {dash.aiGreeting
          ? <p className="ai-greeting">{dash.aiGreeting}{dash.aiRefreshPending ? ` · ${dash.aiGreetingDate || ""} 等待更新` : ""}</p>
          : dash.aiRefreshPending ? <p className="ai-greeting muted">AI 寄语等待更新</p> : null
        }
        <button className="metric large clickable" onClick={() => void openLedger()}>
          <Star />
          <strong>{dash.balance}</strong>
          <span>积分</span>
        </button>
      </section>}
      <FeedbackToast message={message} error={error} onDismiss={() => { setMessage(""); setError(""); }} />
      {error && <div className="actions" style={{ justifyContent: "center", marginBottom: "0.5rem" }}><button className="secondary" onClick={() => void load()}>重试</button></div>}

      {activeTab !== "partner" && !ledgerOpen && dash.growth?.active && !dash.growth.settings.off && (
        <PocketPartner key={me.id+dash.growth.day+dash.growth.active+activeTab}
          g={dash.growth} childId={me.id} reload={reloadAfterGrowth}
          openHouse={() => { setCheckView("home"); setRound(null); setActiveTab("partner"); }} />
      )}
      {dash.growth && !round && ((activeTab==="tasks") || activeTab==="partner") && <Growth view={checkView} setView={setCheckView} key={me.id+dash.growth.day+activeTab} dash={dash} reload={reloadAfterGrowth} house={activeTab==="partner"&&!dash.growth.settings.off}/>}
{activeTab==="warehouse" &&       <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-title"><Award /><h2>成就墙</h2><small>已展示 {dash.achievements.length}/3</small></div>
        <div className="cards scroll-list">
          {dash.achievements.length ? dash.achievements.map((item: any) => (
            <article className="achievement achievement-title-only" key={item.id}>
              <button type="button" className="achievement-trigger" onClick={() => setAchievementTipId((current) => current === item.id ? "" : item.id)}>
                {icon(item.icon_type, item.icon_value, item.title)}
                <strong>{item.title}</strong>
              </button>
              <button type="button" className="icon" title="隐藏称号" disabled={busy === `achievement:${item.id}`} onClick={() => void setAchievementHidden(item, true)}><EyeOff size={16} /></button>
              {achievementTipId === item.id && <span className="achievement-tooltip">{item.description || "已解锁"}</span>}
            </article>
          )) : <Empty text="完成任务后会解锁称号" />}
        </div>
      </section>}

      {(pinnedTask || pinnedReward) && !round && !focused && (
        <section className="pinned-strip is-single" aria-label="置顶任务和奖励">
          {pinnedTask && (
            <div className="pinned-slot">
              <div className="pinned-slot-title"><ClipboardCheck size={18} /><span>置顶任务</span></div>
              {renderTaskCard(pinnedTask, true)}
            </div>
          )}
          {pinnedReward && (
            <div className="pinned-slot">
              <div className="pinned-slot-title"><Gift size={18} /><span>我的心愿</span></div>

              {renderRewardCard(pinnedReward, true)}
            </div>
          )}
        </section>
      )}

      {activeTab==="rewards" && dash.growth?.unavailableWish && <p>之前的心愿暂不可用，可重新固定。</p>}
      {activeTab === "tasks" && !focused && (
        <div className="grid">
          <section className="panel child-panel">
            <div className="panel-title task-wall-title">
              {!round && <select aria-label="任务状态" value={wallFilter} onChange={e=>filterWall(e.target.value)}>
                {["全部","待打卡","待审核","已完成"].map(x=><option key={x}>{x}</option>)}
              </select>}
              <ClipboardCheck /><h2>任务墙</h2>{!round && <small className="task-wall-sort-hint">长按或用按钮排序</small>}
              {!round && dash.growth && !dash.growth.settings.pauseGuide &&
                <button className="secondary" onClick={()=>setCheckView("list")}>紧凑清单</button>}
              {typeof speechSynthesis !== "undefined" && (
                <label className="toggle">
                  <input type="checkbox" checked={readTitles} onChange={(e) => setReadTitles(e.target.checked)} />
                  <span>朗读按钮</span>
                </label>
              )}
              {!round && (!dash.growth || dash.growth.settings.pauseGuide) && <button id="start-round" className="secondary" disabled={!sortedTasks.some((t) => t.canSubmit)} onClick={startRound}>逐项打卡</button>}
            </div>
            {round ? (
              <section className="stack round-view">
                <h3 tabIndex={-1} ref={roundTitle}>{currentTask ? "第 " + (round.total - round.ids.length + 1) + " 项，共 " + round.total + " 项 · " + currentTask.title : "本轮已看完"}</h3>
                {currentTask && renderTaskCard(currentTask)}
                <div className="actions">
                  {currentTask && <button disabled={!!busy} className="secondary" onClick={() => advance(currentTask.id, true)}>稍后做</button>}
                  {!!round.later.length && <button disabled={!!busy} className="secondary" onClick={() => setRound({ ...round, ids: [...round.later, ...round.ids], later: [] })}>回看稍后做（{round.later.length}）</button>}
                  <button className="secondary" disabled={!!busy} onClick={() => { returnTask.current = currentTask?.id || returnTask.current; setRound(null); }}>返回任务墙</button>
                </div>
              </section>
            ) : (
              <div className="child-tab-list stack">
                {taskSets.map((set: any) => {
                  const members = visibleTasks.filter((task: any) => task.taskSetId === set.id);
                  if (!members.length) return null;
                  const progress = set.progress || {};
                  const done = Number(progress.completed || 0);
                  const total = Number(progress.total ?? members.length);
                  const pending = Number(progress.pending ?? (Array.isArray(progress.members) ? progress.members.filter((m: any) => !m.done && m.pending > 0).length : 0));
                  const bonusPoints = Number(set.bonusPoints ?? set.bonus_points ?? 0);
                  const periodLabel = set.windowType === "daily" ? "今日" : set.windowType === "monthly" ? "本月" : "本周";
                  const statusLabel = progress.bonusAwarded ? "已集齐并发放额外奖励" : done >= total && total > 0 ? "已集齐" : "进行中";
                  return (
                    <section className="panel task-set-wall" key={set.id}>
                      <div className="panel-title">
                        {icon(set.icon_type, set.icon_value, set.title)}
                        <div>
                          <h2>{set.title}</h2>
                          <small>
                            {periodLabel} · {statusLabel}
                            {bonusPoints > 0 ? ` · 集齐额外 +${bonusPoints} 积分` : ""}
                          </small>
                        </div>
                      </div>
                      {total > 0 && (
                        <div className="task-set-progress" role="progressbar" aria-label={`${set.title}进度`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
                          <div>
                            <strong>已完成 {done}/{total} 项</strong>
                            {pending > 0 && <span>待审核 {pending} 项</span>}
                          </div>
                          <div className="task-set-progress-track">
                            <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
                            <i style={{ width: `${total ? (Math.min(pending, Math.max(0, total - done)) / total) * 100 : 0}%` }} />
                          </div>
                        </div>
                      )}
                      {set.description && <p className="card-description">{set.description}</p>}
                      <div className="wall-grid">{members.map((task: any) => renderTaskCard(task, false, "set:" + set.id))}</div>
                    </section>
                  );
                })}
                {visibleTasks.filter((task: any) => !groupedTaskIds.has(task.id)).length ? (
                  <section className="wall-grid">
                    {visibleTasks.filter((task: any) => !groupedTaskIds.has(task.id)).map((task: any) => renderTaskCard(task, false, "ungrouped"))}
                  </section>
                ) : null}
                {!visibleTasks.length && <Empty text="暂无任务" />}
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === "tasks" && !round && !focused && (
        <section className="panel stack" style={{ marginTop: 16 }}>
          <div className="panel-title compact-title"><Star size={18} /><h2>我的每周进步</h2></div>
          <label className="field">
            <span>选择习惯</span>
            <select value={habit} onChange={(e) => { setHabit(e.target.value); setStats(null); }}>
              <option value="">选择一项习惯</option>
              {sortedTasks.map((t) => <option value={t.id} key={t.id}>{t.title}</option>)}
            </select>
          </label>
          {habit && (
            <div role="status" className="setting-section">
              {!stats ? "正在统计…" : stats.error ? "任务不可用或统计失败" : (
                <>
                  <p style={{ margin: 0 }}>本周 {daysText(stats.current)} · 上周 {daysText(stats.previous)} · {stats.incomplete ? "可核实周最佳" : "历史最佳"} {daysText(stats.best)}</p>
                  {stats.best != null && stats.current > stats.best && <strong>超过此前最佳！</strong>}
                  <small className="muted">按提交日期统计审核通过的天数，最佳取已结束的完整周。{stats.incomplete && "历史记录不全，已排除缺失的周。"}</small>
                </>
              )}
            </div>
          )}
        </section>
      )}

      {activeTab === "rewards" && (
        <section className="panel child-panel">
          <div className="panel-title"><Gift /><h2>奖励墙</h2></div>
          <div className="wall-grid child-tab-list">
            {rewardRows.length ? rewardRows.map((reward: any) => renderRewardCard(reward)) : <Empty text="暂无可兑换奖励" />}
          </div>
        </section>
      )}

      {activeTab === "warehouse" && (
        <section className="panel child-panel">
          <div className="panel-title compact-title">
            <Package /><h2>仓库</h2>
            {warehouseTab === "rewards" && <button className="secondary" disabled={!warehouse.some((item) => item.status === "redeemed")} onClick={() => void clearRedeemedWarehouse()}>一键清理已核销奖励</button>}
          </div>
          <Tabs value={warehouseTab} onChange={(value) => setWarehouseTab(value as "rewards" | "achievements")} options={[{ value: "rewards", label: "奖励" }, { value: "achievements", label: "成就" }]} />
          {warehouseTab === "rewards" ? (
            <div className="wall-grid warehouse-grid child-tab-list">
              {warehouse.length ? warehouse.map((item) => (
                <article className={`mini-card wall-card reward-wall-card warehouse-card ${item.status === "redeemed" ? "is-muted redeemed" : ""}`} key={item.id}>
                  <div className="card-head wall-card-head">
                    {icon(item.icon_type, item.icon_value, item.title)}
                    <div>
                      <strong>{rewardDisplayTitle(item)}</strong>
                      <small>{item.status === "redeemed" && item.redeemed_at ? `${new Date(item.redeemed_at).toLocaleDateString("zh-CN")}已核销` : "待家长核销"}</small>
                    </div>
                  </div>
                  {item.description && <small className="card-description">{item.description}</small>}
                  <div className="card-meta"><span className="cost"><Coins size={16} />{item.charged_points == null ? "实扣金额未知" : "已扣 " + item.charged_points + " 积分"}</span></div>
                </article>
              )) : <Empty text="仓库暂无奖励" />}
            </div>
          ) : (
            <div className="wall-grid warehouse-grid child-tab-list">
              {warehouseAchievements.length ? warehouseAchievements.map((item) => (
                <article className="mini-card wall-card warehouse-card" key={item.id}>
                  <div className="card-head wall-card-head">
                    {icon(item.icon_type, item.icon_value, item.title)}
                    <div>
                      <strong>{item.title}</strong>
                      <small>{item.description || "已隐藏"}</small>
                    </div>
                  </div>
                  <button className="secondary card-action" title={dash.achievements.length >= 3 ? "最多展示 3 个成就，请先隐藏一个" : undefined} disabled={busy === `achievement:${item.id}` || dash.achievements.length >= 3} onClick={() => void setAchievementHidden(item, false)}><Eye size={16} />展示</button>
                </article>
              )) : <Empty text="仓库暂无隐藏成就" />}
            </div>
          )}
        </section>
      )}


      {ledgerOpen && <LedgerModal historyIncomplete={historyIncomplete} title="我的积分清单" rows={ledger} onClose={() => setLedgerOpen(false)} />}

      {dailyReview && !focused && activeTab==="tasks" && (
        <details className="panel"><summary>昨日表现回顾</summary>
          <section className="panel daily-review-modal">
            <div className="panel-title daily-review-title"><Star /><div><h2>昨日表现回顾</h2><small>{dailyReview.reviewDate} · {dailyReview.timezoneLabel}</small></div></div>
            <p>
              {dailyReviewPraise.length ? "昨天你获得了 " + dailyReviewPraise.length + " 次表扬。" : dailyReview.totals.gained > 0 ? "昨天你获得了 " + dailyReview.totals.gained + " 积分。" : "一起看看昨天的记录。"}
              {sortedTasks.some((t) => t.canSubmit) ? "今天可以先做「" + sortedTasks.find((t) => t.canSubmit).title + "」。" : "今天的任务都处理好啦。"}
            </p>
            <div className="daily-review-totals">
              <span><small>净变化</small><strong className={dailyReview.totals.net >= 0 ? "positive" : "negative"}>{dailyReview.totals.net >= 0 ? "+" : ""}{dailyReview.totals.net}</strong></span>
              <span><small>获得</small><strong className="positive">+{dailyReview.totals.gained}</strong></span>
              <span><small>扣除/支出</small><strong className="negative">-{dailyReview.totals.deducted}</strong></span>
            </div>
            {!dailyReview.items.length && !dailyReview.notificationCount ? <p className="daily-review-empty">昨日无积分变化和消息。</p> : (
              <div className="daily-review-list">
                {dailyReviewDeductions.length > 0 && (
                  <section>
                    <h3 className="daily-review-deduction-title">昨日扣分 · {dailyReviewDeductions.length} 项</h3>
                    {dailyReviewDeductions.map((item) => (
                      <article className="daily-review-row deduction" key={item.id}>
                        <div><strong>{item.sourceLabel || item.note || item.sourceTypeLabel || "扣分"}</strong><small>{item.localCreatedAt || item.created_at}</small></div>
                        <span className="negative">{item.amount}</span>
                      </article>
                    ))}
                  </section>
                )}
                {dailyReviewPraise.length > 0 && (
                  <section>
                    <h3>表扬奖励 · {dailyReview.totals.praiseCount} 条</h3>
                    {dailyReviewPraise.map((item) => (
                      <article className="daily-review-row praise" key={item.id}>
                        <strong>{item.sourceLabel || item.note || "表扬"}</strong>
                        <span className="positive">+{item.amount}</span>
                      </article>
                    ))}
                  </section>
                )}
                {dailyReviewOther.length > 0 && (
                  <section>
                    <h3>积分变化</h3>
                    {dailyReviewOther.map((item) => (
                      <article className="daily-review-row" key={item.id}>
                        <div><strong>{item.sourceLabel || item.note || item.sourceTypeLabel || "积分变化"}</strong><small>{item.localCreatedAt || item.created_at}</small></div>
                        <span className={Number(item.amount) >= 0 ? "positive" : "negative"}>{Number(item.amount) >= 0 ? "+" : ""}{item.amount}</span>
                      </article>
                    ))}
                  </section>
                )}
                {!dailyReview.items.length && dailyReview.notificationCount > 0 && <p className="daily-review-empty">昨日没有积分变化；签收后将同步确认 {dailyReview.notificationCount} 条消息。</p>}
              </div>
            )}
            <button className="primary" disabled={busy === "daily-review:acknowledge"} onClick={() => void acknowledgeDailyReview()}>
              {busy === "daily-review:acknowledge" ? "签收中..." : "我知道了"}
            </button>
          </section>
        </details>
      )}
    </Shell>
  );
}
