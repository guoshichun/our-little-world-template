import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServerClient } from "@supabase/ssr";
import sharp from "sharp";
import { emailProof } from "./stage29-mail.mjs";

const docker = process.env.OLH_STAGE29_DOCKER ?? "docker";

function storageCatalog(id, stage, apiPort) {
  assert.match(id, /^[a-f0-9-]{36}$/);
  const project = `olh_stage${stage}_local`;
  const db = `supabase_db_${project}`;
  const call = args => execFileSync(docker, ["--context","desktop-linux",...args], {
    encoding:"utf8",stdio:["ignore","pipe","pipe"],
  }).trim();
  assert.equal(call(["inspect","--format",'{{index .Config.Labels "com.supabase.cli.project"}}|{{json .HostConfig.PortBindings}}',db]),
    `${project}|{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"${apiPort + 1}"}]}`);
  const verdict = call(["exec",db,"psql","-XqAt","-U","postgres","-d","postgres","-c",
    `select bucket.public, file.object_key, attachment.relrowsecurity, attachment.relforcerowsecurity
     from public.health_attachments file join storage.buckets bucket on bucket.id=file.bucket
     join pg_class attachment on attachment.oid='public.health_attachments'::regclass where file.id='${id}'`]);
  const [isPublic, objectKey, rls, forced] = verdict.split("|");
  assert.deepEqual([isPublic,rls,forced],["f","t","t"],"private bucket and forced attachment RLS");
  assert.ok(/^[0-9a-f]{32}\/[0-9a-f]{32}$/.test(objectKey));
  return objectKey;
}

async function actor(page, site, api) {
  const { cookies } = await page.call("Network.getCookies",{urls:[site]});
  const client = createServerClient(api,process.env.OLH_SUPABASE_PUBLISHABLE_KEY,{
    cookieOptions:{name:"olh-auth-token"},
    cookies:{getAll:() => cookies.map(({name,value}) => ({name,value})),setAll:() => {}},
  });
  const {data,error} = await client.auth.getUser();
  assert.ok(data?.user && !error,"real browser account session");
  return {client,id:data.user.id};
}

async function attach(page, name, bytes) {
  await page.js(`(() => {
    const input = document.querySelector("article input[type=file]");
    const file = new File([Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}),x=>x.charCodeAt(0))],
      ${JSON.stringify(name)}, {type:"image/png"});
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files=transfer.files;
    input.form.requestSubmit();
  })()`);
}

