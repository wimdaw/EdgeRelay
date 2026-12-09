import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL,fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = await fs.mkdtemp(path.join(root,"tests",".integrity-"));
try {
  const outfile = path.join(tmp,"fixture.mjs");
  await build({stdin:{resolveDir:root,contents:`
    export {default as app} from "./src/index";
    export * as db from "./src/storage/db";
    export * as billing from "./src/billing";
    export * as backups from "./src/backup";
    export * as storage from "./src/storage/blob-store";
    export * as settings from "./src/admin-settings";
    export * as money from "./src/routes/pay";
    export * as secrets from "./src/crypto";
    export * as access from "./src/api-auth";
    export { publicIPv4 } from "./src/public-probe";
    export { getUserSummary } from "./src/storage/user-summary";
    export * as video from "./src/video";
  `},platform:"node",target:"node20",bundle:true,format:"esm",outfile,external:["@edgeone/pages-blob","wreq-js","@wreq-js/binding-linux-x64-gnu"],banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"}});
  const {app,db,billing,backups,storage,settings,money,secrets,access,publicIPv4,getUserSummary,video} = await import(pathToFileURL(outfile).href);
  const env={USE_MEMORY_STORE:"1",ENCRYPTION_KEY:"fixture-encryption-secret",SESSION_SECRET:"fixture-cookie-secret",ADMIN_BOOTSTRAP_TOKEN:"fixture-install",PUBLIC_BASE_URL:"https://site.example.test"};
  const c={env}; const kv=storage.getKV(env),store=storage.getBlobStore(env);
  const encrypted = await secrets.encryptSecret(env,"fixture-data");
  assert.equal(await secrets.decryptSecret(env,encrypted),"fixture-data");
  await assert.rejects(secrets.decryptSecret({...env,ENCRYPTION_KEY:"another-fixture-key"},encrypted));
  await assert.rejects(secrets.decryptSecret({...env,ENCRYPTION_KEY:""},encrypted));
  assert.equal(await secrets.decryptSecret(env,encrypted),"fixture-data");
  const req=(route,init={})=>app.request(route,init,env);
  const post=(route,data,cookie)=>req(route,{method:"POST",headers:{"content-type":"application/json",...(cookie?{cookie}:{})},body:JSON.stringify(data)});
  const cookie=r=>r.headers.get("set-cookie").split(";")[0];
  const user=(email)=>({email,password:"Strong-Fixture-Password",tosAccepted:true,privacyAccepted:true});
  assert.deepEqual(settings.editableSettings({password:"placeholder",smtpPassEnc:"placeholder",defaultRpm:17}),{defaultRpm:17});
  assert.deepEqual(settings.adminAuditMeta({refreshToken:"placeholder",keys:["placeholder"],enabled:true}),{enabled:true});
  assert.equal(settings.visibleAuditMeta("admin.oauth_add_account", JSON.stringify({enabled:true,refreshToken:"placeholder"})), '{"enabled":true}');
  assert.equal(publicIPv4("127.0.0.1"),false);assert.equal(publicIPv4("10.0.0.1"),false);assert.equal(publicIPv4("1.1.1.1"),true);
  assert.throws(()=>access.assertKeyIp({ipWhitelist:'["192.0.2.1"]'},"192.0.2.2"));
  const fresh=await (await req("/api/site")).json();assert.equal(fresh.bootstrapRequired,true);assert.equal(fresh.emailVerificationRequired,false);
  const first=await post("/api/auth/register",{...user("owner@example.test"),bootstrapToken:env.ADMIN_BOOTSTRAP_TOKEN});assert.equal(first.status,201);
  const admin=cookie(first);const owner=(await first.json()).id;
  await db.updateSettings(env,{requireEmailVerification:false,inviteRegisterReward:1,inviteRewardAmount:3});
  const i=await (await req("/api/invite/me",{headers:{cookie:admin}})).json();
  const friend=await post("/api/auth/register",{...user("friend@example.test"),inviteCode:i.inviteCode});assert.equal(friend.status,201);
  const uid=(await friend.json()).id;
  assert.equal((await db.getUserById(env,uid)).invitedBy,owner);
  assert.equal((await billing.getBalance(env,"user:"+owner)).available,3);
  const registered=await (await req("/api/invite/me",{headers:{cookie:admin}})).json();assert.equal(registered.totalReward,3);
  const wallet="user:fixture-wallet";
  await Promise.all([billing.topup(c,wallet,20,"A","a"),billing.topup(c,wallet,30,"B","b"),billing.topup(c,wallet,20,"A","a")]);
  assert.equal((await billing.getBalance(env,wallet)).available,50);
  const setJSON=store.setJSON.bind(store);let injected=false;
  store.setJSON=async(k,...args)=>{if(!injected&&k.startsWith("wallet:")&&k.endsWith(":head")){injected=true;throw Error("simulated checkpoint failure")}return setJSON(k,...args)};
  await assert.rejects(billing.topup(c,wallet,5,"C","c"));store.setJSON=setJSON;
  await billing.topup(c,wallet,5,"C","c");assert.equal((await billing.getBalance(env,wallet)).available,55);
  assert.equal((await db.getLedgerEntries(env,wallet)).length,3);
  const held=await billing.hold(c,wallet,12,"request");
  const args={scope:wallet,holdId:held.holdId,heldAmount:12,actualCost:8,requestId:"request",userId:"fixture-wallet"};
  await Promise.all([billing.settle(c,args),billing.settle(c,args)]);
  assert.deepEqual(await billing.getBalance(env,wallet),{available:47,frozen:0,currency:"CNY"});

  const transfer={id:"fixture-transfer-0001",actor:"finance-test",from:wallet,to:"user:recipient",amount:7,memo:"test credit"};
  let interrupted=false;
  store.setJSON=async(k,...args)=>{if(!interrupted&&k.startsWith("wallet:v2:user%3Arecipient:")&&k.includes(":v:")){interrupted=true;throw Error("simulated credit leg interruption")}return setJSON(k,...args)};
  await assert.rejects(billing.transferCredit(c,transfer));store.setJSON=setJSON;
  await Promise.all([billing.transferCredit(c,transfer),billing.transferCredit(c,transfer)]);
  assert.equal((await billing.getBalance(env,wallet)).available,40);
  assert.equal((await billing.getBalance(env,transfer.to)).available,7);

  const now=Math.floor(Date.now()/1000),today=new Date().toISOString().slice(0,10);
  for(let n=0;n<201;n++)await db.addUsageRecord(env,{id:"u"+n,requestId:"r"+n,userId:uid,publicModel:"demo",status:"success",httpStatus:200,promptTokens:2,completionTokens:1,costUsd:0,createdAt:now});
  assert.equal((await getUserSummary(env,uid,today)).requests,201);
  assert.equal((await db.getUserUsageRecords(env,uid,today)).length,200);

  /* ---- 并发注册：名单不能丢 id（旧实现整份数组读改写会互相覆盖） ---- */
  const racers=Array.from({length:6},(_,n)=>"racer-"+n);
  await Promise.all(racers.map((id)=>db.createUser(env,{id,email:id+"@example.test",passwordHash:"x",role:"user",status:"active",createdAt:now})));
  const listed=(await db.listAllUsers(env)).map(u=>u.id);
  for(const id of racers)assert(listed.includes(id),"并发注册的用户必须留在名单中: "+id);
  assert(listed.includes(uid)&&listed.includes(owner),"并发注册不能冲掉已有用户");
  assert.equal((await db.getUserByEmail(env,"racer-3@example.test")).id,"racer-3");
  assert.equal(await db.deleteUser(env,"racer-0"),true);
  assert(!(await db.listAllUsers(env)).some(u=>u.id==="racer-0"),"删除后名单中不再出现");
  await db.createUser(env,{id:"racer-0",email:"racer-0@example.test",passwordHash:"x",role:"user",status:"active",createdAt:now});
  assert((await db.listAllUsers(env)).some(u=>u.id==="racer-0"),"删除后可重新加入名单");
  assert.equal(await db.hasAnyUser(env),true);
  // 名单缺失时按用户主记录重建，不能误判为「未初始化」而重新开放自举
  await store.delete("idx:users:all");
  for(const b of (await store.list({prefix:"idx:users:member:"})).blobs||[])await store.delete(b.key);
  assert.equal(await db.hasAnyUser(env),true,"成员键被清掉后仍应能从用户记录判定已初始化");
  // 旧实现丢过 id 的存量用户（有主记录、名单里没有）必须在后台列表中自愈出现
  await store.setJSON("user:orphan-user",{id:"orphan-user",email:"orphan@example.test",passwordHash:"x",role:"user",status:"active",createdAt:now});
  assert((await db.listAllUsers(env)).some(u=>u.id==="orphan-user"),"主记录存在但名单缺失的用户应出现在后台列表");

  /* ---- 并发用量：全站日汇总不能丢计数（旧实现读改写会互相覆盖） ---- */
  const stamp=now+86400,day=new Date(stamp*1000).toISOString().slice(0,10);
  const burst=Array.from({length:40},(_,n)=>({id:"burst-"+n,requestId:"burst-req-"+n,userId:uid,publicModel:"burst",providerId:"fixture-provider",status:n%2?"error":"success",httpStatus:n%2?500:200,promptTokens:3,completionTokens:2,costUsd:0.5,latencyMs:10,createdAt:stamp}));
  await Promise.all(burst.map(r=>db.addUsageRecord(env,r)));
  const daily=await db.getDailyUsage(env,day);
  assert(daily,"并发写入后日汇总必须存在");
  assert.equal(daily.requests,40,"并发写入的日汇总请求数不能丢");
  assert.equal(daily.successRequests,20,"成功数按状态统计");
  assert.equal(daily.promptTokens,120);assert.equal(daily.completionTokens,80);
  assert.equal(daily.totalCostUsd,20);assert.equal(daily.byModel.burst.requests,40);
  assert.equal(daily.byProvider["fixture-provider"].requests,40);
  await db.addUsageRecord(env,burst[0]);
  assert.equal((await db.getDailyUsage(env,day)).requests,40,"重试同一条记录不得重复累加");
  const ids=rows=>rows.map(r=>r.id).sort();
  assert.deepEqual(ids(await db.getUserUsageRecords(env,uid,day)),ids(burst),"个人并发明细完整");
  assert.deepEqual(ids((await db.getRecentUsageRecords(env)).filter(r=>r.publicModel==="burst")),ids(burst),"全站并发明细完整");

  // 同一追踪号可以对应多个实际执行，也可以被不同用户使用。
  const other={...burst[0],id:"second-execution"};
  const peer={...burst[0],id:"peer-execution",userId:owner};
  await Promise.all([other,peer,other].map(r=>db.addUsageRecord(env,r)));
  assert.equal((await db.getDailyUsage(env,day)).requests,42);
  assert.equal((await getUserSummary(env,uid,day)).requests,41);
  assert.equal((await getUserSummary(env,owner,day)).requests,1);
  assert.deepEqual(ids((await db.getRecentUsageRecords(env)).filter(r=>r.requestId===other.requestId)),ids([burst[0],other,peer]));
  assert.deepEqual(ids(await db.getUserUsageRecords(env,owner,day)),[peer.id]);
  // 旧版请求号标记恰好等于新执行 ID，也不能吞掉升级后的记录。
  const nextStamp=stamp+86400,nextDay=new Date(nextStamp*1000).toISOString().slice(0,10);
  const old={...burst[0],id:"before-upgrade",requestId:"after-upgrade",createdAt:nextStamp};
  await store.setJSON("usage:record:"+old.requestId,old);
  assert((await db.getRecentUsageRecords(env)).some(r=>r.id===old.id),"仅有原始记录的旧备份仍可读");
  await store.setJSON("usage:recent",[old]);
  await store.setJSON("usage:user:"+uid+":"+nextDay,[old]);
  const prefix="usage:summary:"+uid+":"+nextDay;
  const oldSummary={requests:1,success:1,prompt:3,completion:2,cost:0.5,byModel:{burst:{n:1,cost:0.5}}};
  await store.setJSON(prefix+":v:1",{version:1,operation:old.requestId,value:oldSummary});
  await store.setJSON(prefix+":head",{version:1});
  await store.setJSON(prefix+":op:"+old.requestId,{done:1});
  const added={...old,id:old.requestId,createdAt:nextStamp+1};
  await db.addUsageRecord(env,added);
  assert.equal((await getUserSummary(env,uid,nextDay)).requests,2);
  assert.deepEqual((await db.getUserUsageRecords(env,uid,nextDay)).map(r=>r.id),[added.id,old.id]);

  // 一条索引写入失败且随后跨天重试，仍只使用第一次执行的日期、金额和明细。
  const partial={...added,id:"repair-me",costUsd:1.25};
  let failIndex=true;
  store.setJSON=async(k,...a)=>{
    if(failIndex && k.startsWith("usage:v2:user:")){failIndex=false;throw Error("fixture index unavailable")}
    return setJSON(k,...a);
  };
  try {await assert.rejects(db.addUsageRecord(env,partial),/fixture index unavailable/)}
  finally {store.setJSON=setJSON}
  await db.addUsageRecord(env,{...partial,createdAt:nextStamp+86400,costUsd:9});
  const repaired=(await db.getUserUsageRecords(env,uid,nextDay)).filter(r=>r.id===partial.id);
  assert.deepEqual(repaired,[partial]);
  assert.equal((await getUserSummary(env,uid,nextDay)).requests,3);
  assert.equal((await db.getDailyUsage(env,nextDay)).totalCostUsd,1.75);
  assert.equal(await db.getDailyUsage(env,new Date((nextStamp+86400)*1000).toISOString().slice(0,10)),null);
  // 历史覆盖键仍可读，并与新计数合并
  const legacyDay="2025-12-31";
  await store.setJSON("usage:daily:"+legacyDay,{date:legacyDay,requests:7,successRequests:6,promptTokens:1,completionTokens:1,totalCostUsd:1,totalLatencyMs:0,byModel:{old:{requests:7,promptTokens:1,completionTokens:1,costUsd:1}},byProvider:{}});
  assert.equal((await db.getDailyUsage(env,legacyDay)).requests,7,"历史覆盖键必须继续可读");
  await db.addUsageRecord(env,{id:"legacy-add",requestId:"legacy-add-req",userId:uid,publicModel:"old",status:"success",httpStatus:200,promptTokens:1,completionTokens:1,costUsd:0,createdAt:Math.floor(new Date(legacyDay+"T12:00:00Z").getTime()/1000)});
  const merged=await db.getDailyUsage(env,legacyDay);
  assert.equal(merged.requests,8,"历史计数与新计数合并");
  assert.equal(merged.byModel.old.requests,8);
  assert.equal(await db.getDailyUsage(env,"2025-01-01"),null,"没有数据的日期返回 null");

  /* ---- 视频任务：任务数超过旧截断阈值时仍能查到最新任务 ---- */
  const videoUser="video-owner";
  for(let n=0;n<340;n++){
    await video.saveVideoTask(env,{id:"vt-"+n,userId:n%2?videoUser:"other-owner",providerId:"p",providerKeyId:"k",providerSlug:"s",baseUrl:"https://upstream.example.test",model:"m",upstreamModel:"m",upstreamTaskId:"t"+n,status:"completed",progress:100,createdAt:stamp+n});
  }
  const mine=await video.listVideoTasks(env,{userId:videoUser,limit:5});
  assert.equal(mine.length,5);
  assert(mine.every(t=>t.userId===videoUser),"按用户过滤结果必须属于该用户");
  assert.equal(mine[0].id,"vt-339","最新任务必须在列表首位（旧实现会截断掉）");
  const allTasks=await video.listVideoTasks(env,{limit:200});
  assert.equal(allTasks.length,200);
  assert.equal(allTasks[0].id,"vt-339","全量列表同样按创建时间倒序");
  assert.equal((await video.listVideoTasks(env,{userId:"other-owner",limit:3}))[0].id,"vt-338","其它用户也能看到自己的最新任务");

  // “最近 20 项”只供展示；旧待处理任务即使不在展示窗口内也必须能推进。
  const waiting={id:"old-due",model:"fixture-video",userId:uid,status:"queued",requestBody:{prompt:"fixture"},
    upstreamTaskId:"",createdAt:now-8000,updatedAt:now-4000,nextRetryAt:now-1000,retryCount:video.MAX_QUEUE_RETRIES};
  await video.saveVideoTask(env,waiting);
  await video.saveVideoTask(env,{...waiting,id:"not-due",nextRetryAt:now+3600});
  const monitorToken=await video.signVideoToken(env,"__video_monitor__");
  const originalList=store.list.bind(store);
  let videoPages=0;
  store.list=async opts=>{
    if(opts?.prefix==="kv/"+encodeURIComponent("video:task:")) {
      videoPages++;
      return originalList({...opts,limit:19});
    }
    return originalList(opts);
  };
  let heartbeat;
  try {heartbeat=await req("/api/monitor/video?token="+encodeURIComponent(monitorToken))}
  finally {store.list=originalList}
  assert(videoPages>1);
  assert.equal(heartbeat.status,200);
  const report=await heartbeat.json();
  assert(report.newly_completed.some(t=>t.id===waiting.id&&t.status==="failed"),"巡检没有跳过旧的到期任务");
  assert.equal((await video.loadVideoTask(env,"not-due")).status,"queued","未到期不重投");
  assert.equal(report.tasks.length,20,"展示页仍只返回最近任务");
  assert.equal(report.scanned,342,"巡检扫完所有分页");

  const stalled=Array.from({length:17},(_,n)=>({...waiting,id:"stalled-"+n,status:"in_progress",
    upstreamTaskId:"fixture-upstream-"+n,providerId:"missing-fixture-provider",requestBody:undefined}));
  await Promise.all(stalled.map(t=>video.saveVideoTask(env,t)));
  assert.equal((await post("/api/auth/stepup",{password:"Strong-Fixture-Password"},admin)).status,200);
  const inspect=async()=>{
    const r=await post("/api/admin/actions",{action:"video_tasks",payload:{limit:15}},admin);
    assert.equal(r.status,200);
    const {result}=await r.json();
    assert(result.progress.length<=15);
    return result.progress.map(t=>t.id);
  };
  const inspected=await inspect();
  await Promise.all(stalled.map(t=>video.saveVideoTask(env,{...t,id:"new-"+t.id,createdAt:now,updatedAt:now})));
  assert.deepEqual([...new Set([...inspected,...(await inspect())])].sort(),ids(stalled),
    "重复巡检应轮到所有可回查任务，不能被原地不动的任务占满名额");

  const order={outTradeNo:"fixture-order",amount:2,userId:uid,channel:"alipay",createdAt:now,status:"pending"};
  await kv.put("epay:order:"+order.outTradeNo,JSON.stringify(order),{expirationTtl:3600});
  await kv.put("video:task:fixture","{}",{expirationTtl:3600});await kv.put("emailcode:fixture","placeholder",{expirationTtl:60});
  const backup=await backups.buildBackup(env);assert.equal(backup.version,2);
  assert(backup.entries.some(x=>x.key.includes("epay%3Aorder")));assert(backup.entries.some(x=>x.key.includes("video%3Atask")));assert(!backup.entries.some(x=>x.key.includes("emailcode")));
  await backups.restoreBackupData(env,backup);assert(await kv.get("epay:order:"+order.outTradeNo));assert(await kv.get("video:task:fixture"));
  const key="fixture-merchant";await db.updateSettings(env,{epayPid:"1",epayKeyEnc:await secrets.encryptSecret(env,key)});
  const fields={pid:"1",trade_status:"TRADE_SUCCESS",out_trade_no:order.outTradeNo,money:"2.00",trade_no:"test-trade"};
  const url="/api/pay/epay/notify?"+new URLSearchParams({...fields,sign:money.buildEpaySign(fields,key)});
  const before=(await billing.getBalance(env,"user:"+uid)).available;
  const results=await Promise.all([req(url),req(url)]);for(const r of results)assert.equal(await r.text(),"success");
  assert.equal((await billing.getBalance(env,"user:"+uid)).available,before+2);
  await db.updateSettings(env,{oauthGithubEnabled:true,oauthGithubClientId:"fixture-client",oauthGithubSecretEnc:await secrets.encryptSecret(env,"fixture-client-secret")});
  const o=await req("/api/auth/oauth?provider=github&consent=1");assert.equal(o.status,302);
  const dest=new URL(o.headers.get("location"));assert.equal(dest.origin,"https://github.com");assert.equal(dest.searchParams.get("code_challenge_method"),"S256");
  const original=globalThis.fetch;
  try{
    globalThis.fetch=async input=>{const url=String(input);if(url==="https://github.com/login/oauth/access_token")return Response.json({access_token:"fixture"});if(url==="https://api.github.com/user/emails")return Response.json([{email:"social@example.test",primary:true,verified:true}]);throw Error("unexpected remote URL in fixture")};
    const cb=await req("/api/auth/oauth?provider=github&callback=1&code=test&state="+dest.searchParams.get("state"),{headers:{cookie:cookie(o)}});
    assert.equal(cb.status,302);assert.equal(cb.headers.get("location"),"/dashboard");assert((await db.getUserByEmail(env,"social@example.test")).emailVerifiedAt);
  }finally{globalThis.fetch=original}
  console.log("PASS EdgeOne integrity: concurrent execution logs, replay and legacy summaries, paged/fair video inspection, policy, wallets, backups, payments and OAuth");
} finally { await fs.rm(tmp,{recursive:true,force:true}); }
