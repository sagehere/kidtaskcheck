import { FamilyGrowth } from "../Growth";
import { useState } from "react";
import { Plus, Printer, RotateCcw, Trash2, Users } from "lucide-react";
import { Child, FeedbackEvent, WarehouseItem } from "../types/api";
import { Empty, Field, Toggle, formatTime, rewardDisplayTitle } from "../components/UI";

export function CreateChild({ onCreate }: { onCreate: (data: any) => void }) {
  const [data, setData] = useState({ username: "", displayName: "", password: "" });
  return (
    <section className="panel">
      <div className="panel-title"><Users /><h2>新增孩子账号</h2></div>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); onCreate(data); }}>
        <Field label="账号"><input required value={data.username} onChange={(e) => setData({ ...data, username: e.target.value })} placeholder="孩子登录用户名" /></Field>
        <Field label="姓名"><input required value={data.displayName} onChange={(e) => setData({ ...data, displayName: e.target.value })} placeholder="显示名称" /></Field>
        <Field label="密码（至少 6 位）"><input type="password" minLength={6} autoComplete="new-password" required value={data.password} onChange={(e) => setData({ ...data, password: e.target.value })} placeholder="请设置至少 6 位密码" /></Field>
        <div className="actions">
          <button className="primary"><Plus size={18} />创建孩子</button>
        </div>
      </form>
    </section>
  );
}

export function ChildManager({
  children,
  onEdit,
  onToggle,
  onDelete,
  onReport,
  onRefund,
  onFeedbackRecall
}: {
  children: Child[];
  onEdit: (child: Child) => void;
  onToggle: (child: Child) => void;
  onDelete: (child: Child) => void;
  onReport: (child: Child) => void;
  onRefund: (child: Child) => void;
  onFeedbackRecall: (child: Child) => void;
}) {
  return (
    <section className="panel">
      <div className="panel-title"><Users /><h2>孩子账号管理</h2></div>
      <div className="list">
        {children.length ? children.map((child) => (
          <article className="stack" key={child.id}>
            <div>
              <strong>{child.display_name}</strong>
              <span>{child.username} · {child.status === "active" ? "启用" : "停用"} · 昨日回顾：{child.daily_review_enabled === 0 ? "关闭" : "开启"}</span>
            </div>
            <div className="actions wrap">
              <button className="secondary" onClick={() => onEdit(child)}>修改</button>
              <button className="secondary" onClick={() => onReport(child)}><Printer size={16} />报表</button>
              <button className="secondary" onClick={() => onFeedbackRecall(child)}><RotateCcw size={16} />撤回反馈</button>
              <button className="secondary" onClick={() => onRefund(child)}><RotateCcw size={16} />退还奖励</button>
              <button className="secondary" onClick={() => onToggle(child)}>{child.status === "active" ? "停用" : "启用"}</button>
              <button className="icon danger" title="归档" onClick={() => onDelete(child)}><Trash2 size={18} /></button>
            </div>
            <FamilyGrowth child={child} mode="settings" />
          </article>
        )) : <Empty text="暂无孩子账号" />}
      </div>
    </section>
  );
}

export function ChildEditForm({ child, onSave, onCancel }: { child: Child; onSave: (data: any) => any; onCancel: () => void }) {
  const [data, setData] = useState({
    displayName: child.display_name,
    password: "",
    aiEnabled: child.ai_enabled === 1,
    gender: child.gender || "",
    birthDate: child.birth_date || "",
    dailyReviewEnabled: child.daily_review_enabled !== 0
  });
  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); onSave({ ...data, password: data.password || undefined }); }}>
      <Field label="姓名"><input required value={data.displayName} onChange={(e) => setData({ ...data, displayName: e.target.value })} /></Field>
      <Field label="新密码（至少 6 位，留空不改）"><input value={data.password} onChange={(e) => setData({ ...data, password: e.target.value })} placeholder="留空则不修改" minLength={6} type="password" autoComplete="new-password" /></Field>
      <Field label="性别">
        <select value={data.gender} onChange={(e) => setData({ ...data, gender: e.target.value })}>
          <option value="">未设置</option>
          <option value="male">男</option>
          <option value="female">女</option>
        </select>
      </Field>
      <Field label="出生日期"><input type="date" value={data.birthDate} onChange={(e) => setData({ ...data, birthDate: e.target.value })} /></Field>
      <Toggle label="启用 AI 寄语与评语" checked={data.aiEnabled} onChange={(aiEnabled) => setData({ ...data, aiEnabled })} />
      <Toggle label="每日首次登录展示昨日表现回顾" checked={data.dailyReviewEnabled} onChange={(dailyReviewEnabled) => setData({ ...data, dailyReviewEnabled })} />
      <div className="actions">
        <button className="primary">保存</button>
        <button type="button" className="secondary" onClick={onCancel}>取消</button>
      </div>
    </form>
  );
}

