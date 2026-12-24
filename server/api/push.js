import {generateKeyPairSync,createPrivateKey,sign} from "node:crypto";

export async function pushKeys(env){
    const get=()=>env.DB.prepare("SELECT private_key FROM delivery_keys WHERE id=1").first();
    let row=await get();
    if(!row){
        const {privateKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
        await env.DB.prepare("INSERT OR IGNORE INTO delivery_keys VALUES(1,?)").bind(JSON.stringify(privateKey.export({format:"jwk"}))).run();
        row=await get();
    }
    const key=JSON.parse(row.private_key);
    const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(key.x,"base64url"),Buffer.from(key.y,"base64url")]).toString("base64url");
    return {key,publicKey};
}

export function pushEndpoint(endpoint){
    try{
        const url=new URL(endpoint);
        return url.protocol==="https:" && !url.port && !url.username && !url.password &&
            (["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"].includes(url.hostname)
             || url.hostname.endsWith(".notify.windows.com") || url.hostname.endsWith(".push.apple.com"));
    }catch{return false}
}

// An empty push wakes the worker. It reads the summary using the current session.
export async function sendPush(env,endpoint){
    if(!pushEndpoint(endpoint)) throw Error("invalid endpoint");
    const {key,publicKey}=await pushKeys(env);
    const encode=obj=>Buffer.from(JSON.stringify(obj)).toString("base64url");
    const claims={aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+3600,sub:process.env.VAPID_SUBJECT||env.APP_URL};
    const data=encode({typ:"JWT",alg:"ES256"})+"."+encode(claims);
    const signature=sign("sha256",Buffer.from(data),{key:createPrivateKey({key,format:"jwk"}),dsaEncoding:"ieee-p1363"}).toString("base64url");
    return fetch(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
        headers:{TTL:"300",Authorization:"vapid t="+data+"."+signature+", k="+publicKey}});
}
