import {readFileSync} from "node:fs";
import {createHash,createHmac,randomBytes} from "node:crypto";
import {oncePerDb,ok,fail,id,body,cookie,requireRole,timezoneOffsetMinutes,nowIso,ensureTaskSetSchema,ensureRequiredTaskSchema} from "./utils.js";
import {ensureTrial} from "./trial.js";
import {ensureParentDelegatesSchema} from "./utils.js";
import {pushKeys,pushEndpoint,sendPush} from "./push.js";

const names={tasks:"任务审核",rewards:"奖励核销",help:"孩子求助",sets:"任务集积分处理",remedies:"补救确认"};
const keys=Object.keys(names);
const hash=s=>createHash("sha256").update(s).digest("hex");
const random=()=>randomBytes(32).toString("base64url");
const ensure=env=>oncePerDb(env,"delivery",()=>env.DB.exec(readFileSync(new URL("../../migrations/0046_delivery.sql",import.meta.url),"utf8")));
const clock=s=>typeof s==="string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
function allowed(url){
    try{
        const u=new URL(url);
        return u.protocol==="https:" && !u.username && !u.password &&
            (process.env.WEBHOOK_ORIGINS||"").split(",").includes(u.origin);
    }catch{return false}
}
async function pending(env,p){
    await Promise.all([ensureTrial(env),ensureTaskSetSchema(env),ensureRequiredTaskSchema(env)]);
    const rows=(await env.DB.prepare(`SELECT 'tasks' k,id FROM task_submissions WHERE parent_id=? AND status='pending'
      UNION ALL SELECT 'rewards',id FROM reward_redemptions WHERE parent_id=? AND status='pending'
      UNION ALL SELECT 'sets',id FROM task_set_settlements WHERE parent_id=? AND status='awaiting_decision'
      UNION ALL SELECT 'help',h.id FROM task_help h JOIN children c ON h.child_id=c.id AND c.parent_id=h.parent_id
        WHERE h.parent_id=? AND h.acknowledged_at IS NULL AND c.deleted_at IS NULL
      UNION ALL SELECT 'remedies',l.id FROM point_ledger l JOIN children c ON c.id=l.child_id AND c.parent_id=l.parent_id
        WHERE l.parent_id=? AND c.deleted_at IS NULL AND l.source_type IN ('criticism','task_required_penalty')
        AND l.freeze_status='frozen' AND l.revoked_at IS NULL AND l.remedied_at IS NULL AND l.remedy_deadline_at>? ORDER BY id`)
        .bind(p,p,p,p,p,nowIso()).all()).results;
    return Object.fromEntries(keys.map(k=>[k,rows.filter(r=>r.k===k).map(r=>r.id)]));
}
function snapshot(rows,modes){
    return Object.fromEntries(keys.filter(k=>modes[k]).map(k=>[k,{pending:!!rows[k].length,count:rows[k].length}]));
}

