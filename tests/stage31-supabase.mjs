import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createServerClient } from "@supabase/ssr";
import { emailProof } from "./helpers/stage29-mail.mjs";
import { syntheticPdf } from "./helpers/stage30-files.mjs";
import { importLegacySleep } from "../scripts/import-legacy-sleep.mjs";

const api = "http://127.0.0.1:39941";
const site = "http://127.0.0.1:39943";
const project = "our_little_health_local";
const key = process.env.OLH_SUPABASE_PUBLISHABLE_KEY;
const docker = process.env.OLH_STAGE29_DOCKER ?? "docker";
const nonce = randomBytes(5).toString("hex");
const password = randomBytes(25).toString("base64url") + "!2x";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const outcomes = [];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function dockerCall(args, input) {
  return execFileSync(docker, ["--context", "desktop-linux", ...args], {
    encoding:"utf8", input, stdio:[input === undefined ? "ignore" : "pipe","pipe","pipe"],
  }).trim();
}
function sql(text, database = "postgres") {
  return dockerCall(["exec","-i",`supabase_db_${project}`,"psql","-XqAt","-v","ON_ERROR_STOP=1","-U","postgres","-d",database], text);
}
function checkContainer(service, internal, port) {
  const data = dockerCall(["inspect","--format",'{{index .Config.Labels "com.supabase.cli.project"}}|{{json .HostConfig.PortBindings}}',`supabase_${service}_${project}`]);
  const [label, bindings] = data.split("|");
  assert.equal(label,project);
  if (port) assert.deepEqual(JSON.parse(bindings)[internal],[{HostIp:"127.0.0.1",HostPort:port}]);
}
function pass(test, details = {}) { outcomes.push({test,status:"PASS",...details}); }

async function user(label) {
  const email = `s31-${nonce}-${label}@example.com`;
  const cookies = new Map();
  const client = createServerClient(api,key,{cookieOptions:{name:"olh-auth-token"},cookies:{
    getAll:() => [...cookies].map(([name,value]) => ({name,value})),
    setAll:values => { for (const {name,value} of values) cookies.set(name,value); },
  }});
  assert.equal((await client.auth.signUp({email,password})).error,null,"fixture signup");
  const confirmed = await client.auth.verifyOtp({type:"signup",token_hash:await emailProof(email,"signup",31)});
  assert.equal(confirmed.error,null,"fixture confirmation");
  const login = await client.auth.signInWithPassword({email,password});
  assert.equal(login.error,null,"fixture login");
  assert.ok(uuid.test(login.data.user.id));
  return {client,email,id:login.data.user.id,cookie:() => [...cookies].filter(([,value]) => value).map(([n,v]) => n+"="+v).join("; ")};
}

async function rpc(actor,name,input,status = 200) {
  const answer = await actor.client.rpc(name,input);
  assert.equal(answer.status,status,`${name} ${answer.error?.code ?? ""}`);
  return answer.data;
}
const manual = { p_id:null,p_version:null,p_local_start:"2026-03-07T23:00",p_local_end:"2026-03-08T07:00",
  p_start_fold:"",p_end_fold:"",p_zone:"America/New_York",p_category:"night",p_asleep_minutes:420,
  p_title:"Synthetic spring sleep",p_notes:"QA fixture" };
const detail = async (actor,id) => {
  const found = await actor.client.from("sleep_details").select("*").eq("record_id",id).maybeSingle();
  assert.equal(found.error,null);
  return found.data;
};
const enroll = async (a,b) => rpc(b,"olh_respond_invitation",{
  p_code:await rpc(a,"olh_create_invitation",{p_email:b.email}),p_accept:true,
});

function app(path,actor,init = {}) {
  return fetch(site+"/api/health"+path,{redirect:"error", cache:"no-store",signal:AbortSignal.timeout(24000),...init,
    headers:{Origin:site,Cookie:actor.cookie(),...init.headers}});
}
async function attachmentTicket(actor,id) {
  const response = await app(`/attachments/${id}/access?use=preview`,actor,{method:"POST"});
  assert.equal(response.status,200);
  return (await response.json()).ticket;
}
function readAttachment(actor,id,ticket) {
  return app(`/attachments/${id}/content?use=preview`,actor,{headers:{"X-OLH-Attachment-Ticket":ticket}});
}
const nsec = (date,fraction) => (BigInt(Date.parse(date))*1000000n+BigInt(fraction)).toString();

