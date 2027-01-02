import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { SqliteTestDb } from "./helpers/sqlite-test-db";
import { repairSqlite0002 } from "../scripts/sqlite-repair-0002.mjs";
import { ensureRedemptionAmountSchema, historicalActivityIncomplete, ensureRequiredSettlementProgress } from "../server/api/utils.js";
import { ensureAiGenerationQueue } from "../server/api/ai/queue.js";

const MIGRATIONS_DIR = join(__dirname, "../migrations");

describe("Task 35: Migration Smoke Test", () => {
  it.each(["migrations", "runtime"])("upgrades old accounting and AI schemas through %s without guessing missing history", async (mode) => {
    const db = new SqliteTestDb();
    try {
      const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
      for (const file of files.filter((f) => f < "0039")) db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
      db.exec("INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('p','p','x','parent','P'); INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('c','p','c','x','C'); INSERT INTO rewards (id,parent_id,title,cost_points,limit_period) VALUES ('r','p','Changed price',99,'none'); INSERT INTO reward_redemptions (id,reward_id,child_id,parent_id,period_key,status,requested_at) VALUES ('known','r','c','p','none','redeemed','2025-01-01T00:00:00Z'),('unknown','r','c','p','none','redeemed','2025-01-01T00:00:00Z'); INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id) VALUES ('debit','c','p',-7,'reward','known'); INSERT INTO activity_archives (id,parent_id,child_id,month_key,net_points,tasks_approved,rewards_requested) VALUES ('old','p','c','2025-01',12,3,1)");
      const env = { DB: db, ENVIRONMENT: "test" };
      if (mode === "migrations") for (const file of files.filter((f) => f >= "0039")) db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
      else {
        await ensureRedemptionAmountSchema(env);
        await ensureRequiredSettlementProgress(env);
        await ensureAiGenerationQueue(env);
      }
      expect(await historicalActivityIncomplete(env, "p", "c")).toBe(true);
      expect(db.prepare("SELECT charged_points FROM reward_redemptions WHERE id='known'").first().charged_points).toBe(7);
      expect(db.prepare("SELECT charged_points FROM reward_redemptions WHERE id='unknown'").first().charged_points).toBeNull();
      expect(db.prepare("SELECT SUM(amount) n FROM point_ledger").first().n).toBe(-7);
      expect(db.prepare("PRAGMA table_info(ai_generation_queue)").all().results.map((r: any) => r.name)).toContain("lease_token");
    } finally {
      db.close();
    }
  });

  it("all migration files apply sequentially on empty DB without errors", () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    expect(files.length).toBe(52);
    expect(files).toEqual(expect.arrayContaining([
      "0045_task_batches.sql",
      "0046_delivery.sql",
      "0047_rotations.sql",
      "0048_child_leave.sql",
      "0049_business_simplification.sql","0050_growth.sql","0051_retire_schedule.sql"
    ]));
    const db = new SqliteTestDb();
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      expect(() => db.exec(sql)).not.toThrow();
    }
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().results as any[];
    const tableNames = tables.map((t: any) => t.name).sort();
    expect(tableNames).toEqual(expect.arrayContaining([
      "growth_queries","growth_profiles","growth_events","growth_submissions","users", "children", "tasks", "rewards", "parent_report_settings",
      "task_submissions", "task_sets", "reward_redemptions", "point_ledger",
      "notifications", "sessions", "feedback_templates", "parent_delegates",
      "ai_cartoon_report_jobs", "task_categories", "achievements", "child_achievements",
      "task_assignees", "child_task_wall_orders", "reward_assignees", "child_pins",
      "reward_prerequisites", "system_settings", "activity_archives",
      "ai_child_greetings", "ai_report_commentaries", "parent_ai_service_settings",
      "ai_scheduled_refresh_runs", "ai_generation_queue", "system_error_logs",
      "task_required_penalties", "task_submission_deadline_exemptions", "child_leave", "login_attempts"
    ]));
    const taskSetCols = db.prepare("PRAGMA table_info(task_sets)").all().results.map((c: any) => c.name);
    expect(taskSetCols).toContain("bonus_points");
    const aiRetention = db.prepare("SELECT value FROM system_settings WHERE key='ai_job_retention_days'").first() as any;
    expect(aiRetention?.value).toBe("92");
    const reportIndexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_ledger_child_parent_created'").first() as any;
    expect(reportIndexes?.name).toBe("idx_ledger_child_parent_created");
    db.close();
  });

  it("0049 migration settles legacy frozen ledger rows while preserving exact effective balance and removes login_attempts unique constraint", () => {
    const db = new SqliteTestDb();
    try {
      const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
      for (const file of files.filter((f) => f < "0049")) db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
      db.exec(`
        INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('p','p','x','parent','P');
        INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('c','p','c','x','C');
        INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id,note,effective_amount,frozen_amount,freeze_status)
        VALUES ('seed','c','p',20,'manual','s','seed',20,0,'none'),
               ('frz','c','p',0,'criticism','f1','legacy freeze',0,5,'frozen');
        INSERT INTO task_sets (id,parent_id,title,settlement_mode,window_type,is_active)
        VALUES ('old-round','p','Old Round','round','daily',1),
               ('new-win','p','Keep Window','window','weekly',1);
      `);
      db.exec(readFileSync(join(MIGRATIONS_DIR, "0049_business_simplification.sql"), "utf8"));

      // Legacy frozen row (amount=0, frozen_amount=5) settles to amount=-5, freeze_status='expired', preserving effective balance 20-5=15
      const settledRow = db.prepare("SELECT amount, frozen_amount, freeze_status FROM point_ledger WHERE id='frz'").first() as any;
      expect(settledRow.amount).toBe(-5);
      expect(settledRow.frozen_amount).toBe(0);
      expect(settledRow.freeze_status).toBe("settled");
      const balance = db.prepare("SELECT SUM(amount) b FROM point_ledger WHERE child_id='c'").first() as any;
      expect(Number(balance.b)).toBe(15);

      // Legacy round task set retired; valid window task set kept
      expect(db.prepare("SELECT is_active FROM task_sets WHERE id='old-round'").first().is_active).toBe(0);
      expect(db.prepare("SELECT is_active FROM task_sets WHERE id='new-win'").first().is_active).toBe(1);

      // Same-ms duplicate login_attempts inserts no longer fail with UNIQUE constraint error
      db.prepare("INSERT INTO login_attempts (attempt_key, attempted_at) VALUES ('k1', '2026-06-14T00:00:00.000Z')").run();
      expect(() => db.prepare("INSERT INTO login_attempts (attempt_key, attempted_at) VALUES ('k1', '2026-06-14T00:00:00.000Z')").run()).not.toThrow();
    } finally {
      db.close();
    }
  });

  it("migration 0012 does not drop data", () => {
    const db = new SqliteTestDb();
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (file === "0012_fix_ai_greetings_pk.sql") break;
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
    db.exec("INSERT INTO users (id, username, password_hash, role, display_name) VALUES ('test-parent', 'tp', 'x', 'parent', 'TP')");
    db.exec("INSERT INTO children (id, parent_id, username, password_hash, display_name, status) VALUES ('test-child', 'test-parent', 'tc', 'x', 'TC', 'active')");
    db.exec("INSERT INTO ai_child_greetings (child_id, previous_week_key, config_hash, greeting) VALUES ('test-child', '2026-W22', 'abc123', 'Hello!')");
    expect(db.prepare("SELECT COUNT(*) as count FROM ai_child_greetings").first().count).toBe(1);
    db.exec(readFileSync(join(MIGRATIONS_DIR, "0012_fix_ai_greetings_pk.sql"), "utf8"));
    expect(db.prepare("SELECT COUNT(*) as count FROM ai_child_greetings").first().count).toBe(1);
    db.close();
  });

  it("0002 repair stamps a database that already completed the schema rewrite", () => {
    const db = new SqliteTestDb();
    db.exec(readFileSync(join(MIGRATIONS_DIR, "0001_initial.sql"), "utf8"));
    db.exec(readFileSync(join(MIGRATIONS_DIR, "0002_limits_and_repeat_submissions.sql"), "utf8"));
    db.exec("CREATE TABLE __vps_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
    db.prepare("INSERT INTO __vps_migrations (name) VALUES (?)").bind("0001_initial.sql").run();
    const result = repairSqlite0002(db, () => {});
    expect(result.action).toBe("stamp");
    expect(db.prepare("SELECT name FROM __vps_migrations WHERE name = ?").bind("0002_limits_and_repeat_submissions.sql").first()).toBeTruthy();
    db.close();
  });

  it("0002 repair completes the task_submissions rewrite after a partial ALTER TABLE", () => {
    const db = new SqliteTestDb();
    db.exec(readFileSync(join(MIGRATIONS_DIR, "0001_initial.sql"), "utf8"));
    db.exec("ALTER TABLE tasks ADD COLUMN limit_count INTEGER NOT NULL DEFAULT 1");
    db.exec("CREATE TABLE __vps_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
    db.prepare("INSERT INTO __vps_migrations (name) VALUES (?)").bind("0001_initial.sql").run();
    const result = repairSqlite0002(db, () => {});
    expect(result.action).toBe("complete_task_submissions_rewrite_and_stamp");
    expect(result.after.hasOldTaskSubmissionUnique).toBe(false);
    expect(db.prepare("SELECT name FROM __vps_migrations WHERE name = ?").bind("0002_limits_and_repeat_submissions.sql").first()).toBeTruthy();
    db.close();
  });
});

