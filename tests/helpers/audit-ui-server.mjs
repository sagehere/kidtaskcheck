// Disposable, loopback-only fixture for browser QA. Never opens the application data directory.
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, extname, sep } from 'node:path';
import { SqliteDatabase } from '../../server/sqlite-db.mjs';
import { handleApiRequest } from '../../server/api/router.mjs';
import { bootstrap, hashPassword } from '../../server/api/utils.js';
const directory=mkdtempSync(join(tmpdir(),'kidtask-ui-audit-'));
const DB=new SqliteDatabase(join(directory,'test.sqlite'));
for (const name of readdirSync('migrations').filter(n=>n.endsWith('.sql')).sort()) DB.exec(readFileSync(join('migrations',name),'utf8'));
const env={DB,ENVIRONMENT:'test',ADMIN_USERNAME:'audit-admin',ADMIN_PASSWORD:'audit-local-only',AI_QUEUE_MAX_JOBS:'0'};
await bootstrap(env,undefined,false);
const hash=await hashPassword('audit-local-only');
DB.prepare("INSERT INTO users (id,username,password_hash,role,display_name) VALUES ('qa-parent','audit-parent',?,'parent','测试家长')").bind(hash).run();
DB.prepare("INSERT INTO children (id,parent_id,username,password_hash,display_name,daily_review_enabled) VALUES ('qa-child','qa-parent','audit-child',?,'测试孩子',0)").bind(hash).run();
DB.exec("INSERT INTO task_categories (id,owner_id,name) VALUES ('qa-category','qa-parent','测试分类'); INSERT INTO tasks (id,parent_id,category_id,title,period,point_type,points,limit_count,is_required,required_count,required_penalty_points,submission_deadline_json) VALUES ('qa-task','qa-parent','qa-category','阅读并记录今天的新发现','daily','earn',5,2,1,1,2,'{\"time\":\"21:30\"}'); INSERT INTO task_assignees VALUES ('qa-task','qa-child'); INSERT INTO child_schedule_slots (id,child_id,title,start_minutes,end_minutes,sort_order,plan_html) VALUES ('qa-slot','qa-child','放学后的计划',960,1020,0,'<p>先阅读，再整理书包</p>')");
if(process.env.GROWTH_AUDIT==="1"){
  DB.exec("UPDATE tasks SET submission_deadline_json='{}',title='任务01'; INSERT INTO task_categories (id,owner_id,name) VALUES ('qa-extra','qa-parent','其他待检查')");
  const groups={};
  for(let i=2;i<=30;i++){
    const id='qa-'+i;
    DB.prepare("INSERT INTO tasks (id,parent_id,category_id,title,period,point_type,points,limit_count) VALUES (?,'qa-parent',?,?,'daily','earn',3,1)").bind(id,i>20?'qa-extra':'qa-category','任务'+String(i).padStart(2,'0')).run();
    DB.prepare("INSERT INTO task_assignees VALUES (?,'qa-child')").bind(id).run();
    if(i>12)groups[id]="晚间";
  }
  const settings={after:"00:00",end:"23:59",weekend:"00:00",rest:"23:59",remind:true,groups,caps:[100,30,10]};
  DB.prepare("INSERT INTO growth_profiles VALUES ('qa-parent','qa-child',?)").bind(JSON.stringify({settings,pets:[],items:{},wear:{},days:{},plans:[]})).run();
}
let failures=[]; const counts={};
createServer(async (req,res)=>{
  try {
    const url=new URL(req.url,'http://127.0.0.1:4317');
    if(url.pathname==='/__test/control') {
      if(req.method==='POST') { let raw='';for await(const chunk of req)raw+=chunk;failures=JSON.parse(raw).failures||[]; }
      res.setHeader('content-type','application/json');res.end(JSON.stringify({failures,counts}));return;
    }
    if(url.pathname.startsWith('/api/')) {
      const key=req.method+' '+url.pathname;counts[key]=(counts[key]||0)+1;
      if(failures.includes(url.pathname) && req.method==='GET') {res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'QA_FAILURE',message:'测试注入：模块读取失败'}}));return;}
      let body='';for await(const chunk of req)body+=chunk;
      const response=await handleApiRequest(new Request(url,{method:req.method,headers:req.headers,...(body?{body}:{})}),env,{waitUntil:p=>p.catch(console.error)});
      res.statusCode=response.status;response.headers.forEach((v,k)=>res.setHeader(k,v));res.end(Buffer.from(await response.arrayBuffer()));return;
    }
    const path=resolve('dist','.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(!path.startsWith(resolve('dist')+sep)) {res.writeHead(404);res.end();return;}
    res.setHeader('content-type',({'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml'})[extname(path)]||'application/octet-stream');
    res.end(readFileSync(path));
  }catch(error){res.writeHead(500);res.end(String(error));}
}).listen(4317,'127.0.0.1',()=>console.log('Disposable QA server http://127.0.0.1:4317 ; database '+directory));