async function syntheticExport(dir,a,b) {
  const db = `olh_s31_src_${nonce}`;
  const account = randomUUID(), profileA = randomUUID(), profileB = randomUUID();
  const model = randomUUID(), ignored = randomUUID(), manualId = randomUUID(), removedId = randomUUID();
  try {
    sql(`create database ${db}`);
    sql(`
      create schema health_private;
      create table health_private.health_profiles(account_user_id uuid,profile_id uuid,lifecycle_state text,data_epoch bigint,report_timezone text);
      create table health_private.sleep_records(id uuid, account_user_id uuid,profile_id uuid, start_ns numeric(30,0),end_ns numeric(30,0),
        wake_date date,report_timezone text,record_key text,model_version text,input_epoch bigint,is_current boolean,totals_ns jsonb,
        rem_status text,quality_flags text[],computed_at timestamptz,created_at timestamptz,updated_at timestamptz);
      create table health_private.manual_sleep_entries(id uuid, account_user_id uuid,profile_id uuid,start_ns numeric(30,0),end_ns numeric(30,0),
        wake_date date,report_timezone text,asleep_ns numeric(30,0),rem_ns numeric(30,0),deep_ns numeric(30,0),core_ns numeric(30,0),
        revision integer,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
      insert into health_private.health_profiles values
        ('${account}','${profileA}','active',8,'America/New_York'),('${account}','${profileB}','active',0,'Asia/Shanghai');
      insert into health_private.sleep_records values
        ('${model}','${account}','${profileA}',${nsec("2025-11-02T05:15:00Z",123)},${nsec("2025-11-02T07:15:00Z",456)},'2025-11-02','America/New_York',
         'synthetic-main','synthetic-approved',8,true,'{"core":"3600000000000","deep":"900000000000","rem":"900000000000","awake":"0","unknown":"0","conflict":"0","unrecorded":"0","inBed":"7200000000333","asleep":"5400000000000"}',
         'partial',ARRAY['fixture_quality'],'2025-11-03T01:00:00Z','2025-11-03T01:00:00.123456Z','2025-11-03T01:00:00.123456Z'),
        ('${ignored}','${account}','${profileA}',${nsec("2025-11-02T05:15:00Z",123)},${nsec("2025-11-02T07:15:00Z",456)},'2025-11-02','America/New_York',
         'synthetic-main','synthetic-old',7,false,'{}','missing',ARRAY[]::text[],'2025-11-03T01:00:00Z','2025-11-03T01:00:00Z','2025-11-03T01:00:00Z');
      insert into health_private.manual_sleep_entries values
        ('${manualId}','${account}','${profileB}',${nsec("2026-01-11T15:30:00Z",789)},${nsec("2026-01-11T22:30:00Z",999)},'2026-01-12','Asia/Shanghai',
          21600000000000,null,null,null,1,'2026-01-12T01:00:00Z','2026-01-12T01:00:00Z',null),
        ('${removedId}','${account}','${profileB}',${nsec("2026-01-12T15:30:00Z",0)},${nsec("2026-01-12T22:30:00Z",0)},'2026-01-13','Asia/Shanghai',
          null,null,null,null,2,'2026-01-13T01:00:00Z','2026-01-13T02:00:00Z','2026-01-13T02:00:00Z');
    `,db);
    const exporter = await readFile(new URL("../supabase/tools/export-legacy-sleep.sql",import.meta.url),"utf8");
    const source = JSON.parse(sql(exporter,db));
    const mapping = [{account_user_id:account,profile_id:profileA,target_user_id:a.id,model_version:"synthetic-approved"},
      {account_user_id:account,profile_id:profileB,target_user_id:b.id}];
    const sourcePath = join(dir,"synthetic-source.json");
    const mappingPath = join(dir,"synthetic-mapping.json");
    const fixture = async (data, entries = mapping) => {
      const buffer = Buffer.from(JSON.stringify(data));
      await writeFile(sourcePath,buffer);
      await writeFile(mappingPath,JSON.stringify({source_sha256:sha(buffer),profiles:entries}));
      return {sourcePath,mappingPath};
    };
    assert.deepEqual([source.profiles.length,source.rows.length],[2,4]);
    sql("drop table health_private.manual_sleep_entries",db);
    const beforeV2 = JSON.parse(sql(exporter,db));
    assert.deepEqual(beforeV2.rows.map(row => row.kind),["legacy_model","legacy_model"]);
    const { sourcePath: readPath, mappingPath: mapPath } = await fixture(source);
    const options = {sourcePath:readPath,mappingPath:mapPath};
    const dry = await importLegacySleep(options);
    assert.deepEqual([dry.status,dry.validated,dry.imported,dry.skipped,dry.failed],["DRY_RUN",2,0,2,0]);
    assert.equal(sql(`select count(*) from olh_private.sleep_import_items where source_id in ('${model}','${manualId}')`),"0");
    const applied = await importLegacySleep({...options,apply:true});
    const repeat = await importLegacySleep({...options,apply:true});
    assert.deepEqual([applied.status,applied.imported,applied.skipped,repeat.imported,repeat.skipped],["COMMITTED",2,2,0,4]);
    assert.ok(applied.events.some(event => event.reason === "source_soft_deleted"));
    pass("Legacy schema SQL export, mapped dry run, real import and exact replay", {first:applied,repeat});

    const modelTarget = sql(`select target_record from olh_private.sleep_import_items where source_id='${model}'`);
    const manualTarget = sql(`select target_record from olh_private.sleep_import_items where source_id='${manualId}'`);
    const observed = await detail(a,modelTarget);
    const entered = await detail(b,manualTarget);
    assert.deepEqual([observed.owner_user_id,observed.start_ns,observed.end_ns,observed.report_timezone,observed.rem_status,observed.source],
      [a.id,nsec("2025-11-02T05:15:00Z",123),nsec("2025-11-02T07:15:00Z",456),"America/New_York","partial","legacy_model"]);
    assert.deepEqual([entered.owner_user_id,entered.end_ns,entered.wake_date,entered.source],
      [b.id,nsec("2026-01-11T22:30:00Z",999),"2026-01-12","legacy_manual"]);
    assert.equal(await detail(b,modelTarget),null);
    assert.equal(await detail(a,manualTarget),null);
    assert.equal(sql(`select (source_snapshot->>'created_at')::timestamptz=r.created_at
      from olh_private.sleep_import_items m join public.health_records r on r.id=m.target_record where m.source_id='${model}'`),"t");
    await rpc(a,"olh_save_sleep",{...manual,p_id:modelTarget,p_version:1,p_title:"Edited historical notes",p_category:"nap"});
    const edited = await detail(a,modelTarget);
    assert.deepEqual([edited.start_ns,edited.end_ns,edited.source,edited.category],[observed.start_ns,observed.end_ns,"legacy_model","nap"]);
    pass("Nanosecond instants, original time zone and provenance preserved across distinct owner mapping");

    const valid = {...source.rows.find(row => row.id === manualId),id:randomUUID()};
    const invalid = {...valid,id:randomUUID(),end_ns:"0"};
    const rollbackInput = await fixture({...source,rows:[valid,invalid]});
    const failed = await importLegacySleep({...rollbackInput,apply:true});
    assert.deepEqual([failed.status,failed.validated,failed.failed,failed.imported],["ROLLED_BACK",1,1,0]);
    assert.equal(sql(`select count(*) from olh_private.sleep_import_items where source_id='${valid.id}'`),"0");
    const conflict = await fixture(source,mapping.map((item,index) => ({...item,target_user_id:index ? a.id : b.id})));
    const rejected = await importLegacySleep({...conflict,apply:true});
    assert.deepEqual([rejected.status,rejected.imported,rejected.failed],["ROLLED_BACK",0,2]);
    const revisedModel = {...source.rows.find(row => row.id === model),id:randomUUID(),model_version:"synthetic-new-version"};
    const regenerated = await fixture({...source,rows:[revisedModel]},[
      {...mapping[0],model_version:"synthetic-new-version"},mapping[1],
    ]);
    const duplicateEpisode = await importLegacySleep({...regenerated,apply:true});
    assert.deepEqual([duplicateEpisode.status,duplicateEpisode.imported,duplicateEpisode.failed],["ROLLED_BACK",0,1]);
    assert.equal(duplicateEpisode.events[0].reason,"23505");
    await writeFile(mapPath,JSON.stringify({source_sha256:"0".repeat(64),profiles:mapping}));
    await assert.rejects(importLegacySleep(options),/SHA-256 mismatch/);
    pass("Bad row rolls back batch, changed ownership and regenerated episodes cannot duplicate data, export digest enforced");
  } finally { sql(`drop database if exists ${db}`); }
}

