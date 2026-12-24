import {useEffect,useState} from "react";
import {api} from "../api/client";
import type {Child} from "../types/api";
import {formatPeriod} from "./UI";

type Preview={childId:string;start:string;end:string;resume:string;revoke:boolean;changes:string[];
  affected:{id:string;title:string;setTitle?:string;period:string;periods:string[]}[]};
function request<T>(data:object){
  return api<T>("/tasks/leave",{method:"POST",body:JSON.stringify(data)});
}
export function Leave({kids,refresh}:{kids:Child[];refresh:()=>Promise<unknown>}){
  const [childId,select]=useState(kids[0]?.id);
  const [calendar,setCalendar]=useState<{today:string;dates:string[]}>();
  const [preview,setPreview]=useState<Preview>();
  const [message,show]=useState("");
  const [busy,setBusy]=useState(false);
  const [version,reload]=useState(0);
  useEffect(()=>{
    let active=true;
    setCalendar(undefined);
    if(childId)request<{today:string;dates:string[]}>({childId}).then(data=>{if(active)setCalendar(data)}).catch(e=>{if(active)show(e.message)});
    return ()=>{active=false};
  },[childId,version]);
  return <form className="stack" onChange={()=>{setPreview(undefined);show("")}} onSubmit={async e=>{
    e.preventDefault();
    if(!calendar||busy)return;
    const data=new FormData(e.currentTarget);
    const input={childId,start:data.get("start"),end:data.get("end"),revoke:data.has("revoke")};
    setBusy(true);
    try{
      if(!preview)setPreview(await request<Preview>(input));
      else{
        await request({...input,preview});
        setPreview(undefined);reload(n=>n+1);
        show(input.revoke?"已撤销所选日期的请假":"请假已生效");
        await refresh();
      }
    }catch(err){show(String(err));setPreview(undefined)}
    finally{setBusy(false)}
  }}>
    <fieldset className="stack" disabled={busy}>
      <label>孩子<select value={childId} onChange={e=>select(e.target.value)}>{kids.map(k=><option key={k.id} value={k.id}>{k.display_name}</option>)}</select></label>
      {calendar && <>
        <small>已请假 · {calendar.dates.join("、")||"无"}</small>
        <label>开始日期<input required type="date" name="start" min={calendar.today} defaultValue={calendar.today}/></label>
        <label>结束日期<input required type="date" name="end" min={calendar.today} defaultValue={calendar.today}/></label>
        <label><input type="checkbox" name="revoke"/>撤销所选日期的请假</label>
        <small>请假日暂停提交，已有提交可审核计分。每日要求按天扣除，周月任务还有可做日期时保留要求。轮值不自动换人。</small>
        {preview && <section aria-live="polite">
          <strong>{preview.revoke?"撤销":"请假"} {preview.changes.length} 天 · {preview.resume} 起恢复</strong>
          {preview.affected.map(t=><p key={t.id}>{t.title} · {formatPeriod(t.period)}{t.setTitle && " · "+t.setTitle} · {t.periods.join("、")}</p>)}
          {!preview.affected.length && <p>暂无受影响任务</p>}
        </section>}
        <button className="primary">{!preview?"预览影响":preview.revoke?"确认撤销":"确认请假"}</button>
      </>}
    </fieldset>
    {message && <p role="status">{message}</p>}
  </form>
}
