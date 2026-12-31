import { useRef, useState } from "react";
import { Check, Download, Edit3, Plus, Sparkles, Trash2, Upload, Users } from "lucide-react";
import { Child, ParentAiServiceConfig, ParentDelegate } from "../types/api";
import { api } from "../api/client";
import { Empty, Field } from "../components/UI";

export type ParentAiServiceStoredConfig = Omit<ParentAiServiceConfig, "apiKey"> & { updatedAt?: string };

export const EMPTY_AI_DRAFT: ParentAiServiceConfig = {
  nickname: "",
  hideFreeText: false,
  baseUrl: "",
  model: "",
  prompt: "",
  reportPrompt: "",
  monthlyPrompt: "",
  hasKey: false,
  imageBaseUrl: "",
  imageModel: "gpt-image-2",
  imagePrompt: "",
  imageSize: "1248x1760",
  imageQuality: "low",
  imageFormat: "jpeg",
  imageN: 1,
  hasImageKey: false
};

export function ConfigPortPanel({ onImported, onClearCurrent }: { onImported: () => Promise<void>; onClearCurrent?: () => void }) {
  const [summary, setSummary] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  async function exportConfig() {
    setError("");
    try {
      const data = await api<any>("/config/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `任务打卡配置-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出失败");
    }
  }

  async function importConfig(file?: File) {
    if (!file) return;
    if (!window.confirm("覆盖导入将用 JSON 文件中的分类、任务、任务集、奖励、成就和表扬/批评条款替换当前配置（孩子账号与历史积分记录保持不变）。确认导入？")) {
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setLoading(true);
    setError("");
    setSummary("");
    try {
      const raw = await file.text();
      const data = JSON.parse(raw);
      const result = await api<any>("/config/import", { method: "POST", body: JSON.stringify(data) });
      const counts = result?.counts || result || {};
      const parts: string[] = [];
      const labels: Record<string, string> = {
        categories: "分类",
        tasks: "任务",
        taskSets: "任务集",
        rewards: "奖励",
        achievements: "成就",
        feedbackTemplates: "条款"
      };
      for (const [key, label] of Object.entries(labels)) {
        const val = counts[key];
        if (typeof val === "number") parts.push(`${label} ${val}`);
        else if (val && typeof val === "object" && "created" in val) parts.push(`${label} 新增 ${val.created}`);
      }
      if (Number(result?.ignoredAssignments || 0) > 0) parts.push(`忽略不存在孩子指派 ${result.ignoredAssignments} 个`);
      if (Array.isArray(result?.warnings) && result.warnings.length) parts.push(...result.warnings);
      setSummary(parts.length ? `已覆盖导入：${parts.join("；")}` : "配置已导入");
      await onImported();
    } catch (err) {
      setError(err instanceof SyntaxError ? "配置文件格式不正确，请检查 JSON 格式" : err instanceof Error ? err.message : "导入失败");
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <section className="panel setting-group">
      <div className="panel-title"><Upload /><h2>JSON 备份与覆盖导入</h2></div>
      <p className="muted">导出或覆盖导入当前家庭的分类、任务、任务集、奖励、成就与表扬/批评条款；孩子账号与历史积分记录始终保留。</p>
      <div className="actions wrap">
        <button className="secondary" type="button" onClick={() => void exportConfig()}><Download size={18} />导出 JSON 备份</button>
        <label className="secondary file-action">
          <Upload size={18} />
          覆盖导入 JSON
          <input ref={fileRef} type="file" accept="application/json,.json" disabled={loading} onChange={(event) => void importConfig(event.target.files?.[0])} />
        </label>
        {onClearCurrent && (
          <button className="secondary danger" type="button" onClick={onClearCurrent}><Trash2 size={18} />清空当前配置</button>
        )}
      </div>
      {loading && <div className="info">导入中...</div>}
      {summary && <div className="success">{summary}</div>}
      {error && <div className="error">{error}</div>}
    </section>
  );
}

export function DelegateManager({ delegates, onCreate, onUpdate, onDelete }: { delegates: ParentDelegate[]; onCreate: (data: Record<string, unknown>) => void; onUpdate: (delegate: ParentDelegate, data: Record<string, unknown>) => void; onDelete: (delegate: ParentDelegate) => void }) {
  const [form, setForm] = useState({ username: "", displayName: "", operatorLabel: "", password: "" });
  const [editId, setEditId] = useState("");
  const [edit, setEdit] = useState({ displayName: "", operatorLabel: "", password: "", status: "active" });

  function resetForm() {
    setForm({ username: "", displayName: "", operatorLabel: "", password: "" });
  }

  return (
    <section className="panel setting-group">
      <div className="panel-title"><Users /><h2>协同管理账号</h2></div>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          onCreate({
            username: form.username,
            displayName: form.displayName || form.username,
            operatorLabel: form.operatorLabel || form.displayName || form.username,
            password: form.password
          });
          resetForm();
        }}
      >
        <div className="grid two compact-fields">
          <Field label="账号">
            <input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required />
          </Field>
          <Field label="显示名">
            <input value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="例如：爸爸" />
          </Field>
        </div>
        <div className="grid two compact-fields">
          <Field label="操作者称谓">
            <input value={form.operatorLabel} onChange={(e) => setForm({ ...form, operatorLabel: e.target.value })} placeholder="例如：妈妈" />
          </Field>
          <Field label="初始密码（至少 6 位）">
            <input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} type="password" minLength={6} required placeholder="请设置至少 6 位密码" autoComplete="new-password" />
          </Field>
        </div>
        <div className="actions">
          <button className="primary"><Plus size={18} />新增协同账号</button>
        </div>
      </form>
      <div className="list list-after-form">
        {delegates.length ? delegates.map((delegate) => {
          const editing = editId === delegate.id;
          return (
            <article className="row delegate-row" key={delegate.id}>
              {editing ? (
                <form
                  className="stack delegate-edit"
                  onSubmit={(event) => {
                    event.preventDefault();
                    onUpdate(delegate, {
                      displayName: edit.displayName,
                      operatorLabel: edit.operatorLabel,
                      password: edit.password || undefined,
                      status: edit.status
                    });
                    setEditId("");
                  }}
                >
                  <div className="grid two compact-fields">
                    <Field label="显示名"><input value={edit.displayName} onChange={(e) => setEdit({ ...edit, displayName: e.target.value })} /></Field>
                    <Field label="称谓"><input value={edit.operatorLabel} onChange={(e) => setEdit({ ...edit, operatorLabel: e.target.value })} /></Field>
                  </div>
                  <div className="grid two compact-fields">
                    <Field label="状态">
                      <select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>
                        <option value="active">启用</option>
                        <option value="disabled">停用</option>
                      </select>
                    </Field>
                    <Field label="重置密码（至少 6 位）">
                      <input value={edit.password} onChange={(e) => setEdit({ ...edit, password: e.target.value })} type="password" minLength={6} placeholder="留空不修改" autoComplete="new-password" />
                    </Field>
                  </div>
                  <div className="actions wrap">
                    <button className="primary"><Check size={18} />保存</button>
                    <button type="button" className="secondary" onClick={() => setEditId("")}>取消</button>
                  </div>
                </form>
              ) : (
                <>
                  <div>
                    <strong>{delegate.display_name}</strong>
                    <span>{delegate.username} · {delegate.operator_label || delegate.display_name} · {delegate.status === "active" ? "启用" : "停用"}</span>
                  </div>
                  <div className="actions wrap">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setEditId(delegate.id);
                        setEdit({ displayName: delegate.display_name, operatorLabel: delegate.operator_label || delegate.display_name, password: "", status: delegate.status });
                      }}
                    >
                      <Edit3 size={16} />编辑
                    </button>
                    <button type="button" className="danger" onClick={() => onDelete(delegate)}><Trash2 size={16} />停用</button>
                  </div>
                </>
              )}
            </article>
          );
        }) : <Empty text="暂无协同管理账号" />}
      </div>
    </section>
  );
}

