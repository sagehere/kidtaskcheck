export type Me =
  | { type: "user"; role: "admin" | "parent" | "parent_delegate"; id: string; displayName: string; username: string; operatorLabel?: string; delegateId?: string; parentId?: string }
  | { type: "child"; role: "child"; id: string; parentId: string; displayName: string; username: string }
  | null;

export type Child = {
  id: string;
  username: string;
  display_name: string;
  status: string;
  balance?: number;
  ai_enabled?: number;
  gender?: string;
  birth_date?: string | null;
  daily_review_enabled?: number;
};

export type Category = { id: string; name: string; icon_type: string; icon_value: string; is_system: number };
export type Task = Record<string, any> & { assignees?: string[] };
export type TaskSet = Record<string, any> & {
  id: string;
  title: string;
  description: string;
  windowType?: "daily" | "weekly" | "monthly";
  window_type?: "daily" | "weekly" | "monthly";
  bonusPoints?: number;
  bonus_points?: number;
  taskIds: string[];
  members: any[];
  eligibleChildIds: string[];
};
export type Reward = Record<string, any> & { assignees?: string[] };
export type FeedbackTemplate = Record<string, any> & {
  id: string;
  kind: "praise" | "criticism";
  title: string;
  description: string;
  points: number;
  icon_type: string;
  icon_value: string;
  is_active: number;
};
export type ParentDelegate = { id: string; username: string; display_name: string; operator_label?: string; status: string; created_at?: string; updated_at?: string };
export type Notification = {
  id: string;
  title: string;
  body: string;
  event_type?: string;
  related_type?: string | null;
  related_id?: string | null;
  requires_ack?: number;
  requiresCompletionSelection?: boolean;
  read_at: string | null;
  created_at: string;
  sourceLabel?: string;
  sourceTypeLabel?: string;
  actorLabel?: string;
};
export type LedgerRow = {
  id: string;
  amount: number;
  source_type: string;
  sourceLabel?: string;
  sourceTypeLabel?: string;
  actorLabel?: string;
  note: string;
  created_at: string;
  localCreatedAt?: string;
  period_key?: string | null;
};
export type DailyReview = {
  reviewDate: string;
  presentedAt: string;
  timezoneLabel: string;
  totals: { gained: number; deducted: number; net: number; praiseCount: number };
  items: LedgerRow[];
  praiseItems: LedgerRow[];
  notificationCount: number;
};
export type WarehouseItem = Record<string, any> & { id: string; title: string; status: "pending" | "redeemed" | "cancelled"; redeemed_at?: string | null };
export type FeedbackEvent = Record<string, any> & {
  id: string;
  source_type: "praise" | "criticism";
  amount: number;
  note: string;
  created_at: string;
  localCreatedAt?: string;
  template_title?: string;
  sourceLabel?: string;
  sourceTypeLabel?: string;
  revoked_at?: string | null;
};
export type LedgerResponse = { historyIncomplete?: boolean; items: LedgerRow[]; timezoneOffsetMinutes: number; timezoneLabel: string };
export type SystemSettings = { timezoneOffsetMinutes: number; timezoneLabel: string };
export type SystemErrorLog = {
  id: string;
  level: "error" | "warning";
  source: string;
  message: string;
  stack?: string;
  status?: number | null;
  method?: string;
  path?: string;
  actor_type?: string;
  actor_id?: string;
  metadata_json?: string;
  metadata?: Record<string, unknown> | null;
  created_at: string;
};
export type MaintenanceQueueStats = {
  key: string;
  table: string;
  label: string;
  exists: boolean;
  total: number;
  backlog: number;
  pending: number;
  processing: number;
  failedRecent: number;
  terminalRecent: number;
  failureRate: number;
  statusCounts: Record<string, number>;
};
export type MaintenanceStats = {
  retentionDays: { detail: number; shortRecord: number; aiJob: number };
  lastRunAt: string;
  lastRunStats: Record<string, any>;
  aiJobs: { since: string; queues: MaintenanceQueueStats[]; totalBacklog: number; failedRecent: number; terminalRecent: number };
};

export type AiServiceConfig = {
  nickname?: string;
  hideFreeText?: boolean;
  baseUrl: string;
  model: string;
  prompt: string;
  reportPrompt?: string;
  monthlyPrompt?: string;
  hasKey: boolean;
  apiKey?: string;
  imageBaseUrl?: string;
  imageModel?: string;
  imagePrompt?: string;
  imageSize?: string;
  imageQuality?: string;
  imageFormat?: "png" | "jpeg" | "webp" | string;
  imageN?: number;
  hasImageKey?: boolean;
  imageApiKey?: string;
  updatedAt?: string;
};
export type ParentAiServiceConfig = AiServiceConfig;
export type ReportContentSettings = {
  checklist: { taskSets: boolean; tasks: boolean; rewards: boolean; feedback: boolean };
  weekly: ReportGrowthSections;
  monthly: ReportGrowthSections;
};
export type ReportGrowthSections = {
  actionItems: boolean;
  aiCommentary: boolean;
  comparison: boolean;
  taskDetails: boolean;
  categorySummary: boolean;
  pointSources: boolean;
  requiredTaskExceptions: boolean;
  ledgerDetails: boolean;
  rewards: boolean;
  feedback: boolean;
  achievements: boolean;
  scheduleTemplate: boolean;
};
export type CartoonReportResponse = {
  id?: string;
  childId?: string;
  period?: "weekly" | "monthly";
  periodKey?: string;
  status?: "pending" | "processing" | "completed" | "failed";
  retryCount?: number;
  lastError?: string;
  imageUrl?: string;
  format: string;
  filename: string;
  promptPreview?: string;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string;
};
export type ChildScheduleSlot = {
  id?: string;
  title: string;
  planText?: string;
  planHtml?: string;
  startMinutes: number;
  endMinutes: number;
  sort_order?: number;
};
export type ChildScheduleItem = {
  id?: string;
  slotId: string;
  taskId: string;
  title?: string;
  points?: number;
  period?: string;
  category_name?: string;
  is_required?: number;
  required_count?: number;
  description?: string;
  requiredPenaltyExempted?: boolean;
};
export type ChildScheduleData = { slots: ChildScheduleSlot[]; items: ChildScheduleItem[] };
export const REFRESH_INTERVAL_MS = 12000;
export const DEFAULT_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
export const WEEKDAY_OPTIONS = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 0, label: "周日" }
];
