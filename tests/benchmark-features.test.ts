import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetTestEnv } from "./helpers/setup";
import { handleParentRoutes } from "../server/api/routes/parent.js";
import { handleChildRoutes } from "../server/api/routes/child.js";
import { generateCartoonReportImage, generatePrintChecklistImage, generateScheduleImage, previousCompletedReportRange } from "../server/api/ai/orchestrator.js";

let env: any;
const parent = { type:"user", role:"parent", id:"p", displayName:"P" };
const starter = { username:"c", password:"test-only", displayName:"PRIVATE", token:"a".repeat(32) };
const request = (path:string, method:string, data:any) => new Request("http://localhost/api"+path, {method, body:JSON.stringify(data)});
const send = (path:string, data:any, method="POST") => handleParentRoutes(path,method,request(path,method,data),env,parent);
beforeEach(() => {
  env = resetTestEnv();
  env.DB.exec("INSERT INTO users(id,username,password_hash,role,display_name) VALUES('p','p','x','parent','P')");
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("rolls back a failed starter, retries once and awards exactly one game", async () => {
  const db=env.DB;
  db.exec("CREATE TRIGGER stop_setup BEFORE INSERT ON rewards BEGIN SELECT RAISE(ABORT,'injected'); END");
  await expect(send("/parent/starter",starter)).rejects.toThrow("injected");
  for(const table of ["children","task_categories","tasks","task_assignees","rewards"]) expect(db.dump(table)).toHaveLength(0);
  db.exec("DROP TRIGGER stop_setup");
  for(let i=0;i<2;i++) expect((await send("/parent/starter",starter))!.status).toBe(200);
  expect(db.dump("children")).toHaveLength(1);
  expect(db.dump("tasks")).toHaveLength(2);
  expect(db.dump("rewards")).toHaveLength(1);
  const actor={...db.dump("children")[0],role:"child",type:"child"};
  const post=(path:string,data:any) => handleChildRoutes(path,"POST",request(path,"POST",data),env,actor);
  for(const task of db.dump("tasks")) expect((await post("/task-submissions",{taskId:task.id}))!.status).toBe(200);
  expect(db.dump("point_ledger")).toHaveLength(0);
  for(const row of db.dump("task_submissions")){
    const path="/task-submissions/"+row.id+"/review";
    expect((await send(path,{approved:true},"PATCH"))!.status).toBe(200);
    const read = new Request("http://localhost/api"+path);
    expect(await (await handleParentRoutes(path,"GET",read,env,parent))!.json()).toMatchObject({data:{status:"approved"}});
    expect((await handleParentRoutes(path,"GET",read,env,{...parent,id:"other"}))!.status).toBe(404);
    expect(await (await send(path,{approved:false},"PATCH"))!.text()).toContain("已通过");
  }
  const rewardId=db.dump("rewards")[0].id;
  expect((await post("/reward-redemptions",{rewardId}))!.status).toBe(200);
  db.exec("UPDATE rewards SET cost_points=15");
  const warehouse=async()=> (await (await handleChildRoutes("/warehouse","GET",new Request("http://localhost/warehouse"),env,actor))!.json()).data[0];
  expect(await warehouse()).toMatchObject({cost_points:8,charged_points:8});
  db.exec("UPDATE reward_redemptions SET charged_points=0");
  expect((await warehouse()).cost_points).toBe(0);
  db.exec("UPDATE reward_redemptions SET charged_points=NULL");
  expect((await warehouse()).cost_points).toBeNull();
  expect(db.dump("point_ledger").map((r:any)=>r.amount).sort()).toEqual([-8,3,5]);
});

async function trial() {
  await send("/parent/starter",starter);
  const db=env.DB, actor={...db.dump("children")[0],role:"child",type:"child"};
  const taskId=db.dump("tasks")[0].id;
  const post=(path:string,data:any)=>handleChildRoutes(path,"POST",request(path,"POST",data),env,actor);
  const read=async (path:string)=> (await (await handleChildRoutes(path.split("?")[0],"GET",new Request("http://localhost"+path),env,actor))!.json()).data;
  return {db,actor,taskId,post,read};
}

it("replays one submission intent and acknowledges help once even after read-all",async()=>{
  const {db,taskId,post,read}=await trial();
  db.exec("UPDATE tasks SET limit_count=3");
  for(const token of ["a","a","b"]) expect((await post("/task-submissions",{taskId,token:token.repeat(32)}))!.status).toBe(200);
  expect(db.dump("task_submissions")).toHaveLength(2);
  expect(db.dump("notifications")).toHaveLength(2);
  for(let i=0;i<2;i++) expect((await post("/task-submissions/help",{taskId,reason:"需要一起做"}))!.status).toBe(200);
  expect(db.dump("notifications")).toHaveLength(3);
  db.exec("UPDATE notifications SET read_at=CURRENT_TIMESTAMP");
  const path="/tasks/help/"+db.dump("task_help")[0].id;
  const ack=(a:any)=>handleParentRoutes(path,"PATCH",request(path,"PATCH",{}),env,a);
  expect((await ack({...parent,id:"other"}))!.status).toBe(404);
  await ack({...parent,role:"parent_delegate"});
  await ack(parent);
  expect(db.dump("notifications")).toHaveLength(4);
  expect((await read("/dashboard/child")).tasks.find((t:any)=>t.id===taskId).helpStatus).toBe("received");
  expect(db.dump("point_ledger")).toHaveLength(0);
});

it("rechecks the business date and daily scope atomically at the month and week boundary",async()=>{
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-05-31T15:59:00Z"));
  const {db,actor,taskId}=await trial();
  db.exec("UPDATE tasks SET is_required=1,required_count=1,required_penalty_points=2");
  const path="/tasks/daily-exemptions", childId=actor.id;
  const preview=async()=> (await (await send(path,{childId}))!.json()).data;
  const foreign = await handleParentRoutes(path,"POST",request(path,"POST",{childId}),env,{...parent,id:"other"});
  expect(foreign!.status).toBe(404);
  const old=await preview();
  expect(old.rows).toHaveLength(2);
  db.exec("CREATE TRIGGER stop_batch BEFORE INSERT ON task_required_penalties WHEN (SELECT COUNT(*) FROM task_required_penalties)=1 BEGIN SELECT RAISE(ABORT,'batch failed'); END");
  await expect(send(path,{childId,preview:old})).rejects.toThrow("batch failed");
  db.exec("DROP TRIGGER stop_batch");
  expect(db.dump("task_required_penalties")).toHaveLength(0);
  vi.setSystemTime(new Date("2026-06-01T01:00:00Z"));
  expect((await send(path,{childId,preview:old}))!.status).toBe(409);
  const today=await preview();
  await db.prepare("UPDATE tasks SET period='weekly' WHERE id=?").bind(taskId).run();
  expect((await send(path,{childId,preview:today}))!.status).toBe(409);
  const current=await preview();
  expect(current.rows).toHaveLength(1);
  expect((await send(path,{childId,preview:current}))!.status).toBe(200);
  expect((await send(path,{childId,preview:current}))!.status).toBe(409);
  expect(db.dump("task_required_penalties")).toHaveLength(1);
  expect(db.dump("point_ledger")).toHaveLength(0);
  await send("/tasks/"+current.rows[0].id+"/required-penalty-exemptions",{childId},"DELETE");
  expect(db.dump("task_required_penalties")).toHaveLength(0);
});

it("compares verified weeks, deduplicates family days and flags gaps",async()=>{
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-06-01T01:00:00Z"));
  const {db,actor,taskId,read}=await trial();
  const goal={taskId,days:1};
  expect((await send("/tasks/family-goal",goal))!.status).toBe(200);
  db.exec("INSERT INTO children(id,parent_id,display_name,username,password_hash) VALUES('second','p','B','second','x')");
  db.prepare("INSERT INTO task_assignees(task_id,child_id) VALUES(?,'second')").bind(taskId).run();
  for(const [i,day] of ["05-31","06-01","06-01","06-01"].entries())
    db.prepare("INSERT INTO task_submissions(id,parent_id,child_id,task_id,status,period_key,submitted_at) VALUES(?,'p',?,?,'approved',?,?)")
      .bind("s"+i,i===3?"second":actor.id,taskId,day,"2026-"+day+"T00:00:00Z").run();
  const path="/child-progress?taskId="+taskId;
  expect(await read(path)).toMatchObject({current:1,previous:1,best:1});
  expect((await read("/dashboard/child")).familyGoal).toMatchObject({mine:1,total:1});
  db.prepare("INSERT INTO activity_archive_facts VALUES('task','f','p',?,'2026-05-29T00:00:00Z',?)").bind(actor.id,JSON.stringify({task_id:taskId})).run();
  expect(await read(path)).toMatchObject({previous:2,best:2});
  db.prepare("INSERT INTO activity_archives(id,parent_id,child_id,month_key,history_complete) VALUES('a','p',?,'2026-05',0)").bind(actor.id).run();
  expect(await read(path)).toMatchObject({previous:null,best:null,incomplete:true,current:1});
  expect(db.dump("point_ledger")).toHaveLength(0);
});

it("uses the same family privacy policy for six purposes and stops stale requests", async () => {
  await send("/parent/starter",starter);
  const db=env.DB;
  db.exec("UPDATE children SET ai_enabled=1; UPDATE task_categories SET name='PRIVATE_CATEGORY' WHERE owner_id='p'; UPDATE tasks SET title='PRIVATE'; UPDATE rewards SET title='PRIVATE'");
  const child=db.dump("children")[0];
  const service="/parent/ai-service";
  const config={nickname:"小星",hideFreeText:true,baseUrl:"https://ai.example.com",apiKey:"test",model:"text",prompt:"你好 {child_name}",
    imageBaseUrl:"https://img.example.com",imageApiKey:"test",imagePrompt:"漫画",scheduleImagePrompt:"日程",checklistImagePrompt:"清单"};
  const payloads:string[]=[];
  vi.stubGlobal("fetch",vi.fn(async (_url,init) => {
    payloads.push(init.body);
    return Response.json({choices:[{message:{content:"OK"}}],data:[{url:"https://example.com/image.jpg"}]});
  }));
  expect((await send(service,config,"PATCH"))!.status).toBe(200);
  expect(payloads).toHaveLength(0);
  for (const type of ["greeting","weeklyReport","monthlyReport"]) {
    const res=await send(service+"/preview",{childId:child.id,type});
    expect(res!.status).toBe(200);
  }
  await generateCartoonReportImage(env,child,"weekly",previousCompletedReportRange("weekly",new Date(),480));
  await generatePrintChecklistImage(env,child);
  await generateScheduleImage(env,child);
  expect(payloads).toHaveLength(6);
  for(const payload of payloads){
    expect(payload).toContain("小星");
    expect(payload).not.toContain("PRIVATE");
  }
  expect(payloads[4]).toContain("任务 2");
  expect(payloads[5]).toContain("任务 2");
  await send(service,{hideFreeText:false},"PATCH");
  await generatePrintChecklistImage(env,child);
  expect(payloads[6]).toContain("PRIVATE_CATEGORY");
  await send(service,{hideFreeText:true},"PATCH");
  vi.stubGlobal("fetch",vi.fn(async () => {
    await send(service,{nickname:"新称呼"},"PATCH");
    return Response.json({choices:[{message:{content:""}}]});
  }));
  expect((await send(service+"/preview",{childId:child.id,type:"greeting"}))!.ok).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("counts only approved prerequisites, hides unassigned names and checks family stock", async () => {
  await send("/parent/starter",starter);
  const db=env.DB;
  const actor={...db.dump("children")[0],role:"child",type:"child"};
  const [task]=db.dump("tasks");
  const [reward]=db.dump("rewards");
  db.prepare("INSERT INTO reward_prerequisites(reward_id,task_id,required_count) VALUES(?,?,1)").bind(reward.id,task.id).run();
  db.exec("UPDATE rewards SET cost_points=0,stock=1");
  const read=async () => {
    const path="/dashboard/child";
    const response=await handleChildRoutes(path,"GET",new Request("http://localhost/api"+path),env,actor);
    return (await response!.json()).data.rewards[0];
  };
  const path="/task-submissions";
  await handleChildRoutes(path,"POST",request(path,"POST",{taskId:task.id}),env,actor);
  expect((await read()).missingTasks).toEqual([{taskId:task.id,title:task.title,completed:0,required_count:1}]);
  db.exec("DELETE FROM task_assignees");
  expect((await read()).missingTasks[0].title).toBe("前置任务");
  expect((await read()).missingTasks[0]).not.toHaveProperty("taskId");
  await send("/task-submissions/"+db.dump("task_submissions")[0].id+"/review",{approved:true},"PATCH");
  expect((await read()).missingTasks).toEqual([]);
  db.exec("INSERT INTO children(id,parent_id,username,password_hash,display_name) VALUES('other','p','other','x','Other')");
  db.prepare("INSERT INTO reward_redemptions(id,reward_id,child_id,parent_id,period_key,status,requested_at) VALUES('other',?,'other','p','today','pending',CURRENT_TIMESTAMP)").bind(reward.id).run();
  expect(await read()).toMatchObject({soldOut:1,usedCount:0});
});

import {schedulerTick} from "../server/scheduler-tick.mjs";
async function leave(childId:string,start:string,end=start,revoke=false){
  const path="/tasks/leave", input={childId,start,end,revoke};
  const preview=(await (await send(path,input))!.json()).data;
  expect(preview).toBeTruthy();
  expect((await send(path,{...input,preview}))!.status).toBe(200);
  return preview;
}

it("appends edited templates only once and rejects duplicate names and foreign children",async()=>{
  const {actor,db}=await trial();
  const input={childId:actor.id,token:"b".repeat(32),scene:"起床",names:["洗脸","叠被子","选音乐"],scores:[1,2,3]};
  const path="/parent/starter";
  expect((await send(path,{...input,childId:"other"}))!.status).toBe(403);
  for(let i=0;i<2;i++)expect((await send(path,input))!.status).toBe(200);
  expect((await send(path,{...input,token:"c".repeat(32)}))!.status).toBe(409);
  expect(db.dump("tasks")).toHaveLength(4);
  expect(db.dump("rewards")[1]).toMatchObject({title:"选音乐",cost_points:3});
});

it.each([true,false])("keeps pre-leave submissions across midnight, approved=%s",async approved=>{
  vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-05-31T01:00:00Z"));
  const {actor,db,post,read,taskId}=await trial();
  db.exec("UPDATE tasks SET is_required=1,required_count=1,required_penalty_points=2,updated_at='2026-05-31T00:00:00Z'");
  const taskIds=db.dump("tasks").map((t:any)=>t.id);
  expect((await send("/task-sets",{taskIds,title:"晨间",windowType:"daily",isActive:true}))!.ok).toBe(true);
  expect((await post("/task-submissions",{taskId}))!.ok).toBe(true);
  const preview=await leave(actor.id,"2026-05-31","2026-06-01");
  expect(preview.resume).toBe("2026-06-02");
  expect((await read("/dashboard/child")).taskSets[0].progress).toMatchObject({total:0,pending:1});
  expect((await post("/task-submissions",{taskId:taskIds[1]}))!.status).toBe(409);
  vi.setSystemTime(new Date("2026-06-02T01:00:00Z"));
  await schedulerTick(env);
  const row=db.dump("task_submissions")[0];
  expect((await send("/task-submissions/"+row.id+"/review",{approved,note:"请休息"},"PATCH"))!.ok).toBe(true);
  await schedulerTick(env);await schedulerTick(env);
  expect(db.dump("task_required_penalties")).toHaveLength(0);
  expect(db.dump("task_set_settlements")).toHaveLength(approved?1:0);
  expect(db.dump("point_ledger").map((r:any)=>r.amount)).toEqual(approved?[3]:[]);
  expect((await read("/dashboard/child")).taskSets[0].progress.total).toBe(2);
});

it("rechecks leave scope, partial cancellation and weekly targets",async()=>{
  vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-06-01T02:00:00Z"));
  const {actor,db,taskId,read}=await trial();
  db.exec("UPDATE tasks SET enabled_weekdays='[1,2,3,4,5]'");
  db.prepare("UPDATE tasks SET period='weekly' WHERE id=?").bind(taskId).run();
  const taskIds=db.dump("tasks").map((t:any)=>t.id);
  await send("/task-sets",{taskIds,title:"周目标",windowType:"weekly",isActive:true});
  const input={start:"2026-06-02",end:"2026-06-03",childId:actor.id};
  const total=async()=> (await read("/dashboard/child")).taskSets[0].progress.total;
  expect(await total()).toBe(6);
  expect((await send("/tasks/leave",{...input,childId:"foreign"}))!.status).toBe(404);
  expect((await send("/tasks/leave",{...input,start:"2026-05-31"}))!.status).toBe(400);
  const preview=await leave(actor.id,input.start,input.end);
  expect(await total()).toBe(4);
  await leave(actor.id,input.start,input.start,true);
  expect((await send("/tasks/leave",{...input,preview}))!.status).toBe(409);
  expect(await total()).toBe(5);
  await leave(actor.id,"2026-06-01","2026-06-05");
  expect(await total()).toBe(0);
});

it("keeps monthly obligations for remaining days and ignores full leave only for the selected child",async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2026-06-01T01:00:00Z"));
  const {actor,db,taskId,read}=await trial();
  db.exec(`UPDATE tasks SET period='monthly',is_required=1,required_count=1,required_penalty_points=2,updated_at='2026-06-01T00:00:00Z';
    INSERT INTO children(id,parent_id,display_name,username,password_hash) VALUES('other','p','B','other','x');
    INSERT INTO task_assignees(task_id,child_id) SELECT id,'other' FROM tasks;
    INSERT INTO point_ledger(id,parent_id,child_id,amount,source_type,source_id,created_at)
    SELECT id,'p',id,10,'task',id,'2026-06-01T01:00:00Z' FROM children`);
  const taskIds=db.dump("tasks").map((r:any)=>r.id);
  expect((await send("/task-sets",{taskIds,title:"月目标",windowType:"monthly",isActive:true}))!.ok).toBe(true);
  const progress=async()=> (await read("/dashboard/child")).taskSets[0].progress;
  await leave(actor.id,"2026-06-01","2026-06-29");
  expect((await progress()).total).toBe(2);
  await leave(actor.id,"2026-06-30");
  expect((await progress()).total).toBe(0);
  vi.setSystemTime(new Date("2026-07-01T01:00:00Z"));
  await schedulerTick(env);
  expect((await progress()).total).toBe(2);
  expect(db.dump("task_set_settlements")).toMatchObject([{child_id:"other",status:"awaiting_decision"}]);
  expect(db.dump("task_required_penalties").filter((r:any)=>r.task_id===taskId)).toMatchObject([{child_id:"other",penalty_points:2}]);
});
