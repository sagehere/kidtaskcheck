import {beforeEach,expect,it,vi,afterEach} from "vitest";
import {resetTestEnv} from "./helpers/setup";
import {handleParentRoutes} from "../server/api/routes/parent.js";
let env:any;
const parent={type:"user",role:"parent",id:"p",displayName:"P"};
const post=(path:string,data:any)=>handleParentRoutes(path,"POST",new Request("http://localhost/api"+path,{method:"POST",body:JSON.stringify(data)}),env,parent);
beforeEach(async()=>{
  env=resetTestEnv();
  env.DB.exec("INSERT INTO users(id,username,password_hash,role,display_name) VALUES('p','p','x','parent','P')");
  await post("/parent/starter",{username:"first",password:"test-only",displayName:"First",token:"a".repeat(32)});
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()});
it("rolls back bad drafts and deduplicates confirmations",async()=>{
  const db=env.DB, task={title:"A",description:"",points:3,limitCount:1,categoryId:db.dump("task_categories").find((c:any)=>c.owner_id==="p").id,childIds:[db.dump("children")[0].id]};
  const batch=(points:number)=>post("/tasks/batch",{token:"b".repeat(32),items:[task,{...task,title:"B",points}]});
  expect((await batch(-1000))!.ok).toBe(false);
  expect(db.dump("tasks")).toHaveLength(2);
  expect((await batch(4))!.ok).toBe(true);
  expect((await batch(4))!.ok).toBe(true);
  expect((await batch(5))!.status).toBe(409);
  expect(db.dump("tasks")).toHaveLength(4);
});

import {deliveryRoute,deliverPending,duePush} from "../server/api/delivery.js";
import {handleChildRoutes} from "../server/api/routes/child.js";
it("merges ordinary items without delaying help",()=>{
 const state={},rows={tasks:["a"],help:["b"]},settings={modes:{tasks:"merge",help:"now"},from:"22:00",to:"07:00"};
 expect(duePush(state,rows,settings,0,480)).toEqual(["help"]);
 expect(duePush(state,rows,settings,300000,480)).toEqual(["tasks","help"]);
 expect(duePush(state,rows,settings,15*3600000,480)).toEqual([]);
});
it("restricts webhook and API to approved categories and revokes pending retries",async()=>{
 vi.stubEnv("WEBHOOK_ORIGINS","https://receiver.example");
 const fetcher=vi.fn(async()=>new Response(null,{status:503}));
 vi.stubGlobal("fetch",fetcher);
 try{
 const path="/parent/delivery",modes={tasks:"now",help:"off",sets:"off",rewards:"off",remedies:"off"};
 const manage=(method:string,data:any)=>deliveryRoute(path,method,new Request("https://test",{method,body:JSON.stringify(data)}),env,parent);
 const {data}=await (await manage("POST",{kind:"events",destination:"https://receiver.example/hook",modes})).json();
 const get=()=>deliveryRoute("/events","GET",new Request("https://test",{headers:{authorization:"Bearer "+data.token}}),env,null);
 expect((await (await get()).json()).data).toEqual({tasks:{pending:false,count:0}});
 await deliverPending(env);
 expect(fetcher).toHaveBeenCalledTimes(1);
 const grant=env.DB.dump("delivery_targets")[0].id;
 expect((await manage("PATCH",{id:grant,modes:{...modes,tasks:"off",help:"now"}})).ok).toBe(true);
 expect((await (await get()).json()).data).toEqual({help:{pending:false,count:0}});
 await manage("DELETE",{id:grant});
 expect((await get()).status).toBe(403);
 await deliverPending(env);
 expect(fetcher).toHaveBeenCalledTimes(1);
 }finally{vi.unstubAllEnvs()}
});

