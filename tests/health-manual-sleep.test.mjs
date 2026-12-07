import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './helpers/load-ts.mjs';

const accountId='20000000-0000-4000-8000-000000000000';
const profileId='30000000-0000-4000-8000-000000000000';
const otherId='40000000-0000-4000-8000-000000000000';
const entryId='50000000-0000-4000-8000-000000000000';
const scope={accountId,profileId};
const key=Buffer.alloc(32,7);
const now=Date.parse('2026-11-23T00:00:00.000Z');
const valid={operation:'create',startNs:'1795039500000000000',endNs:'1795068300000000000',asleepNs:'25200000000000'};
const pure = loadTs('src/features/health/manual-sleep-intent.ts',{'server-only':{}},{allowModules:['node:crypto']});
const config = loadTs('src/features/health/manual-sleep-config.ts',{'server-only':{}});
const dev={
  NODE_ENV:'development', OLH_SUPABASE_URL:'http://127.0.0.1:38821',
  OLH_LOCAL_SUPABASE_URL:'http://127.0.0.1:38821',
};
const localV2={
  ...dev, OLH_HEALTH_MODE:'v2',
  OLH_AUTH_SITE_URL:'http://127.0.0.1:38823',
  OLH_SLEEP_DB_URL:'postgresql://olw_manual_sleep_web:test-only@127.0.0.1:38822/postgres',
  OLH_SLEEP_INTENT_KEY:'07'.repeat(32),
};
const plain = value => JSON.parse(JSON.stringify(value));

test('health defaults to the existing development gate and explicitly switches legacy/V2 only on the pinned project',()=>{
  const {healthMode}=loadTs('src/features/health/health-mode.ts',{'server-only':{}});
  assert.equal(healthMode(dev),'legacy');
  assert.equal(healthMode({...dev,NODE_ENV:'production'}),'offline');
  assert.equal(healthMode(localV2),'v2');
  assert.equal(healthMode({...localV2,OLH_HEALTH_MODE:'legacy'}),'legacy');
  assert.equal(healthMode({...localV2,OLH_LOCAL_SUPABASE_URL:'http://127.0.0.1:38521'}),'offline');
  assert.equal(healthMode({...localV2,OLH_HEALTH_MODE:'off'}),'offline');
});

test('V2 rejects ambiguous connection targets and privileged usernames',()=>{
  assert.equal(config.manualSleepConfig(localV2).db.ssl,false);
  for(const url of [
    'postgresql://postgres:test-only@127.0.0.1:38822/postgres',
    'postgresql://olw_manual_sleep_web:test-only@127.0.0.1:38522/postgres',
    'postgresql://olw_manual_sleep_web:test-only@127.0.0.1:38822/postgres?sslmode=disable',
    'postgresql://olw_manual_sleep_web:test-only@127.0.0.1:38822/other',
  ]) assert.equal(config.manualSleepConfig({...localV2, OLH_SLEEP_DB_URL:url}),null);
});

test('V2 remains unavailable in every hosted environment, even with a matching target and TLS options',()=>{
  const ref='qwertyuiopasdfghjklz';
  const url='https://'+ref+'.supabase.co';
  const env={...localV2,NODE_ENV:'production',OLH_SUPABASE_URL:url,OLH_LOCAL_SUPABASE_URL:url,
    OLH_AUTH_SITE_URL:'https://site.example.invalid',
    OLH_SLEEP_DB_URL:'postgresql://olw_manual_sleep_web:test-only@db.'+ref+'.supabase.co:5432/postgres'};
  assert.equal(config.manualSleepConfig(env),null);
  assert.equal(config.manualSleepConfig({...env,VERCEL_ENV:'production'}),null);
  assert.equal(config.manualSleepConfig({...localV2,VERCEL_ENV:'preview'}),null);
});

test('manual input preserves nanoseconds and rejects coercions and invalid stages',()=>{
  assert.equal(pure.parseSleepChange(valid).startNs,valid.startNs);
  for(const change of [{...valid,startNs:Number(valid.startNs)}, {...valid,remNs:'30000000000000'},
    {...valid,startNs:valid.endNs},{...valid,accountId:otherId},{...valid,remNs:'0',asleepNs:null},
    {...valid,startNs:'01'}, {...valid,operation:'edit',entryId,revision:2147483648},
    {operation:'delete',entryId,revision:1,startNs:valid.startNs}]) assert.equal(pure.parseSleepChange(change),null);
  assert.equal(pure.parseSleepChange({operation:'delete',entryId,revision:1}).operation,'delete');
});

test('signed intents are scoped, expire at 168 hours, and cannot be altered or reissued by a caller',()=>{
  const token=pure.issueSleepIntent(scope,pure.parseSleepChange(valid),key,now);
  const first=pure.verifySleepIntent(token,scope,key,now).intent;
  const again=pure.verifySleepIntent(token,scope,key,now+1000).intent;
  assert.equal(first.requestId,again.requestId);
  assert.equal(first.issuedAt,again.issuedAt);
  assert.equal(first.change.startNs,valid.startNs);
  assert.equal(pure.verifySleepIntent(token,{...scope,profileId:otherId},key,now).status,403);
  assert.equal(pure.verifySleepIntent(token,{...scope,accountId:otherId},key,now).status,403);
  assert.equal(pure.verifySleepIntent(token,scope,key,now+168*3600000).status,410);
  assert.equal(pure.verifySleepIntent(token,scope,key,now-1).status,400);
  const forged=(token[0]==='a'?'b':'a')+token.slice(1);
  assert.equal(pure.verifySleepIntent(forged,scope,key,now).status,400);
  assert.equal(pure.verifySleepIntent(token,scope,Buffer.alloc(32,5),now).status,400);
});

