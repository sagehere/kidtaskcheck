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
      const files=readdirSync(MIGRATIONS_DIR).filter(f=>f.endsWith('.sql')).sort();
      for(const file of files.filter(f=>f<'0039')) db.exec(readFileSync(join(MIGRATIONS_DIR,file),'utf8'));
      db.exec("INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('p','p','x','parent','P'); INSERT INTO children (id,parent_id,username,password_hash,display_name) VALUES ('c','p','c','x','C'); INSERT INTO rewards (id,parent_id,title,cost_points,limit_period) VALUES ('r','p','Changed price',99,'none'); INSERT INTO reward_redemptions (id,reward_id,child_id,parent_id,period_key,status,requested_at) VALUES ('known','r','c','p','none','redeemed','2025-01-01T00:00:00Z'),('unknown','r','c','p','none','redeemed','2025-01-01T00:00:00Z'); INSERT INTO point_ledger (id,child_id,parent_id,amount,source_type,source_id) VALUES ('debit','c','p',-7,'reward','known'); INSERT INTO activity_archives (id,parent_id,child_id,month_key,net_points,tasks_approved,rewards_requested) VALUES ('old','p','c','2025-01',12,3,1)");
      const env={DB:db,ENVIRONMENT:'test'};
      if(mode==='migrations') for(const file of files.filter(f=>f>='0039')) db.exec(readFileSync(join(MIGRATIONS_DIR,file),'utf8'));
      else { await ensureRedemptionAmountSchema(env); await ensureRequiredSettlementProgress(env); await ensureAiGenerationQueue(env); }
      expect(await historicalActivityIncomplete(env,'p','c')).toBe(true);
      expect(db.prepare("SELECT charged_points FROM reward_redemptions WHERE id='known'").first().charged_points).toBe(7);
      expect(db.prepare("SELECT charged_points FROM reward_redemptions WHERE id='unknown'").first().charged_points).toBeNull();
      expect(db.prepare("SELECT SUM(amount) n FROM point_ledger").first().n).toBe(-7);
      expect(db.prepare("PRAGMA table_info(ai_generation_queue)").all().results.map((r:any)=>r.name)).toContain('lease_token');
    } finally { db.close(); }
  });
  it("all migration files apply sequentially on empty DB without errors", () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    expect(files.length).toBe(49);
    expect(files).toEqual(expect.arrayContaining(["0045_task_batches.sql","0046_delivery.sql","0047_rotations.sql","0048_child_leave.sql"]));
    expect(files).toContain("0044_family_trial.sql");
    expect(files).toContain("0043_ai_privacy.sql");
    expect(files).toContain("0042_simplify_task_sets.sql");
    const db = new SqliteTestDb();
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      expect(() => db.exec(sql)).not.toThrow();
    }
    // Verify key tables exist
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().results as any[];
    const tableNames = tables.map((t: any) => t.name).sort();
    expect(tableNames).toEqual(expect.arrayContaining(["task_batches","delivery_keys","delivery_targets","rotations","child_leave"]));
    expect(tableNames).toContain("users");
    expect(tableNames).toContain("children");
    expect(tableNames).toContain("tasks");
    expect(tableNames).toContain("rewards");
    expect(tableNames).toContain("parent_report_settings");
    expect(tableNames).toContain("task_submissions");
    expect(tableNames).toContain("task_sets");
    expect(tableNames).toContain("reward_redemptions");
    expect(tableNames).toContain("point_ledger");
    expect(tableNames).toContain("notifications");
    expect(tableNames).toContain("sessions");
    expect(tableNames).toContain("feedback_templates");
    expect(tableNames).toContain("parent_delegates");
    expect(tableNames).toContain("ai_cartoon_report_jobs");
    expect(tableNames).toContain("ai_print_checklist_image_jobs");
    expect(tableNames).toContain("task_categories");
    expect(tableNames).toContain("achievements");
    expect(tableNames).toContain("child_achievements");
    expect(tableNames).toContain("task_assignees");
    expect(tableNames).toContain("child_task_wall_orders");
    expect(tableNames).toContain("reward_assignees");
    expect(tableNames).toContain("child_pins");
    expect(tableNames).toContain("reward_prerequisites");
    expect(tableNames).toContain("system_settings");
    expect(tableNames).toContain("config_groups");
    expect(tableNames).toContain("activity_archives");
    expect(tableNames).toContain("ai_child_greetings");
    expect(tableNames).toContain("ai_report_commentaries");
    expect(tableNames).toContain("parent_ai_service_settings");
    expect(tableNames).toContain("ai_scheduled_refresh_runs");
    expect(tableNames).toContain("ai_generation_queue");
    expect(tableNames).toContain("system_error_logs");
    const aiColumns = db.prepare("PRAGMA table_info(parent_ai_service_settings)").all().results as any[];
    const aiColumnNames = aiColumns.map((column: any) => column.name);
    expect(aiColumnNames).toContain("image_base_url");
    expect(aiColumnNames).toContain("image_api_key");
    expect(aiColumnNames).toContain("image_model");
    expect(aiColumnNames).toContain("checklist_image_prompt");
    const feedbackColumns = db.prepare("PRAGMA table_info(feedback_templates)").all().results as any[];
    const feedbackColumnNames = feedbackColumns.map((column: any) => column.name);
    expect(feedbackColumnNames).toContain("is_remediable");
    expect(feedbackColumnNames).toContain("remedy_condition");
    const ledgerColumns = db.prepare("PRAGMA table_info(point_ledger)").all().results as any[];
    const ledgerColumnNames = ledgerColumns.map((column: any) => column.name);
    expect(ledgerColumnNames).toContain("freeze_status");
    expect(ledgerColumnNames).toContain("effective_amount");
    const aiRetention = db.prepare("SELECT value FROM system_settings WHERE key='ai_job_retention_days'").first() as any;
    expect(aiRetention?.value).toBe("92");
    const reportIndexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_ledger_child_parent_created'").first() as any;
    expect(reportIndexes?.name).toBe("idx_ledger_child_parent_created");
    expect(tableNames).toContain("task_required_penalties");
    expect(tableNames).toContain("task_submission_deadline_exemptions");
    const taskColumns = db.prepare("PRAGMA table_info(tasks)").all().results as any[];
    const taskColumnNames = taskColumns.map((column: any) => column.name);
    expect(taskColumnNames).toContain("is_required");
    expect(taskColumnNames).toContain("required_count");
    expect(taskColumnNames).toContain("required_penalty_points");
    expect(taskColumnNames).toContain("required_remedy_enabled");
    expect(taskColumnNames).toContain("required_remedy_condition");
    expect(taskColumnNames).toContain("required_remedy_points");
    expect(taskColumnNames).toContain("required_remedy_deadline_hours");
    expect(taskColumnNames).toContain("grading_mode");
    expect(taskColumnNames).toContain("completion_standards_json");
    expect(taskColumnNames).toContain("submission_deadline_json");
    const achievementColumns = db.prepare("PRAGMA table_info(child_achievements)").all().results as any[];
    expect(achievementColumns.map((column: any) => column.name)).toContain("hidden_from_child_at");
    db.close();
  });

  it("migration 0012 does not drop data", () => {
    const db = new SqliteTestDb();
    // Apply migrations 1-11
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (file === "0012_fix_ai_greetings_pk.sql") break;
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      db.exec(sql);
    }
    // Insert a user (parent) and child first (FK requirements)
    db.exec("INSERT INTO users (id, username, password_hash, role, display_name) VALUES ('test-parent', 'tp', 'x', 'parent', 'TP')");
    db.exec("INSERT INTO children (id, parent_id, username, password_hash, display_name, status) VALUES ('test-child', 'test-parent', 'tc', 'x', 'TC', 'active')");
    db.exec("INSERT INTO ai_child_greetings (child_id, previous_week_key, config_hash, greeting) VALUES ('test-child', '2026-W22', 'abc123', 'Hello!')");
    const before = db.prepare("SELECT COUNT(*) as count FROM ai_child_greetings").all().results as any[];
    expect(before[0].count).toBe(1);
    // Apply migration 0012 (should be additive, not destructive)
    const sql12 = readFileSync(join(MIGRATIONS_DIR, "0012_fix_ai_greetings_pk.sql"), "utf8");
    db.exec(sql12);
    const after = db.prepare("SELECT COUNT(*) as count FROM ai_child_greetings").all().results as any[];
    expect(after[0].count).toBe(1);
    db.close();
  });

  it("0002 repair stamps a database that already completed the schema rewrite", () => {
    const db = new SqliteTestDb();
    db.exec(readFileSync(join(MIGRATIONS_DIR, "0001_initial.sql"), "utf8"));
    db.exec(readFileSync(join(MIGRATIONS_DIR, "0002_limits_and_repeat_submissions.sql"), "utf8"));
    db.exec(`CREATE TABLE __vps_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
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
    db.exec(`CREATE TABLE __vps_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.prepare("INSERT INTO __vps_migrations (name) VALUES (?)").bind("0001_initial.sql").run();

    const result = repairSqlite0002(db, () => {});

    expect(result.action).toBe("complete_task_submissions_rewrite_and_stamp");
    expect(result.after.hasOldTaskSubmissionUnique).toBe(false);
    expect(db.prepare("SELECT name FROM __vps_migrations WHERE name = ?").bind("0002_limits_and_repeat_submissions.sql").first()).toBeTruthy();
    db.close();
  });
});