import {settleRequiredTaskPenalties} from "../server/api/utils.js";
import {nextPeriodReset} from "../src/lib/domain.js";
it.each(["daily","weekly","monthly"])("rotates %s duties, locks submissions and preserves ownership",async period=>{
 vi.useFakeTimers({toFake:["Date"]});
 const db=env.DB,taskId=db.dump("tasks")[0].id,first=db.dump("children")[0].id;
 const now=new Date("2027-01-04T03:00:00Z");
 vi.setSystemTime(now);
 db.exec("INSERT INTO children(id,parent_id,display_name,username,password_hash) VALUES('second','p','B','second','x')");
 await db.prepare("INSERT INTO task_assignees(task_id,child_id) VALUES(?,?)").bind(taskId,"second").run();
 await db.prepare("UPDATE tasks SET period=?,updated_at=?,is_required=1,required_count=1,required_penalty_points=3,required_remedy_enabled=1,required_remedy_points=2,required_remedy_deadline_hours=24 WHERE id=?").bind(period,now.toISOString(),taskId).run();
 db.exec("INSERT INTO point_ledger(id,child_id,parent_id,amount,source_type,source_id,period_key,note) VALUES('seed','second','p',10,'task','seed','once','seed')");
 const route=(action:string,props={})=>post("/tasks/rotation",{taskId,action,...props});
 const preview=async()=> (await (await route("preview"))!.json()).data;
 const {current}=await preview();
 expect((await route("start",{current,order:[first,"second"]}))!.ok).toBe(true);
 const [a,b,c]= (await preview()).slots;
 const change=async(action:string,key:string,extra={})=>route(action,{current,key,before:(await preview()).before,...extra});
 expect((await change("swap",a.key,{other:b.key}))!.ok).toBe(true);
 expect((await change("skip",c.key))!.ok).toBe(true);
 expect((await change("cover",b.key,{child:"second"}))!.ok).toBe(true);
 expect((await preview()).slots.slice(0,3).map((s:any)=>s.child)).toEqual(["second","second",null]);
 const submit=(child:string)=>handleChildRoutes("/task-submissions","POST",new Request("http://test",{method:"POST",body:JSON.stringify({taskId})}),env,{type:"child",role:"child",parent_id:"p",id:child,displayName:"C"});
 if(period==="daily"){
   const input={childId:"second",start:a.key,end:a.key};
   const path="/tasks/leave";
   const preview=(await (await post(path,input))!.json()).data;
   expect(preview.affected.some((row:any)=>row.id===taskId)).toBe(true);
   await post(path,{...input,preview});
   expect((await submit("second"))!.status).toBe(409);
   const revoke={...input,revoke:true};
   await post(path,{...revoke,preview:(await (await post(path,revoke))!.json()).data});
 }
 expect((await submit(first))!.ok).toBe(false);
 expect((await submit("second"))!.ok).toBe(true);
 expect((await change("skip",a.key))!.status).toBe(409);
 const end=nextPeriodReset(period as "daily",now,480)!;
 vi.setSystemTime(new Date(end));
 await settleRequiredTaskPenalties(env,end);
 await settleRequiredTaskPenalties(env,end);
 expect(db.dump("task_required_penalties").map((r:any)=>r.child_id)).toEqual(["second"]);
 expect(db.dump("point_ledger").some((r:any)=>r.frozen_amount===3)).toBe(true);
 const sub=db.dump("task_submissions")[0],path="/task-submissions/"+sub.id+"/review";
 expect((await handleParentRoutes(path,"PATCH",new Request("https://test",{method:"PATCH",body:JSON.stringify({approved:true})}),env,parent))!.ok).toBe(true);
 expect(db.dump("point_ledger").every((r:any)=>r.child_id==="second")).toBe(true);
 expect(db.dump("point_ledger").some((r:any)=>r.freeze_status==="frozen")).toBe(false);
});

