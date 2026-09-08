import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { SqliteTestDb } from "./helpers/sqlite-test-db";
import { enqueueAiGenerationJob, processAiGenerationQueue } from "../server/api/ai/queue.js";
import { ensureAiScheduledRefreshRuns, runScheduledAiRefresh } from "../server/api/ai/scheduled.js";
import { enqueueCartoonReportJob, enqueuePrintChecklistImageJob, enqueueScheduleImageJob, processCartoonReportJobs, processPrintChecklistImageJobs, processScheduleImageJobs } from "../server/api/ai/cartoon-queue.js";

const mocks = vi.hoisted(() => ({ text:vi.fn(), cartoon:vi.fn(), checklist:vi.fn(), schedule:vi.fn() }));
vi.mock("../server/api/ai/orchestrator.js", async (original) => ({ ...await original<any>(), generateParentAiGreeting:mocks.text, generateCartoonReportImage:mocks.cartoon, generatePrintChecklistImage:mocks.checklist, generateScheduleImage:mocks.schedule }));
function barrier() {
  let ready!: () => void, release!: () => void;
  return { entered:new Promise<void>((r) => ready=r), gate:new Promise<void>((r) => release=r), ready:() => ready(), release:() => release() };
}
describe("AI crash recovery and lease ownership", () => {
  let db:any, env:any;
  beforeEach(() => {
    vi.resetAllMocks(); db=new SqliteTestDb();
    for (const name of readdirSync("migrations").filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync("migrations/"+name,"utf8"));
    db.exec("INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('p','p','x','parent','P'); INSERT INTO children (id,parent_id,username,password_hash,display_name,ai_enabled) VALUES ('c','p','c','x','C',1); CREATE TABLE test_cache (value TEXT)");
    env={ DB:db,ENVIRONMENT:"test",AI_QUEUE_MAX_JOBS:"0",AI_CARTOON_QUEUE_MAX_JOBS:"0",AI_PRINT_CHECKLIST_QUEUE_MAX_JOBS:"0",AI_SCHEDULE_QUEUE_MAX_JOBS:"0" };
  });
  afterEach(() => db.close());
  it("rolls back reservation and all enqueue writes together after an injected failure", async () => {
    db.exec("INSERT INTO children (id,parent_id,username,password_hash,display_name,ai_enabled) VALUES ('c2','p','c2','x','C2',1); CREATE TRIGGER fail_enqueue BEFORE INSERT ON ai_generation_queue WHEN NEW.child_id='c2' BEGIN SELECT RAISE(ABORT,'injected reservation crash'); END");
    await expect(runScheduledAiRefresh(env,new Date("2026-09-08T04:00:00Z"))).rejects.toThrow("injected");
    expect(db.dump("ai_generation_queue")).toHaveLength(0);
    expect(db.dump("ai_scheduled_refresh_runs")).toHaveLength(0);
    db.exec("DROP TRIGGER fail_enqueue");
    await runScheduledAiRefresh(env,new Date("2026-09-08T04:00:00Z"));
    expect(db.dump("ai_generation_queue")).toHaveLength(6);
    await runScheduledAiRefresh(env,new Date("2026-09-08T05:00:00Z"));
    expect(db.dump("ai_generation_queue")).toHaveLength(6);
  });
  it("recovers old incomplete reports without generating obsolete greetings", async () => {
    await ensureAiScheduledRefreshRuns(env);
    db.exec("INSERT INTO ai_scheduled_refresh_runs (job_type,period_key,triggered_at) VALUES ('report_monthly','2026-06','2026-07-01T00:00:00Z'),('greeting_daily','2026-07-01','2026-07-01T00:00:00Z')");
    await runScheduledAiRefresh(env,new Date("2026-09-08T04:00:00Z"));
    expect(db.dump("ai_generation_queue").map((r:any) => r.period_key)).toContain("2026-06");
    expect(db.dump("ai_generation_queue").map((r:any) => r.period_key)).not.toContain("2026-07-01");
    expect(db.dump("ai_scheduled_refresh_runs").every((r:any) => r.status==='completed')).toBe(true);
  });
  it.each([false,true])("rejects stale text cache and %s failure writes after another lease completes", async (fail) => {
    const hold=barrier();
    mocks.text.mockImplementationOnce(async (_e:any,_c:any,_o:any,_f:any,options:any) => { hold.ready(); await hold.gate; if(fail) throw new Error("old failure"); await options.commitCache(() => db.prepare("INSERT INTO test_cache VALUES ('old')").run()); });
    mocks.text.mockImplementationOnce(async (_e:any,_c:any,_o:any,_f:any,options:any) => { await options.commitCache(() => db.prepare("INSERT INTO test_cache VALUES ('new')").run()); });
    await enqueueAiGenerationJob(env,{parentId:"p",childId:"c",type:"greeting",periodKey:"2026-09-08"});
    const first=processAiGenerationQueue(env,{maxJobs:1} as any); await hold.entered;
    db.exec("UPDATE ai_generation_queue SET locked_until='2000-01-01T00:00:00Z'");
    expect((await processAiGenerationQueue(env,{maxJobs:1} as any)).completed).toBe(1);
    hold.release(); expect((await first).superseded).toBe(1);
    expect(db.dump("test_cache")).toEqual([{value:"new"}]);
    expect(db.dump("ai_generation_queue")[0]).toMatchObject({status:"completed",retry_count:0,last_error:null});
  });
  it("checks family status before enqueue, execution, and cache commit", async () => {
    db.exec("UPDATE users SET status='disabled' WHERE id='p'");
    expect(await enqueueAiGenerationJob(env,{parentId:"p",childId:"c",type:"greeting",periodKey:"2026-09-08"})).toBe(false);
    db.exec("UPDATE users SET status='active' WHERE id='p'");
    await enqueueAiGenerationJob(env,{parentId:"p",childId:"c",type:"greeting",periodKey:"2026-09-08"});
    const hold=barrier();
    mocks.text.mockImplementationOnce(async (_e:any,_c:any,_o:any,_f:any,options:any) => { hold.ready(); await hold.gate; await options.commitCache(() => db.prepare("INSERT INTO test_cache VALUES ('disabled')").run()); });
    const pending=processAiGenerationQueue(env,{maxJobs:1} as any); await hold.entered;
    db.exec("UPDATE users SET status='disabled' WHERE id='p'"); hold.release();
    expect((await pending).failed).toBe(1); expect(db.dump("test_cache")).toHaveLength(0);
  });
  it.each([
    ["ai_cartoon_report_jobs",enqueueCartoonReportJob,processCartoonReportJobs,"cartoon"],
    ["ai_print_checklist_image_jobs",enqueuePrintChecklistImageJob,processPrintChecklistImageJobs,"checklist"],
    ["ai_schedule_image_jobs",enqueueScheduleImageJob,processScheduleImageJobs,"schedule"]
  ] as const)("protects results and retries for %s", async (table,enqueue,process,mock) => {
    const hold=barrier();
    mocks[mock].mockImplementationOnce(async () => { hold.ready(); await hold.gate; return {imageUrl:"old"}; }).mockResolvedValueOnce({imageUrl:"new"});
    await enqueue(env,{parentId:"p",childId:"c",periodType:"weekly",periodKey:"2026-W36"});
    const first=process(env,{maxJobs:1} as any); await hold.entered;
    db.exec("UPDATE "+table+" SET locked_until='2000-01-01T00:00:00Z'");
    expect((await process(env,{maxJobs:1} as any)).completed).toBe(1);
    hold.release(); expect((await first).superseded).toBe(1);
    expect(db.dump(table)[0]).toMatchObject({status:"completed",image_url:"new",retry_count:0,last_error:null});
  });
});