export async function deliveryRoute(path,method,request,env,actor){
    await ensure(env);
    const db=env.DB;
    if(path==="/events"){
        const auth=request.headers.get("authorization")||"";
        if(method!=="GET"||!auth.startsWith("Bearer "))return fail("DENIED","只读授权无效",403);
        const row=await db.prepare(`SELECT d.* FROM delivery_targets d JOIN users u ON u.id=d.parent_id
            WHERE d.kind='events' AND d.token_hash=? AND u.status='active' AND u.deleted_at IS NULL`).bind(hash(auth.slice(7))).first();
        if(!row)return fail("DENIED","授权已撤销",403);
        return Response.json({data:snapshot(await pending(env,row.parent_id),JSON.parse(row.settings).modes)},{headers:{"cache-control":"no-store"}});
    }
    const a=requireRole(actor,["parent","parent_delegate"]);
    const owner=a.delegateId?"delegate:"+a.delegateId:a.id;
    const session=hash(cookie(request,"session")||"");
    const find=()=>db.prepare("SELECT * FROM delivery_targets WHERE parent_id=? AND owner=? AND session_hash=? AND kind='push'").bind(a.id,owner,session).first();
    if(method==="GET"){
        const device=await find();
        if(path.endsWith("/summary"))return ok(device?JSON.parse(device.state).summary||null:null);
        const events=(await db.prepare("SELECT id,settings,last_result,updated,json_extract(state,'$.history') history FROM delivery_targets WHERE parent_id=? AND owner=? AND kind='events'").bind(a.id,owner).all()).results;
        return ok({key:(await pushKeys(env)).publicKey,device:device?JSON.parse(device.settings):null,
            events:events.map(r=>({...r,settings:JSON.parse(r.settings)}))});
    }
    const input=await body(request);
    if(method==="DELETE"){
        if(input.id)await db.prepare("DELETE FROM delivery_targets WHERE parent_id=? AND owner=? AND id=? AND kind='events'").bind(a.id,owner,input.id).run();
        else await db.prepare("DELETE FROM delivery_targets WHERE parent_id=? AND owner=? AND session_hash=? AND kind='push'").bind(a.id,owner,session).run();
        return ok(true);
    }
    const {kind,destination="",modes,from,to}=input;
    if(!["POST","PATCH"].includes(method)||!modes||typeof destination!=="string"||destination.length>3000||
        !Object.keys(modes).every(k=>keys.includes(k)&&["now","merge","off","daily"].includes(modes[k]))||
        keys.some(k=>!Object.hasOwn(modes,k)))return fail("INVALID","订阅参数无效");
    const settings={modes:Object.fromEntries(keys.filter(k=>modes[k]!=="off").map(k=>[k,modes[k]]))};
    if(method==="PATCH"){
        if(a.role!=="parent"||!Object.keys(settings.modes).length||typeof input.id!=="string")
            return fail("INVALID","至少保留一个类别，或撤销授权");
        const result=await db.prepare(`UPDATE delivery_targets SET settings=?,state=json_object('version',COALESCE(json_extract(state,'$.version'),0)),
            lease=NULL,until_ms=0 WHERE parent_id=? AND owner=? AND id=? AND kind='events'`)
            .bind(JSON.stringify(settings),a.id,owner,input.id).run();
        return result.meta.changes?ok(true):fail("NOT_FOUND","授权不存在",404);
    }
    if(kind==="push"){
        if(!pushEndpoint(destination)||!clock(from)||!clock(to)||!clock(input.time)||!cookie(request,"session"))
            return fail("INVALID","请检查推送服务和时间设置");
        Object.assign(settings,{from,to,time:input.time});
        await db.transaction(async()=>{
            const prior=await find();
            await db.prepare("DELETE FROM delivery_targets WHERE kind='push' AND parent_id=? AND owner=? AND (session_hash=? OR destination=?)").bind(a.id,owner,session,destination).run();
            await db.prepare("INSERT INTO delivery_targets(id,parent_id,owner,kind,session_hash,destination,settings,state) VALUES(?,?,?,?,?,?,?,?)")
                .bind(id(),a.id,owner,kind,session,destination,JSON.stringify(settings),prior?.state||"{}").run();
        });
        return ok(true);
    }
    if(kind!=="events"||a.role!=="parent"||!Object.keys(settings.modes).length|| (destination&&!allowed(destination)))
        return fail("INVALID","请选择类别，Webhook 需使用部署者允许的 HTTPS 地址");
    const token=random(),secret=destination?random():null;
    await db.prepare("INSERT INTO delivery_targets(id,parent_id,owner,kind,destination,token_hash,secret,settings) VALUES(?,?,?,?,?,?,?,?)")
        .bind(id(),a.id,owner,kind,destination,hash(token),secret,JSON.stringify(settings)).run();
    return ok({token,secret});
}

export function duePush(state,rows,settings,now,offset){
    const local=new Date(now+offset*60000).toISOString();
    const time=local.slice(11,16),day=local.slice(0,10);
    const {from,to,modes}=settings;
    const quiet=from!==to && (from<to?time>=from&&time<to:time>=from||time<to);
    state.sent??={};
    const fresh=keys.filter(k=>{
        state.sent[k]=modes[k]?rows[k].filter(x=>state.sent[k]?.includes(x)):[];
        return modes[k]&&rows[k].length>state.sent[k].length;
    });
    if(fresh.some(k=>modes[k]==="merge"))state.start??=now;
    else delete state.start;
    if(quiet){state.quiet=true;return []}
    const due=fresh.filter(k=>state.quiet||modes[k]==="now"||
        (modes[k]==="merge"?now-state.start>=300000:time>=settings.time&&day!==state.day));
    delete state.quiet;
    return due;
}