it("upgrades occupied schedules without altering tasks, submissions, ledger or companion assets", () => {
  const db = new SqliteTestDb();
  try {
    for (const file of readdirSync(MIGRATIONS_DIR).filter(f=>f.endsWith(".sql") && f<"0051").sort())
      db.exec(readFileSync(join(MIGRATIONS_DIR,file),"utf8"));
    db.exec(`
      INSERT INTO users(id,username,password_hash,role,display_name) VALUES('p','p','x','parent','P');
      INSERT INTO children(id,parent_id,username,password_hash,display_name) VALUES('c','p','c','x','C');
      INSERT INTO task_categories(id,owner_id,name) VALUES('cat','p','A');
      INSERT INTO tasks(id,parent_id,category_id,title,period,point_type,points,limit_count) VALUES('t','p','cat','Read','daily','earn',3,1);
      INSERT INTO task_assignees VALUES('t','c');
      INSERT INTO task_submissions(id,parent_id,child_id,task_id,period_key,status,submitted_at) VALUES('s','p','c','t','2027-01-01','approved','2027-01-01T09:00:00Z');
      INSERT INTO point_ledger(id,child_id,parent_id,amount,source_type,source_id) VALUES('l','c','p',3,'task','s');
      INSERT INTO child_schedule_slots(id,child_id,title,start_minutes,end_minutes) VALUES('a','c','test',480,520);
      INSERT INTO child_schedule_items(id,slot_id,child_id,task_id) VALUES('i','a','c','t');
      INSERT INTO growth_profiles VALUES('p','c','{"pets":[{"id":"猫"}],"items":{"苹果":7,"小球":1}}');
      INSERT INTO growth_events VALUES('p','c','test','2027-01-01','猫',40,15,9,'test','2027-01-01');
    `);
    const snapshot=()=>["users","children","tasks","task_assignees","task_submissions","point_ledger","growth_events"]
      .map(table=>db.prepare("SELECT * FROM "+table).all().results);
    const before=snapshot();
    db.exec(readFileSync(join(MIGRATIONS_DIR,"0051_retire_schedule.sql"),"utf8"));
    expect(snapshot()).toEqual(before);
    expect(JSON.parse(db.prepare("SELECT state FROM growth_profiles").first().state)).toEqual({pets:[{id:"猫"}],items:{苹果:10,小球:1}});
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%schedule%' AND name NOT LIKE '%scheduled%'").all().results).toEqual([]);
    expect(db.prepare("PRAGMA foreign_key_check").all().results).toEqual([]);
  } finally { db.close(); }
});
