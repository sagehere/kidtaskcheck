import { it, expect, vi } from "vitest";
import { resetTestEnv } from "./helpers/setup";
import { ensureAdmin } from "../server/api/utils.js";
import { handleChildRoutes } from "../server/api/routes/child.js";
import { handleParentRoutes } from "../server/api/routes/parent.js";

it("compares dashboard progress and measures the same four workloads", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-08-31T00:00:00Z"));
    const env = resetTestEnv(), db = env.DB;
    await ensureAdmin(env);
    db.exec(`INSERT INTO users(id,username,password_hash,role,display_name) VALUES('p','p','x','parent','P');
      INSERT INTO children(id,parent_id,username,password_hash,display_name) VALUES('c','p','c','x','C');
      INSERT INTO task_categories(id,owner_id,name,icon_type,icon_value) VALUES('cat','p','C','emoji','✅')`);
    for (let i = 0; i < 20; i++) {
      db.prepare("INSERT INTO tasks(id,parent_id,category_id,title,points,period,limit_count,point_type,enabled_weekdays) VALUES(?,'p','cat',?,5,'daily',3,'earn','[0,1,2,3,4,5,6]')").bind("t" + i, "T" + i).run();
      db.prepare("INSERT INTO task_assignees(task_id,child_id) VALUES(?,'c')").bind("t" + i).run();
    }
    const path = "/dashboard/child";
    const read = async () => (await handleChildRoutes(path, "GET", new Request("http://localhost/api" + path), env, { type: "child", role: "child", id: "c", parent_id: "p" }))!.text();
    for (let n = 0; n <= 10; n++) {
      if (n) {
        const req = new Request("http://localhost/api/task-sets", {
          method: "POST",
          body: JSON.stringify({ title: "S" + n, taskIds: ["t" + (2 * n - 2), "t" + (2 * n - 1)], isActive: true, windowType: "daily", bonusPoints: 5 })
        });
        expect((await handleParentRoutes("/task-sets", "POST", req, env, { type: "user", role: "parent", id: "p" }))!.status).toBe(200);
      }
      if (![0, 1, 5, 10].includes(n)) continue;
      for (const rewards of [0, 10]) {
        for (let i = 0; i < rewards; i++) {
          db.exec(`INSERT INTO rewards(id,parent_id,title,cost_points,stock,limit_period,icon_type,icon_value,is_active) VALUES('r${i}','p','R',5,1,'none','emoji','🎁',1);
            INSERT INTO reward_assignees(reward_id,child_id) VALUES('r${i}','c');
            INSERT INTO reward_prerequisites(reward_id,task_id,required_count) VALUES('r${i}','t${i}',1)`);
        }
        const raw = await read(), dash = JSON.parse(raw).data;
        if (rewards) expect(dash.rewards[0].missingTasks[0]).toMatchObject({ required_count: 1, completed: 0 });
        expect(dash.taskSets).toHaveLength(n);
        for (const set of dash.taskSets) {
          expect(set.progress).toMatchObject({ completed: 0, total: 2, bonusPoints: 5, bonusAwarded: false });
        }
        const times = [];
        for (let j = 0; j < (import.meta.env.VITE_BENCH ? 100 : 1); j++) {
          db.resetQueryCount();
          const start = performance.now();
          await read();
          times.push(performance.now() - start);
        }
        if (n === 10) expect(db.queryCount()).toBeLessThanOrEqual(55);
        times.sort((a, b) => a - b);
        if (import.meta.env.VITE_BENCH) console.log([n, rewards, db.queryCount(), times[49].toFixed(2), times[94].toFixed(2), new TextEncoder().encode(raw).length].join(" "));
        db.exec("DELETE FROM reward_prerequisites; DELETE FROM reward_assignees; DELETE FROM rewards");
      }
    }
  } finally {
    vi.useRealTimers();
  }
}, 30000);
