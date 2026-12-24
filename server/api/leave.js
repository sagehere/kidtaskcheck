import { readFileSync } from "node:fs";
import { localDateKey, periodKey, isWeekdayAllowed, taskSubmissionDeadlineState } from "../../src/lib/domain.js";
import { oncePerDb, timezoneOffsetMinutes, ok, fail, DAY_MS } from "./utils.js";
import { rotations, onDuty } from "./rotation.js";

export async function leaveDays(env,parent,child) {
    await oncePerDb(env,"child-leave",()=>env.DB.exec(readFileSync(new URL("../../migrations/0048_child_leave.sql",import.meta.url),"utf8")));
    const rows=await env.DB.prepare("SELECT day FROM child_leave WHERE parent_id=? AND child_id=? ORDER BY day").bind(parent,child).all();
    return new Set(rows.results.map(row=>row.day));
}

export async function leaveRoute(env,parent,input) {
    const {childId,start,end,revoke=false,preview}=input||{};
    const offset=await timezoneOffsetMinutes(env), today=localDateKey(undefined,offset);
    if(typeof childId!=="string" || !await env.DB.prepare("SELECT 1 FROM children WHERE parent_id=? AND id=? AND deleted_at IS NULL").bind(parent,childId).first())
        return fail("NOT_FOUND","未找到孩子",404);
    const days=await leaveDays(env,parent,childId);
    if(start===undefined && end===undefined)return ok({today,dates:[...days].filter(day=>day>=today)});
    const valid=d=>typeof d==="string" && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d;
    if(!valid(start)||!valid(end)||start<today||end<start||Date.parse(end)-Date.parse(start)>=366*DAY_MS||typeof revoke!=="boolean")
        return fail("BAD_RANGE","请选择今天起最多 366 天的有效日期");
    const changes=[];
    for(let n=Date.parse(start);n<=Date.parse(end);n+=DAY_MS){
        const day=new Date(n).toISOString().slice(0,10);
        if(days.has(day)===revoke)changes.push(day);
    }
    if(!changes.length)return fail("NO_CHANGE","所选日期无需变更");
    for(const day of changes)if(revoke)days.delete(day);else days.add(day);
    const rules=await rotations(env,parent);
    const tasks=(await env.DB.prepare(`SELECT t.id,t.title,t.period,t.enabled_weekdays,t.submission_deadline_json,t.is_required,s.title setTitle
        FROM tasks t JOIN task_assignees a ON a.task_id=t.id
        LEFT JOIN task_set_members m ON m.task_id=t.id
        LEFT JOIN task_sets s ON s.id=m.task_set_id AND s.parent_id=t.parent_id AND s.is_active=1 AND s.deleted_at IS NULL
        WHERE t.parent_id=? AND a.child_id=? AND t.is_active=1 AND t.deleted_at IS NULL ORDER BY t.id`).bind(parent,childId).all()).results;
    const affected=[];
    for(const task of tasks){
        const periods=new Set();
        for(const day of changes){
            const at=new Date(Date.parse(day)-offset*60000);
            const key=periodKey(task.period,at,offset);
            if(isWeekdayAllowed(task.enabled_weekdays,at,offset)&&onDuty(rules,task,childId,key)
                && !taskSubmissionDeadlineState(task.period,task.submission_deadline_json,at,offset).locked)periods.add(key);
        }
        if(periods.size)affected.push({id:task.id,title:task.title,period:task.period,setTitle:task.setTitle,periods:[...periods]});
    }
    let resume=revoke?start:new Date(Date.parse(end)+DAY_MS).toISOString().slice(0,10);
    while(days.has(resume))resume=new Date(Date.parse(resume)+DAY_MS).toISOString().slice(0,10);
    const result={childId,today,start,end,revoke,changes,affected,resume};
    if(preview===undefined)return ok(result);
    if(JSON.stringify(result)!==JSON.stringify(preview))return fail("STALE","日期或任务已变化，请重新预览",409);
    const sql=revoke?"DELETE FROM child_leave WHERE parent_id=? AND child_id=? AND day=?":"INSERT INTO child_leave(parent_id,child_id,day) VALUES(?,?,?)";
    for(const day of changes)await env.DB.prepare(sql).bind(parent,childId,day).run();
    return ok(true);
}
