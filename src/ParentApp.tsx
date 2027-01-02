import {FamilyGrowth} from "./Growth";
import { useEffect, useRef, useState } from "react";
import { Award, ClipboardCheck, Gift, KeyRound, MessageSquare, Plus, Printer, Star, Users } from "lucide-react";
import {
  CartoonReportResponse,
  Category,
  Child,
  FeedbackEvent,
  FeedbackTemplate,
  LedgerResponse,
  LedgerRow,
  Me,
  ParentAiServiceConfig,
  ParentDelegate,
  REFRESH_INTERVAL_MS,
  ReportContentSettings,
  Reward,
  Task,
  TaskSet,
  WarehouseItem
} from "./types/api";
import { api } from "./api/client";
import { EditDialog, Empty, FeedbackToast, Field } from "./components/UI";
import { LedgerModal } from "./components/LedgerModal";
import { Shell } from "./components/Shell";
import {
  PraiseCriticismPanel,
  RedemptionPanel,
  RequiredPenaltyExemptionPanel,
  ReviewPanel,
  Starter,
  SubmissionDeadlineExemptionPanel,
  TodayAdjustmentsPanel
} from "./parent/TodayPanels";
import { ChildEditForm, ChildManager, CreateChild, FeedbackRecallDialog, RefundRewardDialog } from "./parent/FamilyPanels";
import {
  AchievementRuleFields,
  CategoryEditForm,
  CategoryOverview,
  CreateAchievement,
  CreateFeedbackTemplate,
  CreateReward,
  CreateTask,
  EditFeedbackForm,
  EditItemForm,
  FeedbackOverview,
  Overview,
  TaskSetsPanel
} from "./parent/RulesPanels";
import {
  CartoonReportDialog,
  ReportContentSettingsPanel,
  ReportDialog,
  cloneReportContentSettings
} from "./parent/ReportsPanels";
import {
  AiPreviewDialog,
  AiServicePanel,
  ConfigPortPanel,
  DelegateManager,
  EMPTY_AI_DRAFT,
  ParentAiServiceStoredConfig
} from "./parent/SettingsPanels";
import { ChildPicker, FormPanel } from "./parent/shared";

export {
  AchievementRuleFields,
  AiPreviewDialog,
  CartoonReportDialog,
  CategoryEditForm,
  CategoryOverview,
  ChildEditForm,
  ChildManager,
  ChildPicker,
  ConfigPortPanel,
  CreateAchievement,
  CreateChild,
  CreateFeedbackTemplate,
  CreateReward,
  CreateTask,
  DelegateManager,
  EditFeedbackForm,
  EditItemForm,
  FeedbackOverview,
  FeedbackRecallDialog,
  FormPanel,
  Overview,
  PraiseCriticismPanel,
  RedemptionPanel,
  RefundRewardDialog,
  ReportContentSettingsPanel,
  ReportDialog,
  RequiredPenaltyExemptionPanel,
  ReviewPanel,
  SubmissionDeadlineExemptionPanel,
  TaskSetsPanel
};