function api({mode='v2',authenticated=true,membership=accountId,profiles=[{profile_id:profileId}],writeError}={}) {
  let dbCalls=0;
  const chain={select:()=>chain,eq:()=>chain,abortSignal:()=>chain,retry:()=>chain,
    maybeSingle:async()=>({data:membership?{user_id:membership}:null})};
  const rpc={abortSignal:()=>rpc,retry:async()=>({data:profiles})};
  const handler=loadTs('src/features/health/manual-sleep-api.ts',{
    'server-only':{},
    '@/lib/server/private-data':{privateApiContext:async()=>authenticated?{user:{id:accountId},client:{from:()=>chain,rpc:()=>rpc}}:null},
    './health-mode':{healthMode:()=>mode},
    './manual-sleep-config':{manualSleepConfig:()=>({origin:localV2.OLH_AUTH_SITE_URL,key,db:{}})},
    './manual-sleep-db':{
      readManualSleep:async()=>{dbCalls++;return{id:entryId};},
      writeManualSleep:async()=>{dbCalls++;if(writeError)throw writeError;return{entry_id:entryId};},
    },
  },{allowModules:['node:crypto']});
  function call(body, {origin=localV2.OLH_AUTH_SITE_URL,site='same-origin',id=profileId}={}) {
    const req=new Request(localV2.OLH_AUTH_SITE_URL+'/api/health/manual?entry='+entryId, body===undefined?undefined:{
      method:'POST',headers:{'content-type':'application/json',origin,'sec-fetch-site':site},
      body:JSON.stringify(body),
    });
    return handler.handleManualSleep(req,id);
  }
  return {call,dbCalls:()=>dbCalls};
}

test('API rejects anonymous, cross-origin, missing membership, foreign scope and legacy mode before SQL',async()=>{
  const attempts=[
    [api({authenticated:false}),{},401], [api({membership:null}),{},403], [api({profiles:[]}),{},403],
    [api(),{origin:'https://other.example.invalid'},403], [api(),{site:'same-site'},403],
    [api({mode:'legacy'}),{},404], [api(),{id:otherId},403],
  ];
  for(const [instance,options,status] of attempts) {
    const res=await instance.call({action:'prepare',change:valid},options);
    assert.equal(res.status,status);
    assert.match(res.headers.get('cache-control'),/no-store/);
    assert.equal(instance.dbCalls(),0);
  }
});

test('API prepares without writing, commits only signed changes, and strips database details',async()=>{
  const instance=api({writeError:{code:'PT409',message:'private SQL details'}});
  const prepared=await instance.call({action:'prepare',change:valid});
  assert.equal(prepared.status,200);
  assert.equal(instance.dbCalls(),0);
  const {intent}=await prepared.json();
  assert.equal((await instance.call({action:'commit',intent,accountId:otherId})).status,400);
  const result=await instance.call({action:'commit',intent});
  assert.equal(result.status,409);
  assert.equal(instance.dbCalls(),1);
  assert.doesNotMatch(await result.text(),/private SQL details/);
});

test('bounded request parsing rejects oversize and valid auth is required even for detail',async()=>{
  const instance=api();
  assert.equal((await instance.call({action:'commit',intent:'x'.repeat(5000)})).status,413);
  assert.equal(instance.dbCalls(),0);
  assert.equal((await api({authenticated:false}).call(undefined)).status,401);
  assert.equal((await instance.call(undefined)).status,200);
});

function database({validRole=true,fail=false}={}){
  const queries=[];
  class Client{
    async connect(){queries.push(['connect']);}
    async query(sql,parameters){
      queries.push([sql,parameters]);
      if(sql.includes('pg_catalog.pg_roles'))return{rows:[{valid:validRole}]};
      if(sql.includes('mutate_manual_sleep_entry')&&fail)throw new Error('test');
      return{rows:[{entry_id:entryId}]};
    }
    async end(){queries.push(['end']);}
  }
  return {db:loadTs('src/features/health/manual-sleep-db.ts',{'server-only':{},pg:{Client}}),queries};
}

test('dedicated SQL role, binding, mutation and commit run on one scoped connection',async()=>{
  const {db,queries}=database();
  const change=pure.parseSleepChange(valid);
  await db.writeManualSleep({user:'olw_manual_sleep_web'},{...scope,version:2,requestId:entryId,issuedAt:new Date(now).toISOString(),change});
  assert.equal(queries[1][0],'begin isolation level read committed');
  assert.equal(queries[3][0],'set local role health_manual_sleep_api');
  assert.deepEqual(plain(queries[5][1]),[accountId,profileId]);
  assert.equal(queries[6][1][0],profileId);
  assert.equal(queries[6][1][6],change.startNs);
  assert.equal(queries[7][0],'commit');
  assert.equal(queries[8][0],'end');
});

test('a role mismatch or failed statement rolls back before the connection closes',async()=>{
  for(const option of [{validRole:false},{fail:true}]){
    const {db,queries}=database(option);
    const change=pure.parseSleepChange(valid);
    await assert.rejects(db.writeManualSleep({user:'olw_manual_sleep_web'},{...scope,version:2,requestId:entryId,issuedAt:new Date(now).toISOString(),change}));
    assert.deepEqual(queries.slice(-2).map(query=>query[0]),['rollback','end']);
    if(option.validRole===false)assert.ok(queries.every(query=>!query[0].includes('set local role')));
  }
});
