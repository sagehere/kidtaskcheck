import * as process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fork, execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "node:os";
import { join, resolve } from "path";
import { SqliteDatabase } from "../server/sqlite-db.mjs";
import { archiveOldActivity, balance, completedTaskCount, historicalActivityIncomplete, importConfig, normalizeTaskConfig, oncePerDb, recalcAchievements, settleRequiredTaskPenalties, applyConfigGroupSnapshot, captureConfigGroupSnapshot } from "../server/api/utils.js";
import { handleParentRoutes } from "../server/api/routes/parent.js";
import { handleSharedRoutes } from "../server/api/routes/shared.js";

describe("audit accounting and failure boundaries", () => {
  let directory: string, path: string, db: any, env: any;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "kidtask-audit-"));
    path = join(directory, "test.sqlite");
    db = new SqliteDatabase(path);
    for (const file of readdirSync(resolve("migrations")).filter((name) => name.endsWith(".sql")).sort()) db.exec(readFileSync(join("migrations", file), "utf8"));
    env = { DB: db, ENVIRONMENT: "test" };
    db.exec("INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('p','p','unused','parent','P'); INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('c','p','c','unused','C'); INSERT INTO task_categories (id,owner_id,name) VALUES ('cat','p','Cat'); INSERT INTO tasks (id,parent_id,category_id,title,period,points,limit_count,point_type) VALUES ('t','p','cat','Task','daily',5,1,'earn'); INSERT INTO task_assignees VALUES ('t','c'); INSERT INTO rewards (id,parent_id,title,cost_points,stock,limit_period,limit_count) VALUES ('r','p','Reward',7,1,'none',NULL); INSERT INTO reward_assignees VALUES ('r','c'); INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id) VALUES ('seed','c','p',10,'manual','seed')");
  });
  afterEach(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });

  async function race(commands: object[]) {
    const workers = commands.map(() => fork(resolve("tests/helpers/concurrent-request.mjs"), [path], { execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] }));
    try {
      await Promise.all(workers.map((worker) => new Promise<void>((accept, reject) => { worker.once("message", () => accept()); worker.once("error", reject); worker.once("exit", (code: number) => { if (code) reject(new Error("worker exited " + code)); }); })));
      const outputs = workers.map((worker) => new Promise<any>((accept, reject) => { worker.once("message", accept); worker.once("error", reject); }));
      workers.forEach((worker, index) => worker.send(commands[index]));
      const results = await Promise.all(outputs);
      expect(results.filter((result) => result.error)).toEqual([]);
      return results;
    } finally {
      await Promise.all(workers.map((worker) => new Promise<void>((accept) => { if (worker.exitCode !== null) accept(); else worker.once("exit", () => accept()); })));
    }
  }
  const call = (handler: Function, url: string, input: object = {}) => handler(url, "PATCH", new Request("http://localhost/api" + url, { method:"PATCH",body:JSON.stringify(input) }),env,{ id:"p",role:"parent",type:"user" });
  it("does not infer absence achievements from incomplete historical archives", async () => {
    db.exec("INSERT INTO activity_archives (id,parent_id,child_id,month_key,net_points,tasks_approved,rewards_requested) VALUES ('old','p','c','2025-01',12,3,1); INSERT INTO achievements (id,parent_id,title,metric,rule_type,threshold,window_type) VALUES ('absence','p','No criticism','total_earned','no_criticism_window',1,'all_time')");
    await recalcAchievements(env,"p","c","2025-02-15T00:00:00Z");
    expect(db.prepare("SELECT COUNT(*) n FROM child_achievements").first().n).toBe(0);
    db.exec("UPDATE achievements SET window_type='custom',window_start='2025-02-01',window_end='2025-02-28' WHERE id='absence'");
    await recalcAchievements(env,"p","c","2025-02-15T00:00:00Z");
    expect(db.prepare("SELECT COUNT(*) n FROM child_achievements").first().n).toBe(1);
    db.exec("UPDATE achievements SET window_type='all_time' WHERE id='absence'");
    await recalcAchievements(env,"p","c","2025-02-15T00:00:00Z");
    expect(db.prepare("SELECT COUNT(*) n FROM child_achievements").first().n).toBe(1);
  });
  it("isolates unrelated writes from a rolled-back asynchronous transaction", async () => {
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((r) => entered=r), gate = new Promise<void>((r) => release=r);
    const failed = db.transaction(async () => { db.prepare("UPDATE tasks SET title='uncommitted' WHERE id='t'").run(); entered(); await gate; throw new Error("abort"); });
    const observedFailure = expect(failed).rejects.toThrow("abort");
    await ready;
    const independent = db.prepare("UPDATE rewards SET title='independent' WHERE id='r'").run();
    release(); await observedFailure; await independent;
    expect(db.prepare("SELECT title FROM tasks WHERE id='t'").first().title).toBe("Task");
    expect(db.prepare("SELECT title FROM rewards WHERE id='r'").first().title).toBe("independent");
  });
  it("invalidates schema ensure caching after rollback", async () => {
    const ensure = () => oncePerDb(env,"rollback-test",() => db.exec("CREATE TABLE IF NOT EXISTS rollback_test (id TEXT)"));
    await expect(db.transaction(async () => { await ensure(); throw new Error("abort"); })).rejects.toThrow();
    await ensure();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='rollback_test'").first()).not.toBeNull();
  });
  it("limits simultaneous submissions across two processes", async () => {
    const results = await race([{ path:"/task-submissions",input:{taskId:"t"} },{ path:"/task-submissions",input:{taskId:"t"} }]);
    expect(results.map((r) => r.status).sort()).toEqual([200,409]);
    expect(db.prepare("SELECT COUNT(*) n FROM task_submissions").first().n).toBe(1);
  });
  it("prevents global stock overselling across two children and processes", async () => {
    db.exec("INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('c2','p','c2','unused','C2'); INSERT INTO reward_assignees VALUES ('r','c2'); INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id) VALUES ('seed2','c2','p',10,'manual','seed2')");
    const results = await race([{path:"/reward-redemptions",input:{rewardId:"r"}},{path:"/reward-redemptions",childId:"c2",input:{rewardId:"r"}}]);
    expect(results.map((r) => r.status).sort()).toEqual([200,409]);
    expect(db.prepare("SELECT COUNT(*) n FROM reward_redemptions").first().n).toBe(1);
  });
  it("prevents overspending even with unlimited stock", async () => {
    db.exec("UPDATE rewards SET stock=NULL");
    const results = await race([{path:"/reward-redemptions",input:{rewardId:"r"}},{path:"/reward-redemptions",input:{rewardId:"r"}}]);
    expect(results.filter((r) => r.status===200)).toHaveLength(1);
    expect(await balance(env,"c")).toBe(3);
  });
  it("commits only one approval and one corresponding notification", async () => {
    db.exec("INSERT INTO task_submissions (id,task_id,child_id,parent_id,period_key,submitted_at,status) VALUES ('s','t','c','p','2026-09-01','2026-09-01T00:00:00Z','pending')");
    const results = await race([{path:"/task-submissions/s/review",role:"parent",input:{approved:true}},{path:"/task-submissions/s/review",role:"parent",input:{approved:true}}]);
    expect(results.filter((r) => r.status===200)).toHaveLength(1);
    expect(await balance(env,"c")).toBe(15);
    expect(db.prepare("SELECT COUNT(*) n FROM notifications WHERE event_type='task_approved'").first().n).toBe(1);
  });
  it("serializes competing redemption and cancellation", async () => {
    db.exec("INSERT INTO reward_redemptions (id,reward_id,child_id,parent_id,period_key,requested_at,status,charged_points) VALUES ('rr','r','c','p','none','2026-09-01T00:00:00Z','pending',7); INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id) VALUES ('debit','c','p',-7,'reward','rr')");
    const results = await race([{path:"/reward-redemptions/rr/redeem",role:"parent"},{path:"/reward-redemptions/rr/cancel",role:"parent"}]);
    expect(results.filter((r) => r.status===200)).toHaveLength(1);
    const status=db.prepare("SELECT status FROM reward_redemptions WHERE id='rr'").first().status;
    expect(await balance(env,"c")).toBe(status==='redeemed' ? 3 : 10);
  });
  it("rolls back an entire import after an unresolved cross-database prerequisite", async () => {
    await expect(importConfig(env,"p",{categories:[{name:"New"}],rewards:[{title:"Broken",cost_points:2,prerequisites:[{task_id:"t"}]}]})).rejects.toBeInstanceOf(Response);
    expect(db.prepare("SELECT id FROM rewards WHERE title='Broken'").first()).toBeNull();
    expect(db.prepare("SELECT id FROM task_categories WHERE name='New'").first()).toBeNull();
  });
  it("rejects impossible counts consistently before import writes", async () => {
    expect(() => normalizeTaskConfig({title:"Bad",isRequired:true,limitCount:1,requiredCount:2})).toThrow();
    await expect(importConfig(env,"p",{tasks:[{title:"Bad",is_required:1,limit_count:1,required_count:2}]})).rejects.toBeInstanceOf(Response);
    expect(db.prepare("SELECT COUNT(*) n FROM tasks").first().n).toBe(1);
  });
  it("round-trips grading, activity, deadlines, assignments and references into a different family", async () => {
    const input={version:5,categories:[{name:"Roundtrip"}],tasks:[
      {ref:"daily",title:"Same title",category_name:"Roundtrip",period:"daily",points:5,limit_count:2,is_required:1,required_count:2,required_penalty_points:4,required_remedy_enabled:1,required_remedy_condition:"Repair",required_remedy_points:2,required_remedy_deadline_hours:48,grading_mode:"completion",completion_standards_json:JSON.stringify([{label:"Done",points:5},{label:"Partial",points:0}]),submission_deadline_json:JSON.stringify({time:"21:30"}),enabled_weekdays:[1,2,3],is_active:1,assignee_names:["C","C"]},
      {ref:"weekly",title:"Same title",category_name:"Roundtrip",period:"weekly",points:9,limit_count:1,is_active:0,assignee_names:["C"]}
    ], taskSets:[{title:"Recurring",settlementMode:"window",windowType:"weekly",windowWeekdays:[1,2,3],is_active:1,members:[{task_ref:"daily"},{task_ref:"weekly"}]}],
    achievements:[{title:"Target",rule_type:"specific_task_completed",threshold:2,target_task_ref:"weekly",is_active:0}],
    rewards:[{title:"Portable",cost_points:7,stock:3,limit_period:"weekly",limit_count:2,is_active:0,assignee_names:["C"],redeem_weekdays:[6],required_achievement_title:"Target",prerequisites:[{task_ref:"daily",required_count:2}]}],
    feedbackTemplates:[{title:"Praise",kind:"praise",points:2,is_active:0},{title:"Repair",kind:"criticism",points:3,is_active:1,is_remediable:1,remedy_condition:"Try again",remedy_points:2,remedy_deadline_hours:48}]};
    await importConfig(env,"p",input);
    const exportFor=async (parent:string) => (await (await handleSharedRoutes('/config/export','GET',new Request('http://localhost/api/config/export'),env,{id:parent,role:'parent',type:'user'},new URL('http://localhost/api/config/export'))).json()).data;
    const exported=await exportFor('p');
    db.exec("INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('p2','p2','unused','parent','P2'); INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('c2','p2','c2','unused','C')");
    await importConfig(env,'p2',exported);
    const copied=await exportFor('p2');
    const daily=copied.tasks.find((t:any)=>t.title==='Same title'&&t.period==='daily');
    expect(daily).toMatchObject({grading_mode:'completion',is_active:1,required_count:2,required_remedy_points:2,required_remedy_deadline_hours:48,assignee_names:['C']});
    expect(JSON.parse(daily.completion_standards_json)).toEqual([{label:'Done',points:5},{label:'Partial',points:0}]);
    expect(daily.submission_deadline).toEqual({time:'21:30'});
    const weekly=copied.tasks.find((t:any)=>t.title==='Same title'&&t.period==='weekly');
    expect(weekly.is_active).toBe(0);
    expect(copied.taskSets[0]).toMatchObject({is_active:0,window_type:'weekly'});
    const reward=copied.rewards.find((r:any)=>r.title==='Portable');
    expect(reward).toMatchObject({is_active:0,cost_points:7,stock:3,required_achievement_title:'Target'});
    expect(reward.prerequisites[0]).toMatchObject({task_ref:daily.ref,required_count:2});
    expect(copied.achievements[0]).toMatchObject({is_active:0,target_task_ref:weekly.ref});
    expect(copied.feedbackTemplates.find((f:any)=>f.title==='Repair')).toMatchObject({is_remediable:1,remedy_points:2,remedy_deadline_hours:48});
    const repeated=await importConfig(env,'p2',exported);
    expect(repeated.tasks.created).toBe(0);
    const snapshot=await captureConfigGroupSnapshot(env,'p2');
    snapshot.rewards[0].prerequisites=[{task_id:'foreign',required_count:1}];
    await expect(applyConfigGroupSnapshot(env,'p2',snapshot)).rejects.toBeInstanceOf(Response);
    expect(db.prepare("SELECT COUNT(*) n FROM tasks WHERE parent_id='p2' AND deleted_at IS NULL").first().n).toBe(copied.tasks.length);
  });
  it("refunds zero-priced rewards but refuses an unverifiable historical debit", async () => {
    db.exec("INSERT INTO reward_redemptions (id,reward_id,child_id,parent_id,period_key,requested_at,status,charged_points) VALUES ('zero','r','c','p','none','2026-09-01T00:00:00Z','redeemed',0),('unknown','r','c','p','none','2026-09-01T00:00:00Z','redeemed',NULL)");
    expect((await call(handleSharedRoutes,"/reward-redemptions/zero/refund")).status).toBe(200);
    const rejected=await call(handleSharedRoutes,"/reward-redemptions/unknown/refund");
    expect(rejected.status).toBe(409);
    expect(await balance(env,"c")).toBe(10);
    expect(db.prepare("SELECT status FROM reward_redemptions WHERE id='unknown'").first().status).toBe("redeemed");
  });
  it.each([{state:"frozen",amount:0,frozen:7,refund:0},{state:"remedied",amount:-3,frozen:0,refund:3},{state:"settled",amount:-7,frozen:0,refund:7}])("reverses only the outstanding $state punishment", async ({state,amount,frozen,refund}) => {
    db.exec("INSERT INTO task_submissions (id,task_id,child_id,parent_id,period_key,submitted_at,status) VALUES ('s','t','c','p','2026-09-01','2026-09-01T00:00:00Z','pending'); INSERT INTO task_required_penalties (id,task_id,child_id,parent_id,period_key,required_count,actual_count,penalty_points) VALUES ('pen','t','c','p','2026-09-01',1,0,7)");
    db.prepare("INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id,period_key,freeze_status,frozen_amount) VALUES ('penalty','c','p',?,'task_required_penalty','t','2026-09-01',?,?)").bind(amount,state,frozen).run();
    expect((await call(handleParentRoutes,"/task-submissions/s/review",{approved:true})).status).toBe(200);
    expect(await balance(env,"c")).toBe(15);
    expect(db.prepare("SELECT COALESCE(SUM(amount),0) n FROM point_ledger WHERE source_type='task_required_penalty' AND amount>0").first().n).toBe(refund);
    expect((await call(handleParentRoutes,"/task-submissions/s/review",{approved:true})).status).toBe(404);
  });
  it("rolls back interrupted archival and preserves precise earned/task facts across the business month boundary", async () => {
    db.exec("INSERT INTO task_submissions (id,task_id,child_id,parent_id,period_key,submitted_at,status) VALUES ('old','t','c','p','2025-03-01','2025-02-28 18:00:00','approved'); INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id,created_at) VALUES ('earned','c','p',5,'task','old','2025-02-28 18:00:00'),('refund','c','p',7,'reward_cancel','old-r','2025-02-28 18:00:00'); CREATE TRIGGER interrupt_archive BEFORE DELETE ON point_ledger BEGIN SELECT RAISE(ABORT,'injected interruption'); END");
    await expect(archiveOldActivity(env,"2026-01-01T00:00:00Z",480)).rejects.toThrow("injected interruption");
    expect(db.prepare("SELECT COUNT(*) n FROM activity_archives").first().n).toBe(0);
    expect(await balance(env,"c")).toBe(22);
    db.exec("DROP TRIGGER interrupt_archive");
    await archiveOldActivity(env,"2026-01-01T00:00:00Z",480);
    await archiveOldActivity(env,"2026-01-01T00:00:00Z",480);
    expect(await balance(env,"c")).toBe(22);
    expect(db.prepare("SELECT month_key,earned_points,tasks_approved FROM activity_archives").first()).toMatchObject({month_key:"2025-03",earned_points:5,tasks_approved:1});
    expect(await completedTaskCount(env,"c","t")).toBe(1);
    db.exec("INSERT INTO achievements (id,parent_id,title,metric,rule_type,threshold) VALUES ('a','p','Earned','total_earned','total_earned',6)");
    await recalcAchievements(env,"p","c");
    expect(db.prepare("SELECT * FROM child_achievements WHERE achievement_id='a'").first()).toBeNull();
    db.exec("UPDATE achievements SET threshold=5 WHERE id='a'"); await recalcAchievements(env,"p","c");
    expect(db.prepare("SELECT * FROM child_achievements WHERE achievement_id='a'").first()).not.toBeNull();
    expect(await historicalActivityIncomplete(env,"p","c")).toBe(false);
  });
  it("keeps frozen and still-reviewable history during archival", async () => {
    db.exec("INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id,created_at,freeze_status,frozen_amount) VALUES ('frozen','c','p',0,'criticism','x','2020-01-01T00:00:00Z','frozen',4); INSERT INTO task_submissions (id,task_id,child_id,parent_id,period_key,submitted_at,status) VALUES ('pending','t','c','p','2020-01-01','2020-01-01T00:00:00Z','pending')");
    await archiveOldActivity(env,"2026-01-01T00:00:00Z",480);
    expect(db.prepare("SELECT id FROM point_ledger WHERE id='frozen'").first()).not.toBeNull();
    expect(db.prepare("SELECT id FROM task_submissions WHERE id='pending'").first()).not.toBeNull();
    expect(await balance(env,"c")).toBe(6);
  });
  it("uses identical business dates in different process timezones", () => {
    const script = "import {periodKey,submissionDeadlineText} from './src/lib/domain.js'; console.log(JSON.stringify([periodKey('daily','2026-09-06 18:00:00',480),periodKey('monthly','2026-08-31T23:00:00Z',480),submissionDeadlineText('monthly',{day:31,time:'18:00'})]));";
    const outputs=["UTC","Asia/Shanghai"].map((TZ) => execFileSync(process.execPath,["--input-type=module","-e",script],{env:{...process.env,TZ},encoding:"utf8"}).trim());
    expect(outputs[0]).toBe(outputs[1]);
    expect(JSON.parse(outputs[0])[0]).toBe("2026-09-07");
  });
  it("catches up bounded batches without skipping or duplicating periods", async () => {
    db.exec("UPDATE tasks SET is_required=1,required_count=1,required_penalty_points=1,created_at='2025-01-01T00:00:00Z',updated_at='2025-01-01T00:00:00Z' WHERE id='t'");
    const first=await settleRequiredTaskPenalties(env,"2026-01-01T00:00:00.000Z");
    expect(first.processed).toBe(200);
    await settleRequiredTaskPenalties(env,"2026-01-01T00:00:00.000Z");
    expect((await settleRequiredTaskPenalties(env,"2026-01-01T00:00:00.000Z")).processed).toBe(0);
    expect(db.prepare("SELECT COUNT(*) n FROM task_required_penalties").first().n).toBe(365);
    expect(await balance(env,"c")).toBe(0);
  });
});
