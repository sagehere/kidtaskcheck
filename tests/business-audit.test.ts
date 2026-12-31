import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestEnvWithMigrations } from "./helpers/setup";
import { handleParentRoutes } from "../server/api/routes/parent.js";
import { handleSharedRoutes } from "../server/api/routes/shared.js";
import { actorFromRequest, balance, importConfig, settleRequiredTaskPenalties } from "../server/api/utils.js";

// Regression coverage for docs/ai/BUSINESS_AUDIT.md.
describe("business audit reproductions", () => {
  let env: any;
  const actor = { id: "p", role: "parent", type: "user" };
  beforeEach(() => {
    env = createTestEnvWithMigrations();
    env.DB.prepare("INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('p','p','unused','parent','P')").run();
    env.DB.prepare("INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('c','p','c','unused','C')").run();
    env.DB.prepare("INSERT INTO task_categories (id,owner_id,name) VALUES ('cat','p','Cat')").run();
    env.DB.prepare("INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id) VALUES ('seed','c','p',100,'manual','seed')").run();
  });
  afterEach(() => env._db.close());
  async function call(handler: Function, path: string, input: object) {
    try { return await handler(path, "PATCH", new Request(`http://localhost/api${path}`, {method:"PATCH",body:JSON.stringify(input)}), env, actor); }
    catch (e) { if (e instanceof Response) return e; throw e; }
  }
  for (const action of ["cancel", "refund"]) {
    it(`${action} returns original debit after reward price changes (A01)`, async () => {
      env.DB.prepare("INSERT INTO rewards (id,parent_id,title,cost_points) VALUES ('r','p','R',30)").run();
      env.DB.prepare("INSERT INTO reward_redemptions (id,reward_id,child_id,parent_id,period_key,requested_at,status) VALUES ('rr','r','c','p','once','2026-09-01T00:00:00.000Z',?)").bind(action === "cancel" ? "pending" : "redeemed").run();
      env.DB.prepare("INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id) VALUES ('debit','c','p',-10,'reward','rr')").run();
      const response = await call(action === "cancel" ? handleParentRoutes : handleSharedRoutes, `/reward-redemptions/rr/${action}`, {});
      expect(response.status).toBe(200);
      expect(await balance(env, "c")).toBe(100);
    });
  }
  it("disabled parent invalidates child sessions (A02)", async () => {
    env.DB.prepare("INSERT INTO sessions (token,actor_type,actor_id,expires_at) VALUES ('audit','child','c','2099-01-01T00:00:00.000Z')").run();
    env.DB.prepare("UPDATE users SET status='disabled' WHERE id='p'").run();
    const childActor = await actorFromRequest(new Request("http://localhost/api/auth/me", {headers:{cookie:"session=audit"}}), env);
    expect(childActor).toBeNull();
  });
  it("invalid assignment does not partially update task (A03)", async () => {
    env.DB.prepare("INSERT INTO tasks (id,parent_id,category_id,title,period,point_type,points) VALUES ('t','p','cat','Before','daily','earn',5)").run();
    const response = await call(handleParentRoutes, "/tasks/t", {title:"After",categoryId:"cat",points:9,limitCount:1,period:"daily",childIds:["not-my-child"]});
    expect(response.status).toBe(403);
    expect(env.DB.prepare("SELECT title FROM tasks WHERE id='t'").first().title).toBe("Before");
  });
  it("late approval after full remedy does not refund twice (A04)", async () => {
    env.DB.prepare("INSERT INTO tasks (id,parent_id,category_id,title,period,point_type,points) VALUES ('t','p','cat','T','daily','earn',5)").run();
    env.DB.prepare("INSERT INTO task_required_penalties (id,task_id,child_id,parent_id,period_key,required_count,actual_count,penalty_points) VALUES ('pen','t','c','p','2026-09-01',1,0,10)").run();
    env.DB.prepare("INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id,period_key,freeze_status,frozen_amount,remedied_at) VALUES ('freeze','c','p',0,'task_required_penalty','t','2026-09-01','remedied',0,'2026-09-02T00:00:00.000Z')").run();
    env.DB.prepare("INSERT INTO task_submissions (id,task_id,child_id,parent_id,period_key,submitted_at,status) VALUES ('s','t','c','p','2026-09-01','2026-09-01T00:00:00.000Z','pending')").run();
    expect((await call(handleParentRoutes, "/task-submissions/s/review", {approved:true})).status).toBe(200);
    expect(await balance(env, "c")).toBe(105);
  });
  it("task set import distinguishes same title by period (A05)", async () => {
    const result = await importConfig(env, "p", {
      categories: [{ name: "Cat" }],
      tasks: [
        { title: "Same", category_name: "Cat", period: "daily", points: 5, limit_count: 1 },
        { title: "Same", category_name: "Cat", period: "weekly", points: 5, limit_count: 1 }
      ],
      taskSets: [{ title: "Set", windowType: "weekly", bonusPoints: 3, members: [{ title: "Same", period: "daily" }, { title: "Same", period: "weekly" }] }]
    });
    expect(result.taskSets.created).toBe(1);
    expect(env.DB.prepare("SELECT COUNT(*) n FROM task_set_members").first().n).toBe(2);
  });
  it("weekly penalty catches up when Monday was missed (A06)", async () => {
    env.DB.prepare("INSERT INTO tasks (id,parent_id,category_id,title,point_type,points,period,is_required,required_count,required_penalty_points,created_at,updated_at) VALUES ('t','p','cat','T','earn',5,'weekly',1,1,5,'2026-08-01T00:00:00.000Z','2026-08-01T00:00:00.000Z')").run();
    env.DB.prepare("INSERT INTO task_assignees (task_id,child_id) VALUES ('t','c')").run();
    const result = await settleRequiredTaskPenalties(env,"2026-09-08T01:00:00.000Z");
    expect(result.settled).toBeGreaterThan(0);
    expect(env.DB.prepare("SELECT 1 FROM task_required_penalties WHERE period_key='2026-W36'").first()).not.toBeNull();
    expect((await settleRequiredTaskPenalties(env,"2026-09-08T01:00:00.000Z")).settled).toBe(0);
  });
  it("export preserves completion grading (A07)", async () => {
    env.DB.prepare("INSERT INTO tasks (id,parent_id,category_id,title,period,point_type,points,grading_mode,completion_standards_json) VALUES ('t','p','cat','T','daily','earn',5,'completion',?)").bind(JSON.stringify([{label:"Good",points:9}])).run();
    const url = new URL("http://localhost/api/config/export");
    const response = await handleSharedRoutes("/config/export","GET",new Request(url),env,actor,url);
    const exported = (await response!.json()).data.tasks[0];
    expect(exported.grading_mode).toBe("completion");
  });
  it("does not penalize a daily task on disabled weekdays (A10)", async () => {
    env.DB.prepare("INSERT INTO tasks (id,parent_id,category_id,title,point_type,points,period,enabled_weekdays,is_required,required_count,required_penalty_points,created_at,updated_at) VALUES ('t','p','cat','Weekdays','earn',5,'daily','[1,2,3,4,5]',1,1,5,'2026-08-01T00:00:00.000Z','2026-08-01T00:00:00.000Z')").run();
    env.DB.prepare("INSERT INTO task_assignees (task_id,child_id) VALUES ('t','c')").run();
    const result = await settleRequiredTaskPenalties(env,"2026-09-07T01:00:00.000Z");
    expect(env.DB.prepare("SELECT 1 FROM task_required_penalties WHERE period_key='2026-09-06'").first()).toBeNull();
    expect(result.processed).toBeGreaterThan(0);
  });
});