async function run() {
  assert.ok(key);
  checkContainer("db","5432/tcp","39942");
  checkContainer("kong","8000/tcp","39941");
  checkContainer("storage");
  assert.equal(sql("select relrowsecurity and relforcerowsecurity from pg_class where oid='public.sleep_details'::regclass"),"t");
  assert.equal(sql("select has_function_privilege('authenticated','olh_private.import_sleep(uuid,jsonb)','EXECUTE') or has_table_privilege('olh_stage31_import','public.health_records','SELECT')"),"f");
  const anonymous = await fetch(api+"/rest/v1/sleep_details?select=record_id", { headers:{apikey:key} });
  assert.equal(anonymous.status,401);
  const a = await user("a"), b = await user("b"), c = await user("c"), d = await user("d");
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp,"olh-stage31-"));
  try { await syntheticExport(dir,a,b); }
  finally {
    const resolved = await realpath(dir);
    if (dirname(resolved) === temp && resolved.startsWith(join(temp,"olh-stage31-"))) await rm(resolved,{recursive:true,force:true,maxRetries:3});
  }
  const id = await rpc(a,"olh_save_sleep",manual);
  assert.ok(uuid.test(id));
  const entry = await detail(a,id);
  assert.deepEqual([entry.wake_date,(BigInt(entry.end_ns)-BigInt(entry.start_ns)).toString(),entry.asleep_ns,entry.source],
    ["2026-03-08","25200000000000","25200000000000","manual"]);
  await rpc(a,"olh_save_sleep",{...manual,p_local_end:"2026-03-08T02:30",p_asleep_minutes:null},422);
  const fold = {...manual,p_local_start:"2026-11-01T01:30",p_local_end:"2026-11-01T01:30",p_asleep_minutes:null};
  await rpc(a,"olh_save_sleep",fold,409);
  const folded = await detail(a,await rpc(a,"olh_save_sleep",{...fold,p_start_fold:"earlier",p_end_fold:"later"}));
  assert.deepEqual([(BigInt(folded.end_ns)-BigInt(folded.start_ns)).toString(),folded.asleep_ns],["3600000000000",null]);
  const lordHowe = await detail(a,await rpc(a,"olh_save_sleep",{...fold,p_zone:"Australia/Lord_Howe",
    p_local_start:"2026-04-05T01:45",p_local_end:"2026-04-05T01:45",p_start_fold:"earlier",p_end_fold:"later"}));
  assert.equal((BigInt(lordHowe.end_ns)-BigInt(lordHowe.start_ns)).toString(),"1800000000000");
  assert.equal(await detail(b,id),null);
  pass("Real SQL handles spring gap, fold, half-hour DST, midnight and unknown total", { gap:422,fold:409,anonymous:401 });

  const aCount = sql(`select count(*) from public.health_records where owner_user_id='${a.id}'`);
  await rpc(a,"olh_save_sleep",{...manual,p_category:"invalid"},400);
  assert.equal(sql(`select count(*) from public.health_records where owner_user_id='${a.id}'`),aCount);
  await rpc(a,"olh_save_record",{p_id:id,p_kind:"note",p_title:"wrong writer",p_notes:"",p_recorded_on:"2026-03-08"},409);
  await rpc(a,"olh_save_sleep",{...manual,p_id:id,p_version:1,p_local_end:"2026-03-08T08:00",p_asleep_minutes:480});
  await rpc(a,"olh_save_sleep",{...manual,p_id:id,p_version:1},412);
  assert.equal((await detail(a,id)).asleep_ns,"28800000000000");
  pass("Atomic base/detail creation, only structured editor writes, stale edits rejected");

  await enroll(a,b);
  await enroll(c,d);
  const fileBytes = syntheticPdf();
  const upload = await app(`/records/${id}/attachments`,a,{method:"POST",body:fileBytes,headers:{"Content-Type":"application/pdf","X-OLH-File-Name":"synthetic-sleep.pdf"}});
  assert.equal(upload.status,201,"attachment upload to structured sleep");
  const file = (await upload.json()).id;
  assert.ok(uuid.test(file));
  assert.equal((await app(`/attachments/${file}/access?use=preview`,b,{method:"POST"})).status,404);
  assert.equal(await detail(b,id),null);
  const grant = await rpc(a,"olh_share_record",{p_record:id});
  assert.equal((await detail(b,id)).record_id,id);
  assert.equal(await detail(c,id),null);
  const ticket = await attachmentTicket(b,file);
  const preview = await readAttachment(b,file,ticket);
  assert.equal(preview.status,200);
  assert.equal(sha(Buffer.from(await preview.arrayBuffer())),sha(fileBytes));
  await rpc(b,"olh_save_sleep",{...manual,p_id:id,p_version:2},404);
  await rpc(b,"olh_remove_record",{p_record:id},404);
  await rpc(a,"olh_revoke_share",{p_grant:grant},204);
  assert.equal(await detail(b,id),null);
  assert.equal((await readAttachment(b,file,ticket)).status,404);
  pass("A through G: own record, private B, exact grant, no B writes, revoke, other pair and proxy attachment inherited");

  const objectKey = sql(`select object_key from public.health_attachments where id='${file}'`);
  assert.ok(/^[0-9a-f]{32}\/[0-9a-f]{32}$/.test(objectKey));
  sql(`create function olh_private.qa31_delete_error() returns trigger language plpgsql set search_path=pg_catalog
   as $body$ begin if new.id='${id}' and new.deleted_at is not null then raise exception 'Synthetic rollback'; end if; return new; end $body$;
   create trigger zz_qa31_delete_error after update of deleted_at on public.health_records for each row execute function olh_private.qa31_delete_error();`);
  try {
    await rpc(a,"olh_remove_record",{p_record:id},400);
    assert.equal(sql(`select status from public.health_attachments where id='${file}'`),"ready");
    assert.ok(await detail(a,id));
    assert.equal((await readAttachment(a,file,await attachmentTicket(a,file))).status,200);
  } finally { sql("drop trigger zz_qa31_delete_error on public.health_records; drop function olh_private.qa31_delete_error()"); }
  const oldTicket = await attachmentTicket(a,file);
  await rpc(a,"olh_remove_record",{p_record:id},204);
  assert.equal(await detail(a,id),null);
  assert.equal((await readAttachment(a,file,oldTicket)).status,404);
  assert.equal((await app("/attachments/reconcile",a,{method:"POST"})).status,204);
  assert.equal(sql(`select status from public.health_attachments where id='${file}'`),"deleted");
  assert.equal(sql(`select count(*) from storage.objects where bucket_id='olh-private-attachments' and name='${objectKey}'`),"0");
  pass("Failed parent deletion rolls back metadata and leaves bytes; success hides and cleans actual object");
}

try {
  await run();
  console.log(JSON.stringify({status:"PASS",checks:outcomes.length,db:sql("show server_version"),outcomes},null,2));
} catch(error) {
  console.error(JSON.stringify({status:"FAIL",completed:outcomes,reason:error.message},null,2));
  process.exitCode = 1;
}