async function deliver(env,row,lease){
    const {DB:db}=env, settings=JSON.parse(row.settings),state=JSON.parse(row.state);
    const rows=await pending(env,row.parent_id);
    const now=Date.now(),offset=await timezoneOffsetMinutes(env);
    let payload,summary,due;
    if(row.kind==="events"){
        const data=snapshot(rows,settings.modes);
        if(JSON.stringify(data)===JSON.stringify(state.last))return;
        if(JSON.stringify(data)!==JSON.stringify(state.event?.data)){
            state.event={id:id(),version:(state.version||0)+1,data};
            state.version=state.event.version;
            state.tries=state.retry=0;
        }
        payload=JSON.stringify(state.event);
    }else{
        const sessions=(await db.prepare("SELECT token FROM sessions WHERE actor_id=? AND actor_type='user' AND expires_at>?").bind(row.owner,nowIso()).all()).results;
        if(!sessions.some(s=>hash(s.token)===row.session_hash)){
            await db.prepare("DELETE FROM delivery_targets WHERE id=? AND lease=?").bind(row.id,lease).run();
            return;
        }
        due=duePush(state,rows,settings,now,offset);
        if(due.length){
            const batch=hash(JSON.stringify(due.map(k=>[k,rows[k]])));
            if(state.batch!==batch){
                state.tries=state.retry=0;
                state.batch=batch;
            }
            summary=due.map(k=>names[k]+" "+rows[k].length+" 项").join("，");
        }
    }
    const save=async(result=null)=>db.prepare(`UPDATE delivery_targets SET state=?,last_result=COALESCE(?,last_result),
        updated=CASE WHEN ? IS NULL THEN updated ELSE ? END WHERE id=? AND parent_id=? AND lease=?`)
        .bind(JSON.stringify(state),result,result,nowIso(),row.id,row.parent_id,lease).run();
    if(!summary&&!payload||state.retry>now||state.tries>=5){
        if(JSON.stringify(state)!==row.state)await save();
        return;
    }
    if(summary)state.summary=summary;
    if(!(await save()).meta.changes)return;
    let status=0;
    try{
        if(payload){
            if(!allowed(row.destination))throw Error();
            const signature=createHmac("sha256",row.secret).update(payload).digest("hex");
            status=(await fetch(row.destination,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
                headers:{"Content-Type":"application/json","X-KidTask-Signature":signature},body:payload})).status;
        }else status=(await sendPush(env,row.destination)).status;
    }catch{status=0}
    if(status>=200&&status<300){
        state.tries=state.retry=0;
        if(payload)state.last=state.event.data;
        else{
            for(const k of due)state.sent[k]=rows[k];
            if(due.some(k=>settings.modes[k]==="merge"))delete state.start;
            if(due.some(k=>settings.modes[k]==="daily"))state.day=new Date(now+offset*60000).toISOString().slice(0,10);
        }
    }else if(summary&&[404,410].includes(status)){
        await db.prepare("DELETE FROM delivery_targets WHERE id=? AND lease=?").bind(row.id,lease).run();
        return;
    }else{
        state.tries=(state.tries||0)+1;
        state.retry=now+15000*2**state.tries;
    }
    if(payload)state.history=[{at:nowIso(),version:state.event.version,status:status||"失败"},...(state.history||[])].slice(0,20);
    await save(String(status||"投递失败"));
}

export async function deliverPending(env){
    await ensure(env);
    const db=env.DB;
    if(!await db.prepare("SELECT 1 FROM delivery_targets LIMIT 1").first())return;
    await ensureParentDelegatesSchema(env);
    const targets=(await db.prepare(`SELECT d.id,d.parent_id FROM delivery_targets d JOIN users u ON u.id=d.parent_id
        WHERE u.deleted_at IS NULL AND u.status='active' AND d.destination<>'' AND d.until_ms<=?
        AND (d.owner=d.parent_id OR EXISTS(SELECT 1 FROM parent_delegates p WHERE p.parent_id=d.parent_id
        AND 'delegate:'||p.id=d.owner AND p.status='active' AND p.deleted_at IS NULL))`).bind(Date.now()).all()).results;
    for(const t of targets){
        const lease=id();
        const row=await db.prepare("UPDATE delivery_targets SET lease=?,until_ms=? WHERE id=? AND parent_id=? AND until_ms<=? RETURNING *")
            .bind(lease,Date.now()+30000,t.id,t.parent_id,Date.now()).first();
        if(!row)continue;
        try{await deliver(env,row,lease)}
        catch{await db.prepare("UPDATE delivery_targets SET last_result='投递异常',updated=? WHERE id=? AND lease=?").bind(nowIso(),row.id,lease).run()}
        finally{await db.prepare("UPDATE delivery_targets SET lease=NULL,until_ms=0 WHERE id=? AND lease=?").bind(t.id,lease).run()}
    }
}
