import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import {createServerClient} from '@supabase/ssr';
const require=createRequire(import.meta.url),{NextRequest,NextResponse}=require('next/server');
const owner='11111111-1111-4111-8111-111111111111',now=Math.floor(Date.now()/1000);
const user={id:owner,aud:'authenticated',role:'authenticated',email:'fixture@example.invalid',app_metadata:{provider:'email'},user_metadata:{},identities:[],created_at:'2026-01-01T00:00:00Z'};
const jwt=exp=>[Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'),Buffer.from(JSON.stringify({sub:owner,aud:'authenticated',role:'authenticated',iss:'https://fixture.supabase.co/auth/v1',iat:exp-3600,exp})).toString('base64url'),'fixture-signature-not-real'].join('.');
const oldToken=jwt(now-120),freshToken=jwt(now+3600),key='olh-auth-token';
const encoded='base64-'+Buffer.from(JSON.stringify({access_token:oldToken,refresh_token:'fixture-old-refresh',token_type:'bearer',expires_in:3600,expires_at:now-120,user})).toString('base64url');
function request(value=encoded){return new NextRequest('http://localhost:3000/profile',{headers:{cookie:key+'='+value}});}
function harness(mode='success'){
 const calls=[];
 const fakeFetch=async(input,options={})=>{
  const url=new URL(typeof input==='string'?input:input.url),headers=new Headers(options.headers);
  calls.push({path:url.pathname,method:options.method??'GET'});
  assert.equal(url.origin,'https://fixture.supabase.co','No real network or environment configuration');
  if(url.pathname==='/auth/v1/token'){
   assert.equal(url.searchParams.get('grant_type'),'refresh_token');assert.equal(JSON.parse(options.body).refresh_token,'fixture-old-refresh');
   if(mode==='revoked')return Response.json({error_code:'refresh_token_not_found',msg:'Fixture refresh revoked'},{status:400});
   return Response.json({access_token:freshToken,refresh_token:'fixture-new-refresh',token_type:'bearer',expires_in:3600,expires_at:now+3600,user});
  }
  if(url.pathname==='/auth/v1/user'){assert.equal(headers.get('authorization'),'Bearer '+freshToken,'Expired token must not be sent to getUser');return Response.json(user);}
  if(url.pathname==='/rest/v1/authorized_users') {
   assert.equal(url.searchParams.get('user_id'),'eq.'+owner);
   assert.equal(headers.get('authorization'),'Bearer '+freshToken);
   return Response.json([{user_id:owner}]);
  }
  throw Error('Unexpected fixture request');
 };
 function load(path, modules) {
  const exports={}, source=readFileSync(new URL(path,import.meta.url),'utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
   exports, URL, AbortSignal, process:{env:{OLH_SUPABASE_URL:'https://fixture.supabase.co',OLH_SUPABASE_PUBLISHABLE_KEY:'fixture-only-not-a-key'}},
   require(name){assert.ok(Object.hasOwn(modules,name),`Unexpected module: ${name}`);return modules[name];}
  });
  return exports;
 }
 const exports=load('../src/proxy.ts',{
  'next/server':{NextResponse},
  '@/lib/server/auth-session':load('../src/lib/server/auth-session.ts',{
    'server-only':{},
    './deployment-target.mjs':{authSupabaseOrigin:env=>env.OLH_SUPABASE_URL},
    './demo-mode.mjs':{demoMode:()=>false},
  }),
  '@supabase/ssr':{createServerClient:(url,key,options)=>createServerClient(url,key,{...options,global:{fetch:fakeFetch}})},
 });
 return {proxy:exports.proxy,calls};
}

test('the installed SSR/Auth SDK refreshes an expired fixture cookie through the real proxy and updates browser plus downstream cookies',async()=>{
 const h=harness(),incoming=request(),response=await h.proxy(incoming);
 assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-store/);
 assert.equal(h.calls.filter(c=>c.path==='/auth/v1/token').length,1);assert.equal(h.calls.filter(c=>c.path==='/auth/v1/user').length,1);
 const outgoing=response.cookies.getAll().filter(c=>c.name===key||c.name.startsWith(key+'.'));
 assert.ok(outgoing.some(c=>c.value&&c.value!==encoded));assert.ok(incoming.cookies.getAll().some(c=>c.value&&c.value!==encoded));
 assert.ok(outgoing.every(c=>!c.domain));
 assert.ok(outgoing.every(c=>c.httpOnly&&c.secure&&c.sameSite==='lax'&&c.path==='/'));
 assert.ok(outgoing.some(c=>c.value&&c.maxAge===604800));
});

test('the refreshed browser cookie is accepted on the following request without another refresh exchange',async()=>{
 const h=harness(),first=await h.proxy(request()),fresh=first.cookies.getAll().find(c=>c.name===key)?.value;assert.ok(fresh);
 const second=await h.proxy(request(fresh));assert.equal(second.status,200);assert.equal(h.calls.filter(c=>c.path==='/auth/v1/token').length,1);assert.equal(h.calls.filter(c=>c.path==='/auth/v1/user').length,2);
});

test('the installed SDK rejects a revoked refresh fixture and the real proxy redirects while forwarding expired-cookie deletion',async t=>{
 for(const level of ['error','warn']){const original=console[level].bind(console);t.mock.method(console,level,(...args)=>{if(args[0]?.message==='Fixture refresh revoked'&&args[0]?.status===400)return;original(...args);});}
 const h=harness('revoked'),response=await h.proxy(request());assert.equal(response.status,307);assert.equal(response.headers.get('location'),'http://localhost:3000/login');assert.match(response.headers.get('cache-control'),/no-store/);
 assert.equal(h.calls.filter(c=>c.path==='/auth/v1/token').length,1);assert.equal(h.calls.filter(c=>c.path==='/auth/v1/user').length,0);
 assert.ok(response.cookies.getAll().some(c=>c.name===key&&c.value===''));
});
