import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { oncePerDb,ok,fail } from "./utils.js";
import { callParentAiService } from "./ai/providers.js";
import { getParentAiServiceConfig } from "./ai/cache.js";

function valid(r){
    return typeof r?.title==="string" && r.title.trim() && r.title.length<=200 &&
        typeof r.description==="string" && r.description.length<=2000;
}
export async function drafts(env,a,path,{topic,multi,token,items},createTask){
    if(path==="/tasks/batch"){
        if(typeof token!=="string" || !/^[a-f0-9]{32}$/.test(token) || !Array.isArray(items) || !items.length || items.length>8 ||
            items.some(r=>!valid(r)||!Array.isArray(r.childIds)||!r.childIds.length))
            return fail("BAD_REQUEST","请检查任务和孩子分配");
        await oncePerDb(env,"task-batches",()=>env.DB.exec(readFileSync(new URL("../../migrations/0045_task_batches.sql",import.meta.url),"utf8")));
        const digest=createHash("sha256").update(JSON.stringify(items)).digest("hex");
        const prior=await env.DB.prepare("SELECT digest FROM task_batches WHERE parent_id=? AND token=?").bind(a.id,token).first();
        if(prior) return prior.digest===digest ? ok(true) : fail("CONFLICT","该批次已保存，请刷新核对",409);
        for(const item of items){
            const result=await createTask(env,a,item);
            if(!result.ok) return result;
        }
        await env.DB.prepare("INSERT INTO task_batches VALUES(?,?,?)").bind(a.id,token,digest).run();
        return ok(true);
    }
    if(typeof topic!=="string" || !topic.trim() || topic.length>120 || typeof multi!=="boolean")
        return fail("BAD_REQUEST","请填写任务主题");
    const config=await getParentAiServiceConfig(env,a.id);
    if(config.hideFreeText || !config.apiKey || !config.model || !config.baseUrl)
        return fail("BAD_REQUEST","请检查文本 AI 配置及隐藏自由文本设置，或使用本地模板");
    const prompt="只输出 JSON 数组，每项仅含 title 和 description 字符串，描述包括步骤、建议用时和完成标准。生成"+
        (multi?"2至8项独立任务":"一项任务")+"，主题："+JSON.stringify(topic);
    try {
        const rows=JSON.parse(await callParentAiService(env,prompt,config,{noTruncate:true,maxTokens:4096,maxEmptyRetries:0}));
        if(!Array.isArray(rows)||(multi ? rows.length<2||rows.length>8 : rows.length!==1)||rows.some(r=>!valid(r))) throw Error();
        if((await getParentAiServiceConfig(env,a.id)).privacyVersion!==config.privacyVersion) throw Error();
        return ok(rows.map(({title,description})=>({title,description})));
    } catch {
        return fail("AI_ERROR","未获得有效草稿，请重试或使用本地模板",502);
    }
}
