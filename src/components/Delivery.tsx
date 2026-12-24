import {useState} from "react";
import {api} from "../api/client";

const labels={tasks:"任务审核",rewards:"奖励核销",help:"孩子求助",sets:"任务集积分处理",remedies:"补救确认"};
type Prefs={modes:Record<string,string>;from:string;to:string;time:string};
type Settings={key:string;device:Prefs|null;events:{id:string;settings:Prefs;last_result:string;updated:string;history?:string}[]};
const path="/parent/delivery";
export function Delivery({admin}:{admin:boolean}){
  const [data,set]=useState<Settings>(),[message,note]=useState(""),[busy,lock]=useState(false);
  const [credentials,show]=useState<{token:string;secret:string}>();
  async function run(action?:()=>Promise<string>){
    lock(true);note("");
    try{
      if(action)note(await action());
      set(await api<Settings>(path));
    }catch(e){note(String(e))}
    finally{lock(false)}
  }
  async function save(form:FormData,push:boolean){
    const modes=Object.fromEntries(Object.keys(labels).map(k=>[k,form.get(k)||"off"]));
    const input=Object.fromEntries(form);
    if(push){
      if(!data||!navigator.serviceWorker||!("PushManager" in window))throw Error("此设备不支持推送，请使用 HTTPS 或保留站内通知");
      if(await Notification.requestPermission()!=="granted")throw Error("未授权，站内通知仍可使用");
      await navigator.serviceWorker.register("/parent-push.js");
      const reg=await navigator.serviceWorker.ready;
      const sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:data.key});
      input.destination=sub.endpoint;
    }
    const result=await api<{token:string;secret:string}>(path,{method:"POST",body:JSON.stringify({...input,kind:push?"push":"events",modes})});
    if(!push)show(result);
    return push?"本机推送已保存":"授权已创建，请立即保存凭据";
  }
  function remove(id?:string){
    void run(async()=>{
      await api(path,{method:"DELETE",body:JSON.stringify({id})});
      if(!id&&navigator.serviceWorker){
        const reg=await navigator.serviceWorker.getRegistration("/");
        await (await reg?.pushManager.getSubscription())?.unsubscribe();
      }
      show(undefined);
      return id?"已撤销":"已退订";
    });
  }
  return <details className="panel" onToggle={e=>{if(e.currentTarget.open)void run();else show(undefined)}}>
    <summary>家长推送{admin?"与只读事件":""}</summary>
    <p role="status">{message}</p>
    {data&&[true,...(admin?[false]:[])].map(push=><form key={String(push)} onSubmit={e=>{
      e.preventDefault();const form=new FormData(e.currentTarget);void run(()=>save(form,push));
    }}>
      <fieldset className="stack" disabled={busy}><legend>{push?"本机浏览器推送":"创建只读授权"}</legend>
      {Object.entries(labels).map(([k,label])=>push?<label key={k}>{label}
        <select name={k} defaultValue={data.device?data.device.modes[k]||"off":k==="help"?"now":"merge"}>
          <option value="off">关闭</option><option value="now">即时</option><option value="merge">合并 5 分钟</option><option value="daily">每日汇总</option>
        </select></label>:<label key={k}><input name={k} type="checkbox" value="now"/>{label}</label>)}
      {push?<>
        <small>使用系统时区。静默起止相同表示不静默。推送仅含类别和数量。</small>
        {(["from","to","time"] as const).map((k,i)=><label key={k}>{["静默开始","静默结束","每日汇总"][i]}<input type="time" required name={k} defaultValue={data.device?.[k]||["22:00","07:00","19:00"][i]}/></label>)}
        {data.device&&<button type="button" onClick={()=>remove()}>退订本机</button>}
      </>:<label>Webhook 地址（可选）<input type="url" name="destination" placeholder="https://"/></label>}
      <button>{push?"启用并保存本机推送":"生成只读凭据"}</button>
      </fieldset>
    </form>)}
    {credentials&&<p style={{overflowWrap:"anywhere"}}>仅显示一次，请妥善保管<br/>GET /api/events<br/>Authorization: Bearer {credentials.token}<br/>{credentials.secret&&"签名密钥 "+credentials.secret}</p>}
    {data?.events.map(r=><div key={r.id} className="stack">
      <strong>授权 {r.id.slice(0,8)} · {Object.keys(r.settings.modes).map(k=>labels[k as keyof typeof labels]).join("、")}</strong>
      <small>{r.updated} {r.last_result||"暂无投递记录"}</small>
      <details><summary>调整类别和查看近期投递</summary>
        <form onSubmit={e=>{
          e.preventDefault();
          const form=new FormData(e.currentTarget);
          const modes=Object.fromEntries(Object.keys(labels).map(k=>[k,form.has(k)?"now":"off"]));
          void run(async()=>{
            await api(path,{method:"PATCH",body:JSON.stringify({id:r.id,modes})});
            return "授权范围已更新";
          });
        }}>
          {Object.entries(labels).map(([k,label])=><label key={k}><input name={k} type="checkbox" defaultChecked={!!r.settings.modes[k]}/>{label}</label>)}
          <button disabled={busy}>更新授权</button>
        </form>
        {JSON.parse(r.history||"[]").map((item:{at:string;status:string;version:number},i:number)=><p key={i}>{item.at} · 版本 {item.version} · {item.status}</p>)}
      </details>
      <button type="button" disabled={busy} onClick={()=>remove(r.id)}>撤销授权</button>
    </div>)}
  </details>
}
