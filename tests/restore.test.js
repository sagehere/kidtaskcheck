import {it,expect} from "vitest";
import {mkdtempSync,rmSync,readdirSync,readFileSync,copyFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {createSqliteDb} from "../server/sqlite-db.mjs";
import {schedulerTick} from "../server/scheduler-tick.mjs";

it("upgrades an isolated snapshot, runs settlement twice and restores the original",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"kid-restore-"));
  const started=performance.now();
  const source=join(dir,"source.sqlite"), backup=join(dir,"backup.sqlite"), target=join(dir,"upgraded.sqlite");
  let db=createSqliteDb(source);
  function check(balance){
    expect(db.prepare("PRAGMA integrity_check").first().integrity_check).toBe("ok");
    expect(db.prepare("PRAGMA foreign_key_check").all().results).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) n FROM users WHERE role='parent'").first().n).toBe(1);
    expect(db.prepare("SELECT child_id,SUM(amount) total FROM point_ledger GROUP BY child_id").all().results).toEqual([{child_id:"c",total:balance}]);
    expect(db.prepare("SELECT id FROM task_submissions WHERE status='pending'").all().results).toEqual([{id:"s"}]);
  }
  try {
    db.exec("CREATE TABLE __vps_migrations(name TEXT PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
    for(const f of readdirSync("migrations").filter(x=>x.endsWith(".sql")&&x<"0043").sort()){
      db.exec(readFileSync(join("migrations",f),"utf8"));
      db.prepare("INSERT INTO __vps_migrations(name) VALUES(?)").bind(f).run();
    }
    db.exec(`INSERT INTO users(id,username,password_hash,role,display_name) VALUES('p','p','x','parent','P');
      INSERT INTO children(id,parent_id,username,password_hash,display_name) VALUES('c','p','c','x','C');
      INSERT INTO task_categories(id,owner_id,name) VALUES('cat','p','Test');
      INSERT INTO tasks(id,parent_id,category_id,title,points,period,limit_count,point_type,enabled_weekdays,is_required,required_count,required_penalty_points,updated_at)
      VALUES('t','p','cat','Test',5,'daily',1,'earn','[0,1,2,3,4,5,6]',1,1,2,'2026-09-01T01:00:00Z');
      INSERT INTO task_assignees(task_id,child_id) VALUES('t','c');
      INSERT INTO task_submissions(id,parent_id,child_id,task_id,status,period_key,submitted_at) VALUES('s','p','c','t','pending','2026-09-01','2026-09-01T02:00:00Z');
      INSERT INTO point_ledger(id,parent_id,child_id,amount,source_type,source_id,created_at) VALUES('seed','p','c',10,'task','seed','2026-09-01T01:00:00Z')`);
    check(10);
    db.prepare("VACUUM INTO ?").bind(backup).run();
    db.close();
    copyFileSync(backup,target);
    execFileSync(process.execPath,["scripts/sqlite-migrate.mjs"],{env:{...process.env,DATABASE_PATH:target,MIGRATIONS_DIR:"migrations"}});
    db=createSqliteDb(target);
    check(10);
    const env={DB:db,ENVIRONMENT:"test",ADMIN_USERNAME:"admin",ADMIN_PASSWORD:"test-only-pw"};
    for(let i=0;i<2;i++){
      await schedulerTick(env,new Date("2026-09-02T01:00:00Z"));
      check(8);
    }
    db.close();
    const rollback=performance.now(), restored=join(dir,"rollback.sqlite");
    copyFileSync(backup,restored);
    db=createSqliteDb(restored);
    check(10);
    console.log("Upgrade + checks ms",Math.round(rollback-started),"rollback ms",Math.round(performance.now()-rollback));
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
});