export function ParentApp({ me, refresh }: { me: NonNullable<Me>; refresh: () => void }) {
  const [children, setChildren] = useState<Child[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [taskSets, setTaskSets] = useState<TaskSet[]>([]);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [achievements, setAchievements] = useState<any[]>([]);
  const [feedbackTemplates, setFeedbackTemplates] = useState<FeedbackTemplate[]>([]);
  const [reportSettings, setReportSettings] = useState<ReportContentSettings>(() => cloneReportContentSettings());
  const [delegates, setDelegates] = useState<ParentDelegate[]>([]);
  const [dashboard, setDashboard] = useState<any>({ children: [], pendingSubmissions: [], pendingRedemptions: [] });
  const [reviewTarget, setReviewTarget] = useState("");
  const [activeTab, setActiveTab] = useState<"today" | "family" | "rules" | "reports" | "settings">("today");
  const [ledgerChild, setLedgerChild] = useState<{ id: string; display_name: string } | null>(null);
  const [refundChild, setRefundChild] = useState<Child | null>(null);
  const [refundRows, setRefundRows] = useState<WarehouseItem[]>([]);
  const [feedbackChild, setFeedbackChild] = useState<Child | null>(null);
  const [feedbackRows, setFeedbackRows] = useState<FeedbackEvent[]>([]);
  const [reportChild, setReportChild] = useState<Child | null>(null);
  const [editChild, setEditChild] = useState<Child | null>(null);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [historyIncomplete, setHistoryIncomplete] = useState(false);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);

  const [savedAiConfig, setSavedAiConfig] = useState<ParentAiServiceStoredConfig>({ ...EMPTY_AI_DRAFT });
  const [draftAiConfig, setDraftAiConfig] = useState<ParentAiServiceConfig>({ ...EMPTY_AI_DRAFT });
  const [draftAiApiKey, setDraftAiApiKey] = useState("");
  const [draftImageApiKey, setDraftImageApiKey] = useState("");
  const aiModelRequestRef = useRef(0);
  const [aiModels, setAiModels] = useState<string[]>([]);
  const [aiFetching, setAiFetching] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; error?: string; models?: string[] } | null>(null);
  const [selectedAiTestChildId, setSelectedAiTestChildId] = useState("");
  const [refreshingAi, setRefreshingAi] = useState(false);
  const [queueStatus, setQueueStatus] = useState("");
  const [aiPreviewing, setAiPreviewing] = useState<"" | "greeting" | "weeklyReport" | "monthlyReport">("");
  const [aiPreviewResult, setAiPreviewResult] = useState<{ title: string; text: string; cached: boolean } | null>(null);
  const [cartoonReportGenerating, setCartoonReportGenerating] = useState<"" | "weekly" | "monthly">("");
  const [cartoonReportResult, setCartoonReportResult] = useState<(CartoonReportResponse & { title: string }) | null>(null);
  const [aiConfigLoaded, setAiConfigLoaded] = useState(false);

  const [profileForm, setProfileForm] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
    operatorLabel: me.role === "child" ? "" : me.operatorLabel || ""
  });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({});

  const resetTapCount = useRef(0);
  const resetTapTimer = useRef<number | null>(null);
  const loadLockRef = useRef(false);
  const pollingRef = useRef<number | null>(null);
  const aiDraftInitializedRef = useRef(false);
  const aiDraftDirtyRef = useRef(false);
  const cartoonAbortRef = useRef<AbortController | null>(null);
  const resourceLoads = useRef(new Map<string, Promise<void>>());

  useEffect(() => {
    if (activeTab !== "settings" || refreshingAi) return;
    let stopped = false;
    let timer: number | undefined;
    async function checkQueue() {
      try {
        const { pending = 0, processing = 0, completed = 0, failed = 0 } = await api<Record<string, number>>("/parent/ai-service/refresh");
        if (stopped) return;
        setQueueStatus(
          pending + processing + completed + failed
            ? `本期文本任务 · 排队 ${pending} · 生成中 ${processing} · 已生成 ${completed} · 失败 ${failed}`
            : ""
        );
        if (pending || processing) timer = window.setTimeout(checkQueue, REFRESH_INTERVAL_MS);
      } catch {
        if (!stopped) setQueueStatus("暂时无法读取生成状态，重新进入设置可重试");
      }
    }
    void checkQueue();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeTab, refreshingAi]);

  function resetAiModels() {
    aiModelRequestRef.current++;
    setAiModels([]);
    setAiTestResult(null);
    setAiFetching(false);
    setAiTesting(false);
  }

  function syncAiDraft(nextConfig: ParentAiServiceStoredConfig) {
    resetAiModels();
    setDraftAiConfig({
      nickname: nextConfig.nickname || "",
      hideFreeText: !!nextConfig.hideFreeText,
      baseUrl: nextConfig.baseUrl,
      model: nextConfig.model,
      prompt: nextConfig.prompt,
      reportPrompt: nextConfig.reportPrompt || "",
      monthlyPrompt: nextConfig.monthlyPrompt || "",
      hasKey: nextConfig.hasKey,
      imageBaseUrl: nextConfig.imageBaseUrl || "",
      imageModel: nextConfig.imageModel || "gpt-image-2",
      imagePrompt: nextConfig.imagePrompt || "",
      imageSize: nextConfig.imageSize || "1248x1760",
      imageQuality: nextConfig.imageQuality || "low",
      imageFormat: nextConfig.imageFormat || "jpeg",
      imageN: nextConfig.imageN || 1,
      hasImageKey: nextConfig.hasImageKey || false
    });
    setDraftAiApiKey("");
    setDraftImageApiKey("");
    aiDraftInitializedRef.current = true;
    aiDraftDirtyRef.current = false;
  }

  function updateAiDraft(next: Partial<ParentAiServiceConfig>) {
    if (next.baseUrl !== undefined) resetAiModels();
    aiDraftDirtyRef.current = true;
    setDraftAiConfig((current) => ({ ...current, ...next }));
  }

  function updateAiApiKey(value: string) {
    resetAiModels();
    aiDraftDirtyRef.current = true;
    setDraftAiApiKey(value);
  }

  function updateImageApiKey(value: string) {
    aiDraftDirtyRef.current = true;
    setDraftImageApiKey(value);
  }

  async function loadAiModels(test = false) {
    const requestId = ++aiModelRequestRef.current;
    setAiFetching(!test);
    setAiTesting(test);
    setAiTestResult(null);
    setError("");
    try {
      const requestBody: { baseUrl: string; apiKey?: string } = { baseUrl: draftAiConfig.baseUrl };
      if (draftAiApiKey.trim()) requestBody.apiKey = draftAiApiKey.trim();
      const result = await api<{ ok?: boolean; models: string[] }>(test ? "/parent/ai-service/test" : "/parent/ai-service/models", {
        method: "POST",
        body: JSON.stringify(requestBody)
      });
      if (requestId !== aiModelRequestRef.current) return;
      setAiModels([...new Set(result.models)]);
      setAiTestResult({ ok: true, models: result.models });
    } catch (err) {
      if (requestId !== aiModelRequestRef.current) return;
      setAiModels([]);
      setAiTestResult({ ok: false, error: err instanceof Error ? err.message : "拉取失败" });
    } finally {
      if (requestId === aiModelRequestRef.current) {
        setAiFetching(false);
        setAiTesting(false);
      }
    }
  }

  async function saveAiConfig() {
    const nextApiKey = draftAiApiKey.trim();
    const nextImageApiKey = draftImageApiKey.trim();
    await run(async () => {
      const response = await api<Partial<ParentAiServiceStoredConfig>>("/parent/ai-service", {
        method: "PATCH",
        body: JSON.stringify({
          nickname: draftAiConfig.nickname,
          hideFreeText: draftAiConfig.hideFreeText,
          baseUrl: draftAiConfig.baseUrl,
          apiKey: nextApiKey || undefined,
          model: draftAiConfig.model,
          prompt: draftAiConfig.prompt,
          reportPrompt: draftAiConfig.reportPrompt,
          monthlyPrompt: draftAiConfig.monthlyPrompt,
          imageBaseUrl: draftAiConfig.imageBaseUrl,
          imageApiKey: nextImageApiKey || undefined,
          imageModel: draftAiConfig.imageModel,
          imagePrompt: draftAiConfig.imagePrompt,
          imageSize: draftAiConfig.imageSize,
          imageQuality: draftAiConfig.imageQuality,
          imageFormat: draftAiConfig.imageFormat,
          imageN: draftAiConfig.imageN
        })
      });
      const nextSaved: ParentAiServiceStoredConfig = {
        ...savedAiConfig,
        ...response,
        baseUrl: response.baseUrl ?? draftAiConfig.baseUrl,
        model: response.model ?? draftAiConfig.model,
        prompt: response.prompt ?? draftAiConfig.prompt,
        hasKey: (response.hasKey ?? savedAiConfig.hasKey) || !!nextApiKey,
        imageBaseUrl: response.imageBaseUrl ?? draftAiConfig.imageBaseUrl,
        imageModel: response.imageModel ?? draftAiConfig.imageModel,
        imagePrompt: response.imagePrompt ?? draftAiConfig.imagePrompt,
        imageSize: response.imageSize ?? draftAiConfig.imageSize,
        imageQuality: response.imageQuality ?? draftAiConfig.imageQuality,
        imageFormat: response.imageFormat ?? draftAiConfig.imageFormat,
        imageN: response.imageN ?? draftAiConfig.imageN,
        hasImageKey: (response.hasImageKey ?? savedAiConfig.hasImageKey) || !!nextImageApiKey,
        updatedAt: response.updatedAt ?? savedAiConfig.updatedAt
      };
      setSavedAiConfig(nextSaved);
      syncAiDraft(nextSaved);
    }, "AI 服务配置已保存");
  }

  async function refreshAiText() {
    setRefreshingAi(true);
    setError("");
    try {
      const result = await api<{ queued: number }>("/parent/ai-service/refresh", { method: "POST", body: JSON.stringify({}) });
      setMessage(result.queued ? `已加入 ${result.queued} 项生成任务` : "本期文本已排队或已有最新内容");
    } catch (err) {
      setError(err instanceof Error ? err.message : "刷新失败");
    } finally {
      setRefreshingAi(false);
    }
  }

  async function previewAiContent(type: "greeting" | "weeklyReport" | "monthlyReport", title: string, childId: string) {
    if (!childId) {
      setError("请先选择一个已启用 AI 的孩子");
      return;
    }
    setAiPreviewResult(null);
    setAiPreviewing(type);
    setError("");
    try {
      const result = await api<{ text: string; cached?: boolean }>("/parent/ai-service/preview", {
        method: "POST",
        body: JSON.stringify({ childId, type, saveCache: true })
      });
      if (!result.text) throw new Error("AI 未返回有效内容");
      setAiPreviewResult({ title, text: result.text, cached: result.cached !== false });
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI 预览失败");
    } finally {
      setAiPreviewing("");
    }
  }

  async function loadResource<T>(path: string, label: string, save: (value: T) => void) {
    const existing = resourceLoads.current.get(path);
    if (existing) return existing;
    const pending = api<T>(path)
      .then((value) => {
        save(value);
        setLoadErrors((previous) => {
          const next = { ...previous };
          delete next[path];
          return next;
        });
      })
      .catch(() => {
        setLoadErrors((previous) => ({ ...previous, [path]: label + "加载失败" }));
      })
      .finally(() => resourceLoads.current.delete(path));
    resourceLoads.current.set(path, pending);
    return pending;
  }

  async function loadDashboard() {
    await loadResource<any>("/dashboard/parent", "待办", setDashboard);
  }

  async function load() {
    if (loadLockRef.current) return;
    loadLockRef.current = true;
    try {
      await Promise.all([
        loadResource<Child[]>("/children", "孩子", setChildren),
        loadResource<Task[]>("/tasks", "任务", setTasks),
        loadResource<FeedbackTemplate[]>("/feedback-templates", "反馈条款", setFeedbackTemplates),
        loadDashboard()
      ]);
    } finally {
      loadLockRef.current = false;
    }
  }

  async function loadRules() {
    await Promise.all([
      loadResource<Task[]>("/tasks", "任务", setTasks),
      loadResource<Category[]>("/task-categories", "分类", setCategories),
      loadResource<TaskSet[]>("/task-sets", "任务集", setTaskSets),
      loadResource<Reward[]>("/rewards", "奖励", setRewards),
      loadResource<any[]>("/achievements", "成就", setAchievements),
      loadResource<FeedbackTemplate[]>("/feedback-templates", "反馈条款", setFeedbackTemplates)
    ]);
  }

  async function loadSettings() {
    await Promise.all([
      me.role === "parent" ? loadResource<ParentDelegate[]>("/parent/delegates", "协同账号", setDelegates) : Promise.resolve(),
      loadResource<ParentAiServiceStoredConfig>("/parent/ai-service", "AI 设置", (value) => {
        setSavedAiConfig(value);
        setAiConfigLoaded(true);
      })
    ]);
  }

  async function loadReportSettings() {
    await loadResource<ReportContentSettings>("/parent/report-settings", "报表设置", (value) => setReportSettings(cloneReportContentSettings(value)));
  }

  const workspaceErrors = Object.entries(loadErrors).filter(
    ([path]) =>
      ["/children", "/dashboard/parent", "/tasks", "/feedback-templates"].includes(path) ||
      (activeTab === "rules" && ["/task-categories", "/task-sets", "/rewards", "/achievements", "/feedback-templates"].includes(path)) ||
      (activeTab === "settings" && ["/parent/delegates", "/parent/ai-service"].includes(path)) ||
      (activeTab === "reports" && path === "/parent/report-settings")
  );

  async function refreshWorkspace() {
    setError("");
    await load();
    if (activeTab === "rules") await loadRules();
    if (activeTab === "settings") await loadSettings();
    if (activeTab === "reports") await loadReportSettings();
  }

  useEffect(() => {
    void load();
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
    if (activeTab === "rules") void loadRules();
    if (activeTab === "settings") void loadSettings();
    if (activeTab === "reports") void loadReportSettings();
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== "settings" || !aiConfigLoaded || aiDraftInitializedRef.current || aiDraftDirtyRef.current) return;
    syncAiDraft(savedAiConfig);
  }, [activeTab, aiConfigLoaded, savedAiConfig.baseUrl, savedAiConfig.model, savedAiConfig.prompt, savedAiConfig.hasKey, savedAiConfig.imageBaseUrl, savedAiConfig.imageModel, savedAiConfig.imagePrompt, savedAiConfig.hasImageKey]);

  useEffect(() => {
    if (ledgerChild) void loadLedger(ledgerChild);
  }, [dashboard, ledgerChild?.id]);

  useEffect(() => () => {
    if (resetTapTimer.current) window.clearTimeout(resetTapTimer.current);
  }, []);

  async function loadLedger(child: { id: string; display_name: string }) {
    setLedgerChild(child);
    const data = await api<LedgerResponse>(`/points/ledger?childId=${encodeURIComponent(child.id)}`).catch(() => ({ items: [], timezoneOffsetMinutes: 480, timezoneLabel: "UTC+08:00" }));
    setLedger(data.items);
    setHistoryIncomplete("historyIncomplete" in data && !!data.historyIncomplete);
  }

  async function run(action: () => Promise<void>, note: string) {
    setError("");
    try {
      await action();
      setMessage(note);
      await load();
      if (activeTab === "rules") await loadRules();
      if (activeTab === "settings") await loadSettings();
      window.dispatchEvent(new CustomEvent("app:refresh-notifications"));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
      return false;
    }
  }

  async function create(path: string, data: Record<string, unknown>, note: string) {
    return run(() => api(path, { method: "POST", body: JSON.stringify(data) }), note);
  }

  async function update(path: string, data: Record<string, unknown>, note: string) {
    return run(() => api(path, { method: "PATCH", body: JSON.stringify(data) }), note);
  }

  async function remove(path: string, note: string, confirmText: string) {
    if (!window.confirm(confirmText)) return;
    await run(() => api(path, { method: "DELETE" }), note);
  }

  async function saveReportSettings(type: keyof ReportContentSettings, sections: ReportContentSettings[keyof ReportContentSettings]) {
    setError("");
    try {
      const saved = await api<ReportContentSettings>("/parent/report-settings", {
        method: "PATCH",
        body: JSON.stringify({ [type]: sections })
      });
      setReportSettings(cloneReportContentSettings(saved));
      setMessage("报表内容设置已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "报表内容设置保存失败");
    }
  }

  async function clearCurrentConfig() {
    if (!window.confirm("确认清空当前任务、任务集、奖励、成就称号和表扬/批评条款？孩子账号和历史记录会完整保留。")) return;
    await run(() => api("/config/clear-current", { method: "POST", body: JSON.stringify({}) }), "当前配置已清空");
  }

  async function review(id: string, approved: boolean, completionLabel = "", note = "") {
    const success = await run(
      () => api(`/task-submissions/${id}/review`, { method: "PATCH", body: JSON.stringify({ approved, note, completionLabel }) }),
      approved ? "任务已通过，积分已发放" : "任务已驳回"
    );
    if (!success) await loadDashboard();
  }

  async function finishRedemption(id: string, action: "redeem" | "cancel") {
    await run(
      () => api(`/reward-redemptions/${id}/${action}`, { method: "PATCH", body: JSON.stringify({}) }),
      action === "redeem" ? "奖励已核销" : "兑换已取消并退回积分"
    );
  }

  async function saveChild(child: Child, data: any) {
    if (await run(() => api(`/children/${child.id}`, { method: "PATCH", body: JSON.stringify(data) }), "孩子账号已更新")) {
      setEditChild(null);
    }
  }

  async function toggleChild(child: Child) {
    const status = child.status === "active" ? "disabled" : "active";
    await run(() => api(`/children/${child.id}`, { method: "PATCH", body: JSON.stringify({ status }) }), status === "active" ? "孩子账号已启用" : "孩子账号已停用");
  }

  async function deleteChild(child: Child) {
    if (!window.confirm(`确认归档 ${child.display_name} 的账号？历史记录会保留。`)) return;
    await run(() => api(`/children/${child.id}`, { method: "DELETE" }), "孩子账号已归档");
  }

  async function resetProgress() {
    if (!import.meta.env.DEV) return;
    if (!window.confirm("确认清空当前家长全部孩子的积分、任务、奖励与成就进度？账号和配置会保留。")) return;
    await run(() => api("/testing/reset-parent-progress", { method: "POST", body: JSON.stringify({}) }), "测试进度已重置");
  }

  function tapHiddenReset() {
    if (!import.meta.env.DEV) return;
    if (resetTapTimer.current) window.clearTimeout(resetTapTimer.current);
    resetTapCount.current += 1;
    if (resetTapCount.current >= 5) {
      resetTapCount.current = 0;
      void resetProgress();
      return;
    }
    resetTapTimer.current = window.setTimeout(() => {
      resetTapCount.current = 0;
      resetTapTimer.current = null;
    }, 2000);
  }

  async function updateProfile(event: React.FormEvent) {
    event.preventDefault();
    if (profileForm.newPassword !== profileForm.confirmPassword) {
      setMessage("");
      setError("两次输入的新密码不一致");
      return;
    }
    await run(async () => {
      await api("/parent/profile", {
        method: "PATCH",
        body: JSON.stringify({
          currentPassword: profileForm.currentPassword,
          newPassword: profileForm.newPassword,
          operatorLabel: profileForm.operatorLabel
        })
      });
      setProfileForm((current) => ({ ...current, currentPassword: "", newPassword: "", confirmPassword: "" }));
    }, profileForm.newPassword ? "密码和称谓已更新" : "称谓已更新");
  }

  async function applyFeedback(data: { childId: string; templateId: string }) {
    await run(() => api(`/children/${data.childId}/feedback-events`, { method: "POST", body: JSON.stringify({ templateId: data.templateId }) }), "表扬与批评已记录");
  }

  async function exemptRequiredPenalty(data: { childId: string; taskId: string }) {
    await run(() => api(`/tasks/${data.taskId}/required-penalty-exemptions`, { method: "POST", body: JSON.stringify({ childId: data.childId }) }), "本周期必做扣分已豁免");
  }

  async function revokeRequiredPenaltyExemption(data: { childId: string; taskId: string; periodKey?: string }) {
    await run(() => api(`/tasks/${data.taskId}/required-penalty-exemptions`, { method: "DELETE", body: JSON.stringify({ childId: data.childId, periodKey: data.periodKey }) }), "本周期必做扣分豁免已撤销");
  }

  async function exemptSubmissionDeadline(data: { childId: string; taskId: string }) {
    await run(() => api(`/tasks/${data.taskId}/submission-deadline-exemptions`, { method: "POST", body: JSON.stringify({ childId: data.childId }) }), "本周期提交截止时间已解除");
  }

  async function revokeSubmissionDeadlineExemption(data: { childId: string; taskId: string }) {
    await run(() => api(`/tasks/${data.taskId}/submission-deadline-exemptions`, { method: "DELETE", body: JSON.stringify({ childId: data.childId }) }), "本周期提交截止时间解除已撤销");
  }

  function exportChildPrint(child: Child) {
    window.open(`/api/children/${encodeURIComponent(child.id)}/export-print`, "_blank", "noopener,noreferrer");
  }

  function exportChildReport(child: Child, period: "weekly" | "monthly") {
    window.open(`/api/children/${encodeURIComponent(child.id)}/report?period=${period}`, "_blank", "noopener,noreferrer");
  }

  function exportChildSchedulePrint(child: Child) {
    window.open(`/api/children/${encodeURIComponent(child.id)}/schedule-print`, "_blank", "noopener,noreferrer");
  }

  async function pollCartoonReport(job: CartoonReportResponse, title: string, signal: AbortSignal): Promise<{ job: CartoonReportResponse; aborted: boolean }> {
    if (!job.id || job.status === "completed" || job.status === "failed") {
      if (!signal.aborted) setCartoonReportResult({ ...job, title });
      return { job, aborted: signal.aborted };
    }
    let last: CartoonReportResponse = job;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (signal.aborted) return { job: last, aborted: true };
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 3000);
        signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
      });
      if (signal.aborted) return { job: last, aborted: true };
      const next = await api<CartoonReportResponse>(`/parent/ai-service/cartoon-report/${job.id}`);
      last = next;
      if (signal.aborted) return { job: next, aborted: true };
      setCartoonReportResult({ ...next, title });
      if (next.status === "completed" || next.status === "failed") return { job: next, aborted: false };
    }
    return { job: last, aborted: signal.aborted };
  }

  async function generateCartoonReport(child: Child, period: "weekly" | "monthly", retry = false, force = false) {
    cartoonAbortRef.current?.abort();
    const controller = new AbortController();
    cartoonAbortRef.current = controller;
    setCartoonReportGenerating(period);
    setError("");
    try {
      const result = await api<CartoonReportResponse>("/parent/ai-service/cartoon-report", {
        method: "POST",
        body: JSON.stringify({ childId: child.id, period, retry, force })
      });
      const title = `${child.display_name} ${period === "monthly" ? "上月月报" : "上周周报"}卡通报告`;
      setCartoonReportResult({ ...result, title });
      const final = await pollCartoonReport(result, title, controller.signal);
      if (final.aborted) {
        if (final.job.status === "completed" && final.job.imageUrl) {
          setMessage("卡通报告已在后台生成完成，可重新进入“报表”查看");
        } else if (final.job.status === "failed") {
          setError(`卡通报告生成失败：${final.job.lastError || "未知错误"}`);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "卡通报告生成失败");
    } finally {
      if (cartoonAbortRef.current === controller) {
        cartoonAbortRef.current = null;
        setCartoonReportGenerating("");
      }
    }
  }

  async function refundChildReward(child: Child) {
    const rows = await api<WarehouseItem[]>(`/children/${encodeURIComponent(child.id)}/warehouse`).catch(() => []);
    setRefundRows(rows);
    setRefundChild(child);
  }

  async function refundSelectedRewards(ids: string[]) {
    if (!ids.length) return;
    await run(
      () => Promise.all(ids.map((id) => api(`/reward-redemptions/${id}/refund`, { method: "PATCH", body: JSON.stringify({}) }))).then(() => undefined),
      ids.length > 1 ? "奖励积分已批量退还" : "奖励积分已退还"
    );
    setRefundChild(null);
    setRefundRows([]);
  }

  async function openFeedbackRecall(child: Child) {
    const rows = await api<FeedbackEvent[]>(`/children/${encodeURIComponent(child.id)}/feedback-events`).catch(() => []);
    setFeedbackRows(rows);
    setFeedbackChild(child);
  }

  async function recallSelectedFeedback(ids: string[]) {
    if (!ids.length || !feedbackChild) return;
    await run(
      () => Promise.all(ids.map((id) => api(`/feedback-events/${encodeURIComponent(id)}/recall`, { method: "PATCH", body: JSON.stringify({}) }))).then(() => undefined),
      ids.length > 1 ? "表扬/批评已批量撤回" : "表扬/批评已撤回"
    );
    setFeedbackChild(null);
    setFeedbackRows([]);
  }

  async function createDelegate(data: Record<string, unknown>) {
    await run(() => api("/parent/delegates", { method: "POST", body: JSON.stringify(data) }), "协同管理账号已创建");
  }

  async function updateDelegate(delegate: ParentDelegate, data: Record<string, unknown>) {
    await run(() => api(`/parent/delegates/${delegate.id}`, { method: "PATCH", body: JSON.stringify(data) }), "协同管理账号已更新");
  }

  async function deleteDelegate(delegate: ParentDelegate) {
    if (!window.confirm(`确认停用协同管理账号“${delegate.display_name}”？`)) return;
    await run(() => api(`/parent/delegates/${delegate.id}`, { method: "DELETE" }), "协同管理账号已停用");
  }

  const aiTestChildren = children.filter((child) => child.ai_enabled === 1 && child.status === "active");
  const aiTestChildId = selectedAiTestChildId || aiTestChildren[0]?.id || "";

  return (
    <Shell
      me={me}
      refresh={refresh}
      onReview={async (id) => {
        setActiveTab("today");
        setError("");
        try {
          const fresh = await api<any>("/dashboard/parent");
          setDashboard(fresh);
          if (!fresh.pendingSubmissions.some((item: any) => item.id === id)) {
            const { status } = await api<{ status: string }>(`/task-submissions/${id}/review`);
            setError(status === "approved" ? "该提交已通过" : status === "rejected" ? "该提交已驳回" : "请刷新待审核列表");
            return;
          }
          setReviewTarget(id);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
      onQuickAction={() => void load()}
      navigation={[
        { value: "today", label: "今日", icon: <ClipboardCheck /> },
        { value: "family", label: "家庭", icon: <Users /> },
        { value: "rules", label: "规则", icon: <Star /> },
        { value: "reports", label: "报告", icon: <Printer /> },
        { value: "settings", label: "设置", icon: <KeyRound /> }
      ]}
      activeNavigation={activeTab}
      onNavigate={(value) => setActiveTab(value as typeof activeTab)}
    >
      <section className="hero-band parent">
        <div>
          <p className="hidden-reset-trigger" onClick={tapHiddenReset}>家长面板</p>
          <h1>{{ today: "今天需要处理的事情", family: "家庭成员", rules: "家庭规则", reports: "成长报告", settings: "家庭设置" }[activeTab]}</h1>
        </div>
        {activeTab === "today" && (
          <div className="hero-actions">
            <div className="metric">
              <ClipboardCheck />
              <strong>{dashboard.pendingSubmissions?.length || 0}</strong>
              <span>待审核</span>
            </div>
            <div className="metric">
              <Gift />
              <strong>{dashboard.pendingRedemptions?.length || 0}</strong>
              <span>待核销</span>
            </div>
          </div>
        )}
      </section>

      <FeedbackToast message={message} error={error} onDismiss={() => { setMessage(""); setError(""); }} />
      {error && (
        <div className="actions" style={{ justifyContent: "center", marginBottom: "0.5rem" }}>
          <button className="secondary" onClick={() => void refreshWorkspace()}>重试</button>
        </div>
      )}
      {workspaceErrors.length > 0 && (
        <div className="error" role="alert">
          {workspaceErrors.map(([, msg]) => msg).join("；")}{" "}
          <button type="button" className="secondary" onClick={() => void refreshWorkspace()}>重试当前工作区</button>
        </div>
      )}

      {activeTab === "today" && (
        <>
          <Starter kids={dashboard.children || children} onSave={(data) => create("/parent/starter", data, "已保存起步规则")} />
          <div className="dashboard-strip">
            {dashboard.children?.map((child: Child) => (
              <button className="child-tile clickable" key={child.id} onClick={() => void loadLedger(child)}>
                <span>{child.display_name}</span>
                <strong>{child.balance || 0}</strong>
                <small>积分</small>
              </button>
            ))}
          </div>

          {dashboard.children?.map((child: Child)=><FamilyGrowth child={child} key={child.id}/>)}
          {dashboard.helpRequests?.length > 0 && (
            <section className="panel stack" style={{ marginTop: 16 }}>
              <div className="panel-title"><MessageSquare /><h2>孩子求助</h2></div>
              {dashboard.helpRequests.map((h: any) => (
                <article className="row" key={h.id}>
                  <div><strong>{h.display_name} · {h.title}</strong><span>{h.reason}</span></div>
                  <button className="secondary" onClick={() => run(() => api("/tasks/help/" + h.id, { method: "PATCH", body: "{}" }), "已通知孩子")}>确认收到</button>
                </article>
              ))}
            </section>
          )}

          <div className="grid two">
            <ReviewPanel
              target={reviewTarget}
              onLocated={() => setReviewTarget("")}
              title="任务审核"
              items={dashboard.pendingSubmissions || []}
              empty="没有待审核任务"
              approve={(id, completionLabel) => review(id, true, completionLabel)}
              reject={(id, note) => review(id, false, "", note)}
            />
            <RedemptionPanel items={dashboard.pendingRedemptions || []} onFinish={finishRedemption} />
          </div>

          <PraiseCriticismPanel
            children={children}
            templates={feedbackTemplates.filter((item) => item.is_active !== 0)}
            onSubmit={applyFeedback}
          />

          <TodayAdjustmentsPanel
            children={children}
            tasks={tasks}
            requiredPenaltyExemptions={dashboard.requiredPenaltyExemptions || []}
            submissionDeadlineExemptions={dashboard.submissionDeadlineExemptions || []}
            onRefresh={refreshWorkspace}
            onExemptRequiredPenalty={exemptRequiredPenalty}
            onRevokeRequiredPenalty={revokeRequiredPenaltyExemption}
            onExemptSubmissionDeadline={exemptSubmissionDeadline}
            onRevokeSubmissionDeadline={revokeSubmissionDeadlineExemption}
          />
        </>
      )}

      {activeTab === "family" && (
        <div className="grid two">
          <CreateChild onCreate={(data) => create("/children", data, "孩子账号已创建")} />
          <ChildManager
            children={children}
            onEdit={(child) => setEditChild(child)}
            onToggle={toggleChild}
            onDelete={deleteChild}
            onReport={(child) => setReportChild(child)}
            onRefund={(child) => void refundChildReward(child)}
            onFeedbackRecall={(child) => void openFeedbackRecall(child)}
          />
        </div>
      )}

      {activeTab === "reports" && (
        <>
          <ReportContentSettingsPanel value={reportSettings} onSave={saveReportSettings} />
          <section className="panel reports-home">
            <div className="panel-title"><Printer /><h2>成长报告与记录</h2></div>
            <p className="muted">从孩子卡片进入积分清单、打印、周/月报（含卡通报告）、退款与反馈召回。</p>
            <div className="cards">
              {children.length ? children.map((child) => (
                <article className="mini-card" key={child.id}>
                  <div className="child-card-head"><strong>{child.display_name}</strong><small>{child.username}</small></div>
                  <div className="actions wrap">
                    <button className="secondary" onClick={() => setLedgerChild(child)}>积分清单</button>
                    <button className="secondary" onClick={() => setReportChild(child)}><Printer size={16} />报告</button>
                    <button className="secondary" onClick={() => void refundChildReward(child)}>退款</button>
                    <button className="secondary" onClick={() => void openFeedbackRecall(child)}>撤回反馈</button>
                  </div>
                </article>
              )) : <Empty text="请先在家庭中创建孩子账号" />}
            </div>
          </section>
        </>
      )}

      {activeTab === "rules" && (
        <div className="settings-surface">
          <section className="panel setting-group">
            <div className="panel-title">
              <Star /><h2>任务配置</h2>
              <div className="actions">
                <button type="button" className="secondary" onClick={() => setCategoryDialogOpen(true)}><Star size={16} />任务分类设置</button>
              </div>
            </div>
            <details className="create-disclosure">
              <summary><Plus size={16} />新建任务</summary>
              <CreateTask children={children} categories={categories} onCreate={(data) => create("/tasks", data, "任务已创建")} />
            </details>
            {categoryDialogOpen && (
              <EditDialog title="任务分类设置" icon={<Star />} onClose={() => setCategoryDialogOpen(false)}>
                <CategoryOverview
                  items={categories}
                  onCreate={(data) => create("/task-categories", data, "任务分类已创建")}
                  onUpdate={(item, data) => update(`/task-categories/${item.id}`, data, "任务分类已更新")}
                  onDelete={(item) => remove(`/task-categories/${item.id}`, "任务分类已删除，分类下任务已一并删除", `确认删除任务分类「${item.name}」？该分类下所有任务会一并删除，历史记录会保留。`)}
                />
              </EditDialog>
            )}
            <TaskSetsPanel
              taskSets={taskSets}
              tasks={tasks}
              children={children}
              onCreate={(data) => create("/task-sets", data, "任务集已创建")}
              onUpdate={(item, data) => update(`/task-sets/${item.id}`, data, "任务集已更新")}
              onDelete={(item) => remove(`/task-sets/${item.id}`, "任务集已解散", `确认解散任务集「${item.title}」？`)}
            />
            <Overview
              title="现有任务"
              items={tasks}
              kind="task"
              children={children}
              categories={categories}
              onUpdate={(item, data) => update(`/tasks/${item.id}`, data, "任务已更新")}
              onDelete={(item) => remove(`/tasks/${item.id}`, "任务已删除", `确认删除任务「${item.title}」？历史记录会保留。`)}
            />
          </section>

          <section className="panel setting-group">
            <div className="panel-title"><Gift /><h2>奖励配置</h2></div>
            <details className="create-disclosure">
              <summary><Plus size={16} />新建奖励</summary>
              <CreateReward children={children} tasks={tasks} achievements={achievements} onCreate={(data) => create("/rewards", data, "奖励已创建")} />
            </details>
            <Overview
              title="现有奖励"
              items={rewards}
              kind="reward"
              children={children}
              tasks={tasks}
              achievements={achievements}
              onUpdate={(item, data) => update(`/rewards/${item.id}`, data, "奖励已更新")}
              onDelete={(item) => remove(`/rewards/${item.id}`, "奖励已删除", `确认删除奖励「${item.title}」？历史兑换记录会保留。`)}
            />
          </section>

          <section className="panel setting-group">
            <div className="panel-title"><Award /><h2>成就称号</h2></div>
            <details className="create-disclosure">
              <summary><Plus size={16} />新建成就</summary>
              <CreateAchievement tasks={tasks} categories={categories} onCreate={(data) => create("/achievements", data, "成就称号已创建")} />
            </details>
            <Overview
              title="成就称号"
              items={achievements}
              kind="achievement"
              tasks={tasks}
              categories={categories}
              onUpdate={(item, data) => update(`/achievements/${item.id}`, data, "成就称号已更新")}
              onDelete={(item) => remove(`/achievements/${item.id}`, "成就称号已删除", `确认删除成就称号「${item.title}」？已解锁历史会保留。`)}
            />
          </section>

          <section className="panel setting-group">
            <div className="panel-title"><MessageSquare /><h2>表扬与批评条款</h2></div>
            <details className="create-disclosure">
              <summary><Plus size={16} />新建条款</summary>
              <CreateFeedbackTemplate onCreate={(data) => create("/feedback-templates", data, "条款已创建")} />
            </details>
            <FeedbackOverview
              items={feedbackTemplates}
              onUpdate={(item, data) => update(`/feedback-templates/${item.id}`, data, "条款已更新")}
              onDelete={(item) => remove(`/feedback-templates/${item.id}`, "条款已删除", `确认删除${item.kind === "praise" ? "表扬" : "批评"}条款「${item.title}」？历史积分记录会保留。`)}
            />
          </section>
        </div>
      )}

      {activeTab === "settings" && (
        <div className="settings-surface">
          <ConfigPortPanel onImported={load} onClearCurrent={() => void clearCurrentConfig()} />
          {me.role === "parent" && (
            <DelegateManager
              delegates={delegates}
              onCreate={(data) => void createDelegate(data)}
              onUpdate={(delegate, data) => void updateDelegate(delegate, data)}
              onDelete={(delegate) => void deleteDelegate(delegate)}
            />
          )}
          <section className="panel setting-group">
            <div className="panel-title"><KeyRound /><h2>修改密码与称谓</h2></div>
            <form className="stack" onSubmit={updateProfile}>
              <div className="grid two compact-fields">
                <Field label="操作者称谓">
                  <input value={profileForm.operatorLabel} onChange={(e) => setProfileForm({ ...profileForm, operatorLabel: e.target.value })} placeholder={me.displayName} />
                </Field>
                <Field label="当前密码">
                  <input value={profileForm.currentPassword} onChange={(e) => setProfileForm({ ...profileForm, currentPassword: e.target.value })} type="password" autoComplete="current-password" />
                </Field>
              </div>
              <div className="grid two compact-fields">
                <Field label="新密码（至少 6 位）">
                  <input value={profileForm.newPassword} onChange={(e) => setProfileForm({ ...profileForm, newPassword: e.target.value })} type="password" minLength={6} autoComplete="new-password" />
                </Field>
                <Field label="确认新密码">
                  <input value={profileForm.confirmPassword} onChange={(e) => setProfileForm({ ...profileForm, confirmPassword: e.target.value })} type="password" minLength={6} autoComplete="new-password" />
                </Field>
              </div>
              <div className="actions">
                <button className="primary"><KeyRound size={18} />保存账号设置</button>
              </div>
            </form>
          </section>
          <AiServicePanel
            savedAiConfig={savedAiConfig}
            draftAiConfig={draftAiConfig}
            draftAiApiKey={draftAiApiKey}
            draftImageApiKey={draftImageApiKey}
            aiModels={aiModels}
            aiFetching={aiFetching}
            aiTesting={aiTesting}
            aiTestResult={aiTestResult}
            queueStatus={queueStatus}
            refreshing={refreshingAi}
            aiTestChildren={aiTestChildren}
            aiTestChildId={aiTestChildId}
            aiPreviewing={aiPreviewing}
            onSelectAiTestChild={setSelectedAiTestChildId}
            onUpdateAiDraft={updateAiDraft}
            onUpdateAiApiKey={updateAiApiKey}
            onUpdateImageApiKey={updateImageApiKey}
            onLoadAiModels={(test) => void loadAiModels(test)}
            onSaveAiConfig={saveAiConfig}
            onReloadAiConfig={() => { syncAiDraft(savedAiConfig); setMessage("AI 配置已恢复为已保存内容"); }}
            onRefreshAiText={refreshAiText}
            onPreviewAiContent={(type, title, childId) => void previewAiContent(type, title, childId)}
          />
        </div>
      )}

      {ledgerChild && <LedgerModal historyIncomplete={historyIncomplete} title={`${ledgerChild.display_name} 的积分清单`} rows={ledger} onClose={() => setLedgerChild(null)} />}
      {refundChild && (
        <RefundRewardDialog
          child={refundChild}
          rows={refundRows}
          onClose={() => { setRefundChild(null); setRefundRows([]); }}
          onRefund={(ids) => void refundSelectedRewards(ids)}
        />
      )}
      {feedbackChild && (
        <FeedbackRecallDialog
          child={feedbackChild}
          rows={feedbackRows}
          onClose={() => { setFeedbackChild(null); setFeedbackRows([]); }}
          onRecall={(ids) => void recallSelectedFeedback(ids)}
        />
      )}
      {reportChild && (
        <ReportDialog
          child={reportChild}
          onClose={() => setReportChild(null)}
          onPrint={exportChildPrint}
          onReport={exportChildReport}
          onCartoonReport={(child, period) => void generateCartoonReport(child, period)}
          onSchedulePrint={exportChildSchedulePrint}
          generating={cartoonReportGenerating}
        />
      )}
      {cartoonReportResult && (
        <CartoonReportDialog
          result={cartoonReportResult}
          onRetry={(result) => {
            const child = children.find((item) => item.id === result.childId);
            if (child && result.period) void generateCartoonReport(child, result.period, true, result.status === "completed");
          }}
          onRegenerate={(result) => {
            const child = children.find((item) => item.id === result.childId);
            if (child && result.period) void generateCartoonReport(child, result.period, false, true);
          }}
          onClose={() => {
            cartoonAbortRef.current?.abort();
            setCartoonReportResult(null);
          }}
        />
      )}
      {aiPreviewResult && (
        <AiPreviewDialog
          title={aiPreviewResult.title}
          text={aiPreviewResult.text}
          cached={aiPreviewResult.cached}
          onClose={() => setAiPreviewResult(null)}
        />
      )}
      {editChild && (
        <EditDialog title="编辑孩子账号" icon={<Users />} onClose={() => setEditChild(null)}>
          <ChildEditForm child={editChild} onCancel={() => setEditChild(null)} onSave={(data) => void saveChild(editChild, data)} />
        </EditDialog>
      )}
    </Shell>
  );
}
