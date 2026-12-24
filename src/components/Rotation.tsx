import {useRef,useState} from "react";
import {api} from "../api/client";
import type {Task,Child} from "../types/api";
type Schedule={members:Child[];order:string[];current:string;stop?:string;before?:string;slots:{key:string;child?:string|null}[]};
export function Rotation({tasks}:{tasks:Task[]}){
  const [schedule,set]=useState<Schedule>(),[taskId,choose]=useState("");
  const [order,sort]=useState<string[]>([]),[message,note]=useState(""),[busy,lock]=useState(false);
  const seq=useRef(0);
  const name=(id:string)=>schedule?.members.find(m=>m.id===id)?.display_name||"已停用";
  async function apply(task:string,action="preview",extra={}){
    const n=++seq.current;
    choose(task);note("");
    if(action==="preview")set(undefined);
    if(!task)return;
    lock(true);
    const send=(cmd:string)=>api<Schedule>("/tasks/rotation",{method:"POST",body:JSON.stringify({
      taskId:task,action:cmd,current:schedule?.current,before:schedule?.before,order,...extra
    })});
    try{
      if(action!=="preview")await send(action);
      const result=await send("preview");
      if(seq.current===n){
        set(result);sort(result.order.length?result.order:result.members.map(m=>m.id));
        if(action!=="preview")note("排班已保存");
      }
    }catch(e){note(String(e))}
    finally{lock(false)}
  }
  const active=!!schedule?.order.length;
  const slots=schedule?.slots.filter(s=>s.child)||[];
  return <details className="create-disclosure"><summary>多孩轮值</summary>
    <fieldset className="stack" disabled={busy}>
      <label>周期任务<select value={taskId} onChange={e=>void apply(e.target.value)}>
        <option value="">选择已分配给多个孩子的任务</option>
        {tasks.filter(t=>t.period!=="once"&&!t.taskSetId).map(t=><option key={t.id} value={t.id}>{t.title}</option>)}
      </select></label>
      <span role="status">{message}</span>
      {schedule&&<>
        <small>按任务周期轮换，必做扣分和补救由当值人承担。调整只影响所选班次，提交后锁定。</small>
        {order.map((member,i)=><div key={member}>{i+1}. {name(member)} {!active&&i>0&&<button type="button" onClick={()=>{
          const copy=[...order];copy.splice(i,1);copy.splice(i-1,0,member);sort(copy)
        }}>上移</button>}</div>)}
        {schedule.slots.map((s,i)=><span key={s.key}>{s.key} · {s.child===null?"已跳过":s.child?name(s.child):active?"恢复普通分配":order.length?name(order[i%order.length]):"未分配"}</span>)}
        {!active?<button disabled={order.length<2} type="button" onClick={()=>apply(taskId,"start")}>从本期开始轮值</button>:<>
          {!!slots.length&&<form className="stack" onSubmit={e=>{
            e.preventDefault();
            const form=new FormData(e.currentTarget);
            void apply(taskId,String(form.get("action")),Object.fromEntries(form));
          }}>
            <label>调整班次<select name="key">{slots.map(s=><option key={s.key}>{s.key}</option>)}</select></label>
            <label>操作<select name="action"><option value="skip">跳过本次并免扣</option><option value="swap">互换两个班次</option><option value="cover">临时代班</option></select></label>
            <label>互换对象<select name="other" defaultValue={slots[1]?.key}>{slots.map(s=><option key={s.key}>{s.key}</option>)}</select></label>
            <label>代班孩子<select name="child">{schedule.members.map(m=><option key={m.id} value={m.id}>{m.display_name}</option>)}</select></label>
            <button>确认调整</button>
          </form>}
          <small>普通分配将恢复给 {schedule.members.map(m=>m.display_name).join("、")}，必做任务每人独立结算。</small>
          {schedule.stop?<span>将于 {schedule.stop} 停止轮值</span>:<button type="button" onClick={()=>apply(taskId,"stop")}>下周期恢复普通分配</button>}
        </>}
      </>}
    </fieldset>
  </details>
}