export function AiPreviewDialog({ title, text, cached, onClose }: { title: string; text: string; cached?: boolean; onClose: () => void }) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="panel refund-modal">
        <div className="panel-title compact-title">
          <Sparkles />
          <h2>{title}</h2>
          <button type="button" className="secondary" onClick={onClose}>关闭</button>
        </div>
        <p className="ai-preview-text">{text}</p>
        {cached && <small className="muted">本次预览内容已同步更新为当前周期缓存。</small>}
        <div className="actions" style={{ marginTop: "1rem" }}>
          <button type="button" className="primary" onClick={onClose}>关闭</button>
        </div>
      </section>
    </div>
  );
}

export function AiServicePanel({
  savedAiConfig,
  draftAiConfig,
  draftAiApiKey,
  draftImageApiKey,
  aiModels,
  aiFetching,
  aiTesting,
  aiTestResult,
  queueStatus,
  refreshing,
  aiTestChildren,
  aiTestChildId,
  aiPreviewing,
  onSelectAiTestChild,
  onUpdateAiDraft,
  onUpdateAiApiKey,
  onUpdateImageApiKey,
  onLoadAiModels,
  onSaveAiConfig,
  onReloadAiConfig,
  onRefreshAiText,
  onPreviewAiContent
}: {
  savedAiConfig: ParentAiServiceStoredConfig;
  draftAiConfig: ParentAiServiceConfig;
  draftAiApiKey: string;
  draftImageApiKey: string;
  aiModels: string[];
  aiFetching: boolean;
  aiTesting: boolean;
  aiTestResult: { ok: boolean; error?: string; models?: string[] } | null;
  queueStatus: string;
  refreshing: boolean;
  aiTestChildren: Child[];
  aiTestChildId: string;
  aiPreviewing: "" | "greeting" | "weeklyReport" | "monthlyReport";
  onSelectAiTestChild: (id: string) => void;
  onUpdateAiDraft: (next: Partial<ParentAiServiceConfig>) => void;
  onUpdateAiApiKey: (value: string) => void;
  onUpdateImageApiKey: (value: string) => void;
  onLoadAiModels: (test?: boolean) => void;
  onSaveAiConfig: () => Promise<void>;
  onReloadAiConfig: () => void;
  onRefreshAiText: () => Promise<void>;
  onPreviewAiContent: (type: "greeting" | "weeklyReport" | "monthlyReport", title: string, childId: string) => void;
}) {
  return (
    <section className="panel setting-group">
      <div className="panel-title">
        <Sparkles />
        <h2>AI 服务（文本寄语/评语 + 周/月报绘图）</h2>
      </div>
      {queueStatus && <small className="muted" role="status">{queueStatus}</small>}
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void onSaveAiConfig();
        }}
      >
        <div className="setting-section">
          <h3>全家 AI 隐私</h3>
          <div className="ai-privacy-grid">
            <Field label="全家共用的 AI 昵称（留空使用孩子显示名）">
              <input maxLength={32} value={draftAiConfig.nickname || ""} onChange={(e) => onUpdateAiDraft({ nickname: e.target.value })} placeholder="例如：小星星" />
            </Field>
            <label className="toggle">
              <input type="checkbox" checked={!!draftAiConfig.hideFreeText} onChange={(e) => onUpdateAiDraft({ hideFreeText: e.target.checked })} />
              <span>隐藏自由文本，标题改用编号</span>
            </label>
          </div>
          <details className="ai-privacy-details">
            <summary>查看发送清单与示例（当前草稿，不调用模型）</summary>
            <p className="muted">称呼使用{draftAiConfig.nickname || "孩子显示名"}。保存后生效，已发出的请求无法撤回。隐藏自由文本后，任务、分类、奖励等名称使用编号，年龄、性别和统计值仍可能发送。</p>
            <div className="ai-privacy-list">
              {[
                ["寄语", "年龄、性别、昨日任务与积分、奖惩统计、奖励、成就和活跃规则数量", draftAiConfig.prompt],
                ["周报", "年龄和性别占位符、周期、审核、任务、分类、必做、积分与余额、奖惩、奖励、成就和上期对比", draftAiConfig.reportPrompt],
                ["月报", "年龄和性别占位符、周期、审核、任务、分类、必做、积分与余额、奖惩、奖励、成就和上期对比", draftAiConfig.monthlyPrompt],
                ["周/月报绘图", "周期与上期对比、审核、任务、分类、必做、奖惩、奖励、积分与余额、成就", draftAiConfig.imagePrompt]
              ].map(([name, fields, prompt], i) => (
                <article className="mini-card" key={name}>
                  <strong>{name} · {(i < 3 ? draftAiConfig.baseUrl : draftAiConfig.imageBaseUrl) || "地址未配置"}</strong>
                  <span>{fields}{!draftAiConfig.hideFreeText && ["", "、驳回说明", "、驳回说明", "、文字评语（可能先调用上述文本服务）"][i]}</span>
                  <small>自定义提示词 · {prompt || "未填写"}</small>
                </article>
              ))}
            </div>
          </details>
        </div>

        <div className="setting-section">
          <h3>寄语与周/月报评语（文本 AI）</h3>
          <p className="muted">生成使用已保存配置，修改后请先点击底部“保存 AI 配置”。</p>
          <div className="grid two compact-fields">
            <Field label="Base URL">
              <input value={draftAiConfig.baseUrl} onChange={(e) => onUpdateAiDraft({ baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
            </Field>
            <Field label="API Key">
              <input value={draftAiApiKey} onChange={(e) => onUpdateAiApiKey(e.target.value)} type="password" placeholder={savedAiConfig.hasKey ? "已设置，留空则保留" : "请输入 API Key"} autoComplete="new-password" />
            </Field>
          </div>
          <Field group label="模型">
            <div className="ai-model-row">
              <input aria-label="模型" value={draftAiConfig.model} onChange={(e) => onUpdateAiDraft({ model: e.target.value })} placeholder="手动输入或从右侧选择模型" />
              <select aria-label="已拉取模型" disabled={!aiModels.length} value={aiModels.includes(draftAiConfig.model) ? draftAiConfig.model : ""} onChange={(e) => onUpdateAiDraft({ model: e.target.value })}>
                <option value="" disabled>{aiModels.length ? "选择已拉取模型" : "暂无可选模型，请拉取或手动输入"}</option>
                {aiModels.map((model) => <option key={model} value={model}>{model}</option>)}
              </select>
              <button type="button" className="secondary" disabled={aiFetching || aiTesting || !draftAiConfig.baseUrl} onClick={() => onLoadAiModels()}>{aiFetching ? "获取中..." : "拉取模型"}</button>
            </div>
          </Field>
          <div className="actions wrap" style={{ alignItems: "center" }}>
            <button type="button" className="secondary" disabled={aiTesting || aiFetching || !draftAiConfig.baseUrl} onClick={() => onLoadAiModels(true)}>{aiTesting ? "测试中..." : "测试连接"}</button>
            {aiTestResult && (
              <span className={aiTestResult.ok ? "success-text" : "error-text"} style={{ fontSize: "0.9em" }}>
                {aiTestResult.ok ? "✓ 模型列表访问成功" + (aiTestResult.models?.length ? `（${aiTestResult.models.length} 个模型）` : "（未返回可选模型，可手动输入）") : "✗ " + (aiTestResult.error || "失败")}
              </span>
            )}
          </div>
          <Field label="寄语提示词"><textarea value={draftAiConfig.prompt} onChange={(e) => onUpdateAiDraft({ prompt: e.target.value })} rows={3} /></Field>
          <div className="grid two compact-fields">
            <Field label="周报评语提示词"><textarea value={draftAiConfig.reportPrompt || ""} onChange={(e) => onUpdateAiDraft({ reportPrompt: e.target.value })} rows={3} placeholder="留空使用默认提示词" /></Field>
            <Field label="月报评语提示词"><textarea value={draftAiConfig.monthlyPrompt || ""} onChange={(e) => onUpdateAiDraft({ monthlyPrompt: e.target.value })} rows={3} placeholder="留空使用默认提示词" /></Field>
          </div>
        </div>

        <div className="setting-section">
          <h3>周/月报卡通绘图</h3>
          <p className="muted">绘图使用独立密钥，留空保留旧值。</p>
          <div className="grid two compact-fields">
            <Field label="绘图 Base URL">
              <input value={draftAiConfig.imageBaseUrl || ""} onChange={(e) => onUpdateAiDraft({ imageBaseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
            </Field>
            <Field label="绘图 API Key">
              <input value={draftImageApiKey} onChange={(e) => onUpdateImageApiKey(e.target.value)} type="password" placeholder={savedAiConfig.hasImageKey ? "已设置，留空则保留" : "请输入绘图 API Key"} autoComplete="new-password" />
            </Field>
          </div>
          <Field label="绘图模型">
            <input value={draftAiConfig.imageModel || "gpt-image-2"} onChange={(e) => onUpdateAiDraft({ imageModel: e.target.value })} placeholder="gpt-image-2" />
          </Field>
          <div className="ai-image-params">
            <Field label="尺寸">
              <select value={draftAiConfig.imageSize || "1248x1760"} onChange={(e) => onUpdateAiDraft({ imageSize: e.target.value })}>
                <option value="1248x1760">1248x1760</option>
                <option value="1024x1024">1024x1024</option>
                <option value="1536x1024">1536x1024</option>
                <option value="1024x1536">1024x1536</option>
                <option value="2048x2048">2048x2048</option>
                <option value="2048x1152">2048x1152</option>
                <option value="3840x2160">3840x2160</option>
                <option value="2160x3840">2160x3840</option>
                <option value="2416x3408">2416x3408</option>
                <option value="auto">auto</option>
              </select>
            </Field>
            <Field label="画质">
              <select value={draftAiConfig.imageQuality || "low"} onChange={(e) => onUpdateAiDraft({ imageQuality: e.target.value })}>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
                <option value="auto">auto</option>
              </select>
            </Field>
            <Field label="格式">
              <select value={draftAiConfig.imageFormat || "jpeg"} onChange={(e) => onUpdateAiDraft({ imageFormat: e.target.value })}>
                <option value="jpeg">jpeg</option>
                <option value="png">png</option>
                <option value="webp">webp</option>
              </select>
            </Field>
            <Field label="数量">
              <input type="number" min="1" max="10" value={draftAiConfig.imageN || 1} onChange={(e) => onUpdateAiDraft({ imageN: Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="周/月报绘图提示词">
            <textarea value={draftAiConfig.imagePrompt || ""} onChange={(e) => onUpdateAiDraft({ imagePrompt: e.target.value })} rows={3} placeholder="绘制一张儿童绘本风格的成长报告卡片，画面温暖明亮，突出孩子的努力和成就。" />
          </Field>
        </div>

        <div className="actions wrap">
          <button className="primary"><Sparkles size={18} />保存 AI 配置</button>
          <button type="button" className="secondary" disabled={refreshing} onClick={() => void onRefreshAiText()}>
            {refreshing ? "正在提交..." : "立即刷新本期文本"}
          </button>
          <button type="button" className="secondary" onClick={onReloadAiConfig}>重载已保存配置</button>
        </div>
      </form>

      <div className="setting-section">
        <h3>测试与即时生成</h3>
        <div className="stack">
          <Field label="测试孩子">
            <select value={aiTestChildId} onChange={(event) => onSelectAiTestChild(event.target.value)} disabled={!aiTestChildren.length}>
              {!aiTestChildren.length && <option value="">请先为孩子启用 AI</option>}
              {aiTestChildren.map((child) => <option key={child.id} value={child.id}>{child.display_name}</option>)}
            </select>
          </Field>
          <div className="actions wrap">
            <button type="button" className="secondary" disabled={!aiTestChildId || !!aiPreviewing} onClick={() => onPreviewAiContent("greeting", "AI 寄语预览", aiTestChildId)}>
              {aiPreviewing === "greeting" ? "获取中..." : "测试 AI 寄语"}
            </button>
            <button type="button" className="secondary" disabled={!aiTestChildId || !!aiPreviewing} onClick={() => onPreviewAiContent("weeklyReport", "周报评语预览", aiTestChildId)}>
              {aiPreviewing === "weeklyReport" ? "获取中..." : "测试周报评语"}
            </button>
            <button type="button" className="secondary" disabled={!aiTestChildId || !!aiPreviewing} onClick={() => onPreviewAiContent("monthlyReport", "月报评语预览", aiTestChildId)}>
              {aiPreviewing === "monthlyReport" ? "获取中..." : "测试月报评语"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