export function RefundRewardDialog({ child, rows, onRefund, onClose }: { child: Child; rows: WarehouseItem[]; onRefund: (ids: string[]) => void; onClose: () => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  const total = rows.filter((item) => selected.includes(item.id)).reduce((sum, item) => sum + Number(item.cost_points || 0), 0);
  function toggle(id: string, checked: boolean) {
    setSelected((current) => (checked ? [...current, id] : current.filter((item) => item !== id)));
  }
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="panel refund-modal scrolling-list-modal">
        <div className="panel-title compact-title">
          <RotateCcw />
          <h2>退还奖励</h2>
          <button type="button" className="secondary" onClick={onClose}>关闭</button>
        </div>
        <p className="muted-text">{child.display_name} 已核销的奖励可在这里退还积分。待核销奖励请在奖励核销区域使用取消按钮。</p>
        <div className="list scroll-list refund-list">
          {rows.length ? rows.map((item) => (
            <label className="row selectable-row" key={item.id}>
              <input type="checkbox" disabled={item.cost_points == null} checked={selected.includes(item.id)} onChange={(event) => toggle(item.id, event.target.checked)} />
              <div>
                <strong>{rewardDisplayTitle(item)}</strong>
                <span>{item.redeemed_at ? `${formatTime(item.redeemed_at)} 已核销` : "已核销"} · {item.cost_points == null ? "实扣金额未知" : item.cost_points + "积分"}</span>
              </div>
            </label>
          )) : <Empty text="该孩子没有已核销且可退还的奖励" />}
        </div>
        <div className="actions">
          <button className="primary" disabled={!selected.length} onClick={() => onRefund(selected)}>
            <RotateCcw size={18} />退还{selected.length ? ` ${selected.length} 项 · ${total} 积分` : ""}
          </button>
          <button type="button" className="secondary" onClick={onClose}>取消</button>
        </div>
      </section>
    </div>
  );
}

export function FeedbackRecallDialog({ child, rows, onRecall, onClose }: { child: Child; rows: FeedbackEvent[]; onRecall: (ids: string[]) => void; onClose: () => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  const total = rows.filter((item) => selected.includes(item.id)).reduce((sum, item) => sum + Math.abs(Number(item.amount || 0)), 0);
  function toggle(id: string, checked: boolean) {
    setSelected((current) => (checked ? [...current, id] : current.filter((item) => item !== id)));
  }
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="panel refund-modal scrolling-list-modal">
        <div className="panel-title compact-title">
          <RotateCcw />
          <h2>撤回反馈</h2>
          <button type="button" className="secondary" onClick={onClose}>关闭</button>
        </div>
        <p className="muted-text">{child.display_name} 近 7 天的表扬与批评可在这里撤回。撤回后积分会自动冲正，记录保留 7 天。</p>
        <div className="list scroll-list refund-list">
          {rows.length ? rows.map((item) => (
            <label className="row selectable-row" key={item.id}>
              <input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => toggle(item.id, event.target.checked)} />
              <div>
                <strong>{item.sourceLabel || ((item.source_type === "praise" ? "表扬" : "批评") + " · " + (item.template_title || item.note || "反馈"))}</strong>
                <span>{item.localCreatedAt || formatTime(item.created_at)} · {`${item.amount >= 0 ? "+" : ""}${item.amount}`} 积分</span>
              </div>
            </label>
          )) : <Empty text="近 7 天没有可撤回的表扬或批评" />}
        </div>
        <div className="actions">
          <button className="primary" disabled={!selected.length} onClick={() => onRecall(selected)}>
            <RotateCcw size={18} />撤回{selected.length ? " " + selected.length + " 项 · " + total + " 积分" : ""}
          </button>
          <button type="button" className="secondary" onClick={onClose}>取消</button>
        </div>
      </section>
    </div>
  );
}
