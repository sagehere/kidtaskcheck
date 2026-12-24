import {useState,useRef} from "react";
import {api} from "../api/client";
import type {Child,Category} from "../types/api";
type Suggestion={title:string;description:string};
type Row=Suggestion & {selected:boolean;points:number};
export function TaskDrafts({kids,categories,save}:{kids:Child[];categories:Category[];save:(data:Record<string,unknown>)=>Promise<boolean>}){
  const [topic,setTopic]=useState("晚间准备"),[multi,setMulti]=useState(false);
  const [rows,setRows]=useState<Row[]>([]),[error,setError]=useState("");
  const [busy,setBusy]=useState(""),ticket=useRef(0),token=useRef("");
  function cancel(){ticket.current++;setRows([]);setBusy("");setError("")}
  async function generate(ai:boolean){
    const seq=++ticket.current;
    setBusy("generate");setError("");
    try{
      const titles=["刷牙","洗脸","整理书包"];
      const items=ai?await api<Suggestion[]>("/parent/task-drafts",{method:"POST",body:JSON.stringify({topic,multi})}):
        (multi?titles:[topic]).map(title=>({title,description:(multi?title:titles.join("、"))+"。完成后检查，预计 "+(multi?5:15)+" 分钟。"}));
      if(seq===ticket.current){
        token.current=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
        setRows(items.map(r=>({...r,points:5,selected:true})));
      }
    }catch(e){if(seq===ticket.current)setError(String(e))}
    finally{if(seq===ticket.current)setBusy("")}
  }
  function edit(i:number,change:Partial<Row>){setRows(rows.map((r,j)=>i===j?{...r,...change}:r))}
  return <details className="create-disclosure" onToggle={e=>{if(!e.currentTarget.open&&busy!=="save")cancel()}}>
    <summary>任务草稿 · 模板或 AI</summary>
    {!!error&&<p role="alert">{error}</p>}
    {!rows.length?<fieldset disabled={!!busy} className="stack">
      <label>主题<input maxLength={120} value={topic} onChange={e=>setTopic(e.target.value)}/></label>
      <label><input type="checkbox" checked={multi} onChange={e=>setMulti(e.target.checked)}/>拆成多项独立任务</label>
      <button type="button" onClick={()=>generate(false)}>使用本地晚间准备模板</button>
      <small>发送给家庭文本模型的内容为“{topic}”和{multi?"多任务":"单任务"}模式。请勿填写私人信息。</small>
      <button type="button" disabled={!topic.trim()} onClick={()=>generate(true)}>{busy?"生成中…":"确认发送并生成"}</button>
    </fieldset>:<form onSubmit={async e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      const items=rows.filter(r=>r.selected).map(({title,description,points})=>({title,description,points,categoryId:data.get("category"),childIds:data.getAll("kid"),limitCount:1,period:data.get("period")}));
      if(!items.length||!data.has("kid"))return setError("请勾选任务和孩子");
      setBusy("save");
      if(await save({items,token:token.current}))cancel();
      setBusy("");
    }}><fieldset disabled={!!busy} className="stack">
      {rows.map((r,i)=><fieldset key={i}><legend><label><input type="checkbox" checked={r.selected} onChange={e=>edit(i,{selected:e.target.checked})}/>保存第 {i+1} 项</label></legend>
        <label>标题<input disabled={!r.selected} required maxLength={200} value={r.title} onChange={e=>edit(i,{title:e.target.value})}/></label>
        <label>说明<textarea maxLength={2000} value={r.description} onChange={e=>edit(i,{description:e.target.value})}/></label>
        <label>积分<input type="number" min="0" value={r.points} onChange={e=>edit(i,{points:Number(e.target.value)})}/></label>
      </fieldset>)}
      <label>分类<select required name="category">{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>普通任务，每周期一次<select name="period"><option value="daily">每日</option><option value="weekly">每周</option><option value="monthly">每月</option><option value="once">一次性</option></select></label>
      {kids.map(k=><label key={k.id}><input type="checkbox" name="kid" value={k.id}/>{k.display_name}</label>)}
      <button>确认保存所选任务</button>
    </fieldset></form>}
    <button type="button" disabled={busy==="save"} onClick={cancel}>取消草稿</button>
  </details>
}
