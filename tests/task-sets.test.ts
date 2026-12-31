import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetTestEnv } from "./helpers/setup";
import { balance, ensureAdmin, hashPassword, id } from "../server/api/utils.js";
import { handleChildRoutes } from "../server/api/routes/child.js";
import { handleParentRoutes } from "../server/api/routes/parent.js";

function request(method: string, path: string, body?: any) {
  return new Request(`http://localhost/api${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

async function safe(handler: Function, ...args: any[]) {
  try {
    return await handler(...args);
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
}

describe("task sets (immediate base points + cycle bonus)", () => {
  let env: any, parentId: string, childId: string, taskA: string, taskB: string, setId: string;
  const parent = () => ({ type: "user", role: "parent", id: parentId, displayName: "家长" });
  const child = () => ({ type: "child", role: "child", id: childId, parent_id: parentId, displayName: "孩子" });

  afterEach(() => vi.useRealTimers());

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-31T00:00:00.000Z"));
    env = resetTestEnv();
    await ensureAdmin(env);
    parentId = id();
    childId = id();
    taskA = id();
    taskB = id();
    env.DB.prepare("INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, ?, ?, 'parent', 'P')").bind(parentId, "p", await hashPassword("pw1234")).run();
    env.DB.prepare("INSERT INTO children (id, parent_id, username, password_hash, display_name, status) VALUES (?, ?, ?, ?, 'C', 'active')").bind(childId, parentId, "c", await hashPassword("pw1234")).run();
    env.DB.prepare("INSERT INTO task_categories (id, owner_id, name, icon_type, icon_value) VALUES ('cat', ?, 'C', 'emoji', '✅')").bind(parentId).run();
    for (const [taskId, title, points] of [[taskA, "A", 5], [taskB, "B", 7]] as const) {
      env.DB.prepare("INSERT INTO tasks (id, parent_id, category_id, title, points, period, limit_count, point_type, enabled_weekdays) VALUES (?, ?, 'cat', ?, ?, 'daily', 3, 'earn', '[0,1,2,3,4,5,6]')").bind(taskId, parentId, title, points).run();
      env.DB.prepare("INSERT INTO task_assignees (task_id, child_id) VALUES (?, ?)").bind(taskId, childId).run();
    }
    const create = request("POST", "/task-sets", {
      title: "晨间任务",
      taskIds: [taskA, taskB],
      windowType: "daily",
      bonusPoints: 4,
      iconType: "emoji",
      iconValue: "🧩",
      isActive: true
    });
    expect((await safe(handleParentRoutes, "/task-sets", "POST", create, env, parent()))!.status).toBe(200);
    setId = env.DB.prepare("SELECT id FROM task_sets WHERE parent_id=?").bind(parentId).first().id;
  });

  async function submitAndApprove(taskId: string, completionLabel?: string) {
    vi.setSystemTime(Date.now() + 1000);
    const submitted = await safe(handleChildRoutes, "/task-submissions", "POST", request("POST", "/task-submissions", { taskId }), env, child());
    expect(submitted!.status).toBe(200);
    const sub = env.DB.prepare("SELECT id FROM task_submissions WHERE task_id=? ORDER BY submitted_at DESC, id DESC LIMIT 1").bind(taskId).first() as any;
    return safe(handleParentRoutes, `/task-submissions/${sub.id}/review`, "PATCH", request("PATCH", `/task-submissions/${sub.id}/review`, { approved: true, completionLabel }), env, parent());
  }

  it("awards each task's base points immediately and triggers cycle bonus once all members complete", async () => {
    expect((await submitAndApprove(taskA))!.status).toBe(200);
    expect(await balance(env, childId)).toBe(5);
    expect(env.DB.prepare("SELECT COUNT(*) v FROM point_ledger WHERE source_type='task_set'").first().v).toBe(0);

    expect((await submitAndApprove(taskB))!.status).toBe(200);
    expect(await balance(env, childId)).toBe(16); // 5 + 7 + 4 bonus
    const bonusRow = env.DB.prepare("SELECT amount, note FROM point_ledger WHERE source_type='task_set'").first() as any;
    expect(bonusRow).toMatchObject({ amount: 4 });
    expect(bonusRow.note).toContain("晨间任务");
  });

  it("awards cycle bonus at most once per cycle even if tasks are completed again", async () => {
    await submitAndApprove(taskA);
    await submitAndApprove(taskB);
    await submitAndApprove(taskA);
    await submitAndApprove(taskB);
    expect(env.DB.prepare("SELECT COUNT(*) v FROM point_ledger WHERE source_type='task_set'").first().v).toBe(1);
    expect(await balance(env, childId)).toBe(5 + 7 + 4 + 5 + 7);
  });

  it("resets bonus eligibility on the next cycle", async () => {
    await submitAndApprove(taskA);
    await submitAndApprove(taskB);
    expect(env.DB.prepare("SELECT COUNT(*) v FROM point_ledger WHERE source_type='task_set'").first().v).toBe(1);

    vi.setSystemTime(new Date("2026-09-01T00:00:00.000Z"));
    await submitAndApprove(taskA);
    await submitAndApprove(taskB);
    expect(env.DB.prepare("SELECT COUNT(*) v FROM point_ledger WHERE source_type='task_set'").first().v).toBe(2);
    expect(await balance(env, childId)).toBe(32);
  });

  it("uses completion-grade snapshot immediately on approval", async () => {
    env.DB.prepare("UPDATE tasks SET grading_mode='completion', completion_standards_json=? WHERE id=?").bind(JSON.stringify([{ label: "合格", points: 3 }, { label: "优秀", points: 9 }]), taskA).run();
    await submitAndApprove(taskA, "合格");
    env.DB.prepare("UPDATE tasks SET completion_standards_json=? WHERE id=?").bind(JSON.stringify([{ label: "合格", points: 99 }]), taskA).run();
    await submitAndApprove(taskB);
    expect(await balance(env, childId)).toBe(3 + 7 + 4);
  });

  it("allows editing members, changing bonus/window, and dissolving without open-progress locks", async () => {
    await submitAndApprove(taskA);
    const updated = await safe(handleParentRoutes, `/task-sets/${setId}`, "PATCH", request("PATCH", `/task-sets/${setId}`, {
      title: "更新任务集",
      windowType: "weekly",
      bonusPoints: 10,
      taskIds: [taskB]
    }), env, parent());
    expect(updated!.status).toBe(200);
    expect(env.DB.prepare("SELECT bonus_points, window_type FROM task_sets WHERE id=?").bind(setId).first()).toMatchObject({ bonus_points: 10, window_type: "weekly" });

    const dissolved = await safe(handleParentRoutes, `/task-sets/${setId}`, "DELETE", request("DELETE", `/task-sets/${setId}`), env, parent());
    expect(dissolved!.status).toBe(200);
    expect(env.DB.prepare("SELECT deleted_at FROM task_sets WHERE id=?").bind(setId).first().deleted_at).not.toBeNull();
  });

  it("rejects incompatible monthly tasks in a weekly task set", async () => {
    env.DB.prepare("DELETE FROM task_set_members").run();
    env.DB.prepare("DELETE FROM task_sets").run();
    env.DB.prepare("UPDATE tasks SET period='monthly' WHERE id=?").bind(taskA).run();
    const response = await safe(handleParentRoutes, "/task-sets", "POST", request("POST", "/task-sets", {
      title: "每周目标",
      taskIds: [taskA],
      windowType: "weekly",
      bonusPoints: 5,
      iconType: "emoji",
      iconValue: "🧩",
      isActive: true
    }), env, parent());
    expect(response!.status).toBe(400);
  });
});