export async function productFlow({stage,tab,site,aEmail,bEmail,password,signup,login,submit,text,textWait,pathWait,eventually,results,
  evidenceLabel = `stage${stage}`, verifyDownload}) {
  assert.ok(process.env.OLH_SUPABASE_PUBLISHABLE_KEY,"fixture publishable key");
  const apiPort = ({32: 39951, 33: 39961, 34: 39981})[stage];
  const api = `http://127.0.0.1:${apiPort}`;
  const a = await tab(1280,900);
  const b = await tab(390,844);
  await a.go("/sleep");
  await pathWait(a,"/login");
  await signup(a,aEmail);
  await signup(b,bEmail);
  await textWait(a,"健康总览");
  await textWait(b,"还没有健康记录");
  for (const [page,name] of [[a,"合成档案 A"],[b,"合成档案 B"]]) {
    await page.go("/profile");
    await submit(page,"更新档案",{displayName:name});
    await textWait(page,name);
  }
  results.push("Two confirmed local accounts register and log in. Anonymous sleep access redirects.");

  await a.go("/pairing");
  await submit(a,"创建 24 小时邀请码",{email:bEmail});
  const invitation = await eventually(() => a.js('document.querySelector(".invitation-code")?.value'),"invitation unavailable");
  assert.ok(/^[0-9a-f]{64}$/.test(invitation),"valid invitation shape");
  await a.go("/");
  await textWait(a,"等待对方接受");
  await b.go("/pairing");
  await submit(b,"接受邀请",{code:invitation});
  await textWait(b,"已配对");
  await a.go("/");
  await textWait(a,"已配对");
  await textWait(a,"合成档案 A");
  assert.equal(await text(a,"合成档案 B"),false);
  results.push("Invitation state and active pairing are reflected on the landing page.");

  const sleepTitle = "合成睡眠 · 跨午夜";
  const fileName = "合成睡眠附件.png";
  const date = "2026-11-25";
  const history = `/sleep?period=week&date=${date}`;
  await eventually(() => a.js('!!document.querySelector("a.home-action")'),"home sleep entry unavailable");
  await a.js('document.querySelector("a.home-action").click()');
  await pathWait(a,"/sleep");
  await eventually(() => a.js('document.querySelector("#add-sleep")?.open === true'),"home sleep entry did not open the form");
  await submit(a,"保存手动睡眠",{title:sleepTitle,zone:"Asia/Shanghai",
    start:"2026-11-24T23:00",end:"2026-11-25T07:00",category:"night",asleep:"450",notes:"合成验收记录"});
  await textWait(a,"睡眠记录已保存");
  await a.go(history);
  await textWait(a,sleepTitle);
  await textWait(a,"这些天的日均睡眠");
  await textWait(a,"7 小时 30 分钟");
  assert.equal(await a.js('document.querySelector(".sleep-chart")?.children.length'),7);
  await b.go(history);
  await textWait(b,"所选日期没有详细睡眠记录");

  await eventually(() => a.js('!!Object.keys(document.querySelector("article .attachment-upload") ?? {}).find(key=>key.startsWith("__reactFiber$"))'),
    "upload form unavailable");
  await attach(a,"无效合成文件.png",Buffer.from("invalid test fixture"));
  await textWait(a,"文件内容与类型不符或无法完整解码");
  await a.js(`(() => {
    window.__olhProgressSeen=false;
    const observer=new MutationObserver(() => {
      if (document.querySelector(".attachment-progress progress")) {window.__olhProgressSeen=true;observer.disconnect();}
    });
    observer.observe(document.body,{childList:true,subtree:true});
  })()`);
  const image = await sharp({create:{width:96,height:72,channels:3,background:"#607467"}}).png().toBuffer();
  await attach(a,fileName,image);
  await textWait(a,fileName);
  assert.equal(await a.js("window.__olhProgressSeen"),true);
  results.push("Private overnight sleep persists with usable weekly stats. Upload shows progress and server validation errors.");

  const owner = await actor(a,site,api);
  const recipient = await actor(b,site,api);
  const parent = await owner.client.from("health_records").select("id").eq("owner_user_id",owner.id).eq("title",sleepTitle).single();
  assert.ok(parent.data?.id && !parent.error,"owner's saved sleep");
  const recordId = parent.data.id;
  const stored = await owner.client.from("health_attachments").select("id").eq("record_id",recordId).single();
  assert.ok(stored.data?.id && !stored.error,"owner's saved attachment");
  const id = stored.data.id;
  const objectKey = storageCatalog(id,stage,apiPort);
  await submit(a,"只分享这条记录");
  await textWait(a,"已授权给配对方");
  await b.go(history);
  await textWait(b,sleepTitle);
  await textWait(b,"配对方授权 · 只读");
  const ticketUrl = `/api/health/attachments/${id}/access?use=preview`;
  const content = `/api/health/attachments/${id}/content?use=preview`;
  const modification = await recipient.client.rpc("olh_save_sleep",{p_id:recordId,p_version:1,p_local_start:null,p_local_end:null,
    p_start_fold:"",p_end_fold:"",p_zone:null,p_category:"night",p_asleep_minutes:null,p_title:"拒绝修改",p_notes:""});
  const deletion = await recipient.client.rpc("olh_remove_record",{p_record:recordId});
  assert.equal(modification.status,404);
  assert.equal(deletion.status,404);
  assert.equal(await b.js(`fetch("/api/health/attachments/${id}",{method:"DELETE"}).then(r=>r.status)`),404);
  await submit(b,"预览");
  await eventually(() => b.js('document.querySelector(".attachment-preview img")?.naturalWidth === 96'),"shared image did not decode");
  const savedLength = await b.js(`(async () => {
    const access = await fetch(${JSON.stringify(ticketUrl.replace("use=preview","use=download"))},{method:"POST"});
    if (!access.ok) return 0;
    const {ticket} = await access.json();
    const saved = await fetch(${JSON.stringify(content.replace("use=preview","use=download"))},{headers:{"X-OLH-Attachment-Ticket":ticket}});
    return saved.ok ? (await saved.arrayBuffer()).byteLength : 0;
  })()`);
  assert.equal(savedLength,image.byteLength,"shared download returns the uploaded attachment");
  if (verifyDownload) await verifyDownload(b, fileName, image);
  assert.equal(await text(b,"编辑睡眠记录"),false);
  assert.equal(await text(b,"上传附件"),false);
  assert.equal(await b.js(`fetch(${JSON.stringify(ticketUrl)},{method:"POST"}).then(async r=>{
    if(r.ok) window.__qaTicket=(await r.json()).ticket;
    return r.status;
  })`),200);
  const recipientToken = (await recipient.client.auth.getSession()).data.session.access_token;
  const native = await fetch(`${api}/storage/v1/object/authenticated/olh-private-attachments/${objectKey}`, {
    redirect:"error",headers:{apikey:process.env.OLH_SUPABASE_PUBLISHABLE_KEY,Authorization:`Bearer ${recipientToken}`},
  });
  assert.ok([400,403,404].includes(native.status),"ordinary recipient is denied native Storage");
  results.push("B views and previews the shared entry. Record update/delete, attachment delete and direct Storage are denied.");

  const evidence = process.env.OLH_CHROME_EVIDENCE_DIR;
  if (evidence) {
    await a.go("/");
    await textWait(a,sleepTitle);
    await textWait(a,"1 个可访问文件");
    const {data:desktop} = await a.call("Page.captureScreenshot",{format:"png"});
    await writeFile(join(evidence,`${evidenceLabel}-desktop.png`),Buffer.from(desktop,"base64"));
    await b.js('document.querySelector(".attachment-panel").scrollIntoView({block:"center"})');
    assert.equal(await b.js("document.documentElement.scrollWidth <= window.innerWidth"),true);
    const {data:mobile} = await b.call("Page.captureScreenshot",{format:"png"});
    await writeFile(join(evidence,`${evidenceLabel}-mobile.png`),Buffer.from(mobile,"base64"));
    const recent = await a.js('document.querySelector(".home-recent li a").getAttribute("href")');
    await a.go(recent);
    await textWait(a,"记录详情");
    await textWait(a,fileName);
    await a.go(history);
  }
  await submit(a,"撤销这条授权");
  await textWait(a,"仅本人");
  assert.equal(await b.js(`fetch(${JSON.stringify(content)},{headers:{"X-OLH-Attachment-Ticket":window.__qaTicket}}).then(r=>r.status)`),404);
  await b.go(history);
  await textWait(b,"所选日期没有详细睡眠记录");
  results.push("Revocation denies an already issued proxy ticket and removes the entry from B's history.");

  for (const page of [a,b]) {
    await submit(page,"退出登录");
    await pathWait(page,"/login");
    await page.go("/");
    await pathWait(page,"/login");
  }
  await login(a,aEmail);
  await login(b,bEmail);
  await textWait(a,sleepTitle);
  await textWait(a,"1 个可访问文件");
  await textWait(b,"还没有健康记录");
  assert.equal(await text(b,sleepTitle),false);
  await a.go("/profile#attachments");
  await textWait(a,fileName);
  results.push("Both accounts log out and back in. Owner record and attachment persist; B remains isolated.");

  await submit(b,"退出登录");
  await pathWait(b,"/login");
  await b.go("/auth/recovery");
  await submit(b,"发送重设邮件",{email:bEmail});
  await textWait(b,"你会收到一封邮件");
  await b.go("/auth/confirm?type=recovery&token_hash=" + await emailProof(bEmail,"recovery",stage));
  await pathWait(b,"/auth/set-password");
  const newPassword = password + "X";
  await submit(b,"设置密码",{password:newPassword,confirmation:newPassword});
  await textWait(b,"密码已设置");
  await login(b,bEmail,newPassword);
  await textWait(b,"合成档案 B");
  results.push("Recovery message is delivered locally and the new password keeps B's profile.");
  if (stage === 33) {
    const { verifyAttachmentRestore } = await import("./stage33-attachment-restore.mjs");
    results.push(await verifyAttachmentRestore({
      owner: { id: owner.id, email: aEmail, password },
      recipient: { id: recipient.id, email: bEmail, password: newPassword },
      id, recordId, objectKey, image,
    }));
  }
}