it("allows only draft text from a model and respects hidden free text",async()=>{
 const path="/parent/ai-service";
 const configure=(hideFreeText:boolean)=>handleParentRoutes(path,"PATCH",new Request("https://test",{method:"PATCH",body:JSON.stringify({
   baseUrl:"https://ai.example.com",apiKey:"test",model:"text",prompt:"hello",hideFreeText
 })}),env,parent);
 const fetcher=vi.fn(async()=>Response.json({choices:[{message:{content:JSON.stringify([{title:"one",description:"step",points:50}])}}]}));
 vi.stubGlobal("fetch",fetcher);
 expect((await configure(true))!.ok).toBe(true);
 const generate=()=>post("/parent/task-drafts",{topic:"evening",multi:false});
 expect((await generate())!.ok).toBe(false);
 expect(fetcher).not.toHaveBeenCalled();
 await configure(false);
 expect((await (await generate())!.json()).data).toEqual([{title:"one",description:"step"}]);
 expect(env.DB.dump("tasks")).toHaveLength(2);
});
it("sends one push per pending batch and drops a logged out session",async()=>{
 env.APP_URL="https://test.example";
 env.DB.exec("INSERT INTO sessions(token,actor_type,actor_id,expires_at) VALUES('session1','user','p','2099-01-01')");
 const push=vi.fn(async()=>new Response(null,{status:201}));
 vi.stubGlobal("fetch",push);
 const modes={tasks:"now",help:"off",sets:"off",rewards:"off",remedies:"off"};
 const req=new Request("https://test",{method:"POST",headers:{Cookie:"session=session1"},body:JSON.stringify({
   kind:"push",destination:"https://fcm.googleapis.com/test",from:"00:00",to:"00:00",time:"19:00",modes
 })});
 expect((await deliveryRoute("/parent/delivery","POST",req,env,parent)).ok).toBe(true);
 const kid=env.DB.dump("children")[0],taskId=env.DB.dump("tasks")[0].id;
 await handleChildRoutes("/task-submissions","POST",new Request("http://test",{method:"POST",body:JSON.stringify({taskId})}),env,{...kid,role:"child",type:"child"});
 await deliverPending(env);
 await deliverPending(env);
 expect(env.DB.dump("task_submissions")).toHaveLength(1);
 expect(env.DB.dump("delivery_targets").map((r:any)=>[r.last_result,r.state])).toMatchObject([["201",expect.any(String)]]);
 expect(push).toHaveBeenCalledTimes(1);
 const unsubscribe=new Request("https://test",{method:"DELETE",headers:{Cookie:"session=session1"},body:"{}"});
 expect((await deliveryRoute("/parent/delivery","DELETE",unsubscribe,env,parent)).ok).toBe(true);
 expect(env.DB.dump("delivery_targets")).toHaveLength(0);
 const again=new Request("https://test",{method:"POST",headers:{Cookie:"session=session1"},body:JSON.stringify({
   kind:"push",destination:"https://fcm.googleapis.com/test",from:"00:00",to:"00:00",time:"19:00",modes
 })});
 expect((await deliveryRoute("/parent/delivery","POST",again,env,parent)).ok).toBe(true);
 env.DB.exec("DELETE FROM sessions");
 await deliverPending(env);
 expect(env.DB.dump("delivery_targets")).toHaveLength(0);
});

import {handleApiRequest} from "../server/api/router.mjs";
it("limits REST credentials to the issuing family and denies writes through the router",async()=>{
 const db=env.DB;
 db.exec("INSERT INTO users(id,username,password_hash,role,display_name) VALUES('other','other','x','parent','Other')");
 db.exec("INSERT INTO sessions(token,actor_type,actor_id,expires_at) VALUES('p1','user','p','2099-01-01'),('p2','user','other','2099-01-01')");
 const call=(path:string,headers:Record<string,string>,method="GET",data?:any)=>handleApiRequest(
    new Request("https://test/api"+path,{method,headers,body:data?JSON.stringify(data):undefined}),env,{});
 const grant={kind:"events",modes:{tasks:"now",help:"off",sets:"off",remedies:"off",rewards:"off"}};
 const {data}=await (await call("/parent/delivery",{cookie:"session=p1"},"POST",grant)).json();
 const auth={authorization:"Bearer "+data.token};
 const kid=db.dump("children")[0],taskId=db.dump("tasks")[0].id;
 await handleChildRoutes("/task-submissions","POST",new Request("http://test",{method:"POST",body:JSON.stringify({taskId})}),env,{...kid,role:"child",type:"child"});
 expect(await (await call("/events",auth)).json()).toEqual({data:{tasks:{pending:true,count:1}}});
 const other=await (await call("/parent/delivery",{cookie:"session=p2"},"POST",grant)).json();
 expect(await (await call("/events",{authorization:"Bearer "+other.data.token})).json()).toEqual({data:{tasks:{pending:false,count:0}}});
 expect((await call("/events",auth,"POST",grant)).status).toBe(403);
 expect((await call("/parent/delivery",auth)).status).toBe(401);
 expect((await call("/tasks/batch",auth,"POST",{})).status).toBe(401);
 expect((await call("/parent/delivery",{cookie:"session=p1"})).ok).toBe(true);
});
