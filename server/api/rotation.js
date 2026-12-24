import {readFileSync} from "node:fs";
import {periodKey,nextPeriodReset,isWeekdayAllowed} from "../../src/lib/domain.js";
import {oncePerDb,ok,fail,timezoneOffsetMinutes,nowIso,ensureTaskSetSchema} from "./utils.js";

export async function rotations(env,parent,taskId){
    await oncePerDb(env,"rotations",()=>env.DB.exec(readFileSync(new URL("../../migrations/0047_rotations.sql",import.meta.url),"utf8")));
    return (await env.DB.prepare("SELECT * FROM rotations WHERE parent_id=?"+(taskId?" AND task_id=?":""))
        .bind(parent,...(taskId?[taskId]:[])).all()).results;
}
function active(r,key){return r.start_key<=key&&(!r.stop_key||key<r.stop_key)}
function ordinal(key,r){
    if(r.period==="monthly")return +key.slice(0,4)*12+Number(key.slice(5));
    if(r.period==="weekly"){
        const jan4=new Date(Date.UTC(+key.slice(0,4),0,4));
        return Math.floor((+jan4/86400000-(jan4.getUTCDay()||7)+1)/7)+Number(key.slice(6));
    }
    const day=Date.parse(key)/86400000;
    let n=0;
    for(let i=0;i<7;i++){
        if(isWeekdayAllowed(r.weekdays,i*86400000+1,0))
            n+=Math.floor((day+6-i)/7);
    }
    return n;
}
export function duty(r,key){
    const overrides=JSON.parse(r.exceptions);
    if(Object.hasOwn(overrides,key))return overrides[key];
    const ids=JSON.parse(r.members);
    return ids[(ordinal(key,r)-ordinal(r.start_key,r))%ids.length];
}
export function onDuty(rules,t,child,key){
    const r=rules.find(r=>r.task_id===t.id&&r.period===t.period&&active(r,key));
    return !r||duty(r,key)===child;
}
export async function rotationRoute(env,parent,input){
    const {taskId,action,order,key,other,child}=input;
    const db=env.DB, offset=await timezoneOffsetMinutes(env),now=nowIso();
    const t=await db.prepare("SELECT * FROM tasks WHERE id=? AND parent_id=? AND deleted_at IS NULL").bind(taskId,parent).first();
    if(!t||!["daily","weekly","monthly"].includes(t.period))return fail("INVALID","请选择周期任务");
    const rules=await rotations(env,parent,t.id);
    const current=periodKey(t.period,now,offset);
    const r=rules.find(x=>x.period===t.period&&active(x,current));
    const members=(await db.prepare(`SELECT c.id,c.display_name FROM task_assignees a JOIN children c ON c.id=a.child_id
        WHERE a.task_id=? AND c.parent_id=? AND c.deleted_at IS NULL AND c.status='active'`).bind(t.id,parent).all()).results;
    const ids=members.map(m=>m.id);
    const slots=[];
    for(let at=now;slots.length<12;at=nextPeriodReset(t.period,at,offset)){
        if(t.period==="daily"&&!isWeekdayAllowed(t.enabled_weekdays,at,offset))continue;
        const k=periodKey(t.period,at,offset);
        slots.push({key:k,child:r&&active(r,k)?duty(r,k):undefined});
    }
    if(action==="preview")return ok({members,slots,order:r?JSON.parse(r.members):[],stop:r?.stop_key,current,before:r?.exceptions});
    const conflict=()=>fail("CONFLICT","排班已变化或已有提交，请重新预览",409);
    if(input.current!==current)return conflict();
    if(action==="stop"&&r){
        await db.prepare("UPDATE rotations SET stop_key=? WHERE task_id=? AND parent_id=? AND start_key=?")
          .bind(periodKey(t.period,nextPeriodReset(t.period,now,offset),offset),taskId,parent,r.start_key).run();
        return ok(true);
    }
    const submitted=async k=>db.prepare("SELECT 1 FROM task_submissions WHERE parent_id=? AND task_id=? AND period_key=?").bind(parent,taskId,k).first();
    if(action==="start"){
        if(r||await submitted(current))return conflict();
        if(!t.is_active||!Array.isArray(order)||order.length<2||order.length!==ids.length||
           new Set(order).size!==ids.length||order.some(x=>!ids.includes(x)))return fail("INVALID","请先为启用的任务分配至少两个有效孩子");
        await ensureTaskSetSchema(env);
        if(await db.prepare("SELECT 1 FROM task_set_members m JOIN task_sets s ON s.id=m.task_set_id WHERE m.task_id=? AND s.parent_id=? AND s.deleted_at IS NULL").bind(taskId,parent).first())
            return fail("INVALID","任务集成员不能启用轮值");
        await db.prepare("INSERT INTO rotations(parent_id,task_id,start_key,period,members,weekdays) VALUES(?,?,?,?,?,?)")
            .bind(parent,t.id,current,t.period,JSON.stringify(order),t.enabled_weekdays||"[0,1,2,3,4,5,6]").run();
        return ok(true);
    }
    if(!r||!slots.some(s=>s.key===key&&s.child)||await submitted(key)||input.before!==r.exceptions)return conflict();
    const changes=JSON.parse(r.exceptions);
    if(action==="skip")changes[key]=null;
    else if(action==="cover"&&ids.includes(child))changes[key]=child;
    else if(action==="swap"&&key!==other&&slots.some(s=>s.key===other&&s.child)){
        if(await submitted(other))return conflict();
        changes[key]=duty(r,other);
        changes[other]=duty(r,key);
    }else return fail("INVALID","请选择有效班次");
    await db.prepare("UPDATE rotations SET exceptions=? WHERE parent_id=? AND task_id=? AND start_key=?")
        .bind(JSON.stringify(changes),parent,t.id,r.start_key).run();
    return ok(true);
}
