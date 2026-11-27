import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fakeUpstash} from '../lan/test/fake-upstash.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import vm from 'node:vm';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const root = process.env.BB_COMPAT_RUNTIME;
if (!root) throw new Error('Set BB_COMPAT_RUNTIME to the dual-rules Render runtime bundle');
const load = file => import(pathToFileURL(resolve(root,file)).href);
const [{createServer},{memoryStore,storeFromEnv},previous,current] = await Promise.all([
 load('lan/server.mjs'),load('lan/store.mjs'),load('lan/engine-r7.mjs'),load('lan/engine.mjs'),
]);
const webDir = resolve(root,'web');
const code = 'PARITY444';
const client = E => ({protocol:1,rulesHash:E.BUILD_FINGERPRINT.rulesHash,apiHash:E.BUILD_FINGERPRINT.apiHash,engineVersion:E.BUILD_FINGERPRINT.version,editions:['faq2026']});
const createMatch=E=>E.createMatch('tournament',E.buildTeam('human','sevens'),E.buildTeam('orc','sevens'),{rules:'full',play:'tournament'},44).state;
const connect = async opts => {
 const srv = await createServer({code,webDir,...opts});
 const port=await srv.listen(0,'127.0.0.1');
 const api=(path, options={})=>fetch('http://127.0.0.1:'+port+path,options);
 const post=(path,body)=>api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 return {srv,api,post};
};
const body = async (res,status) => { assert.equal(res.status,status); return res.json(); };
const ping = x => x.api('/api/ping').then(res=>body(res,200));
const hash = E=>E.BUILD_FINGERPRINT.rulesHash;
const asBrowser = code => {const c=vm.createContext({console});vm.runInContext(code,c);return c.BloodboardEngine;};

test('a late old start and command survive cutover, and same-deploy restart is immediate',async()=>{
 const store=memoryStore();
 const old=await connect({engine:previous,store});
 let next, restarted;
 try {
   let hdr=JSON.parse(store.lines[0]); delete hdr.rulesHash; store.lines[0]=JSON.stringify(hdr); // fixture produced by the pre-migration binary
   const b=await body(await old.post('/api/join',{code,seat:'B',name:'Fixture B',client:client(previous)}),200);
   next=await connect({engine:current,legacyEngine:previous,store,handoverMs:400,handoverGeneration:'proof-build-1'});
   let p=await ping(next);
   assert(p.handover && p.seats.B && !p.started && p.rev===0);
   assert.equal(p.rulesHash,hash(previous));
   await delay(430);
   p=await ping(next);
   assert.equal(p.handover,true,'health check must never start drain window');
   assert.equal(await next.api('/').then(r=>r.status),200);
   const warming=await next.api('/api/state?token='+b.token);
   assert.equal((await body(warming,503)).code,'handover');
   assert.equal(warming.headers.get('Retry-After'),'5');
   assert.equal(await next.api('/network/',{redirect:'manual'}).then(r=>r.status),503);
   const a=await body(await old.post('/api/join',{code,seat:'A',name:'Fixture A',client:client(previous)}),200);
   await body(await old.post('/api/start',{token:a.token,state:createMatch(previous)}),200);
   const command={token:b.token,kind:'action',input:{kind:'pregame'},baseRev:0,commandId:'finish-before-switch'};
   await body(await old.post('/api/command',command),200);
   const oldSnapshot=await body(await old.api('/api/state?token='+b.token),200);
   await old.srv.close();
   for(let i=0;i<75;i++){if(!(await ping(next)).handover)break;await delay(20);}
   p=await ping(next); assert(!p.handover && p.started && p.rev===1); assert.equal(p.rulesHash,hash(previous));
   const snap=await body(await next.api('/api/state?token='+b.token),200);
   assert.deepEqual(snap,oldSnapshot);
   assert.equal(snap.state.options.ffbParity,7);
   const wrong=await body(await next.post('/api/join',{token:b.token,client:client(current)}),409);
   assert.equal(wrong.code,'incompatible');
   const right=await body(await next.post('/api/join',{token:b.token,client:client(previous)}),200);
   assert.equal(right.token,b.token);
   assert.equal((await body(await next.post('/api/command',command),200)).duplicate,true);
   const link=await next.api('/network/',{redirect:'manual'});assert.equal(link.status,302);assert.equal(link.headers.get('Location'),'/room/r7/');
   assert.equal(await next.api('/room/r7/').then(r=>r.status),200);
   const chosen=asBrowser(await next.api('/room/r7/engine.js').then(r=>r.text()));
   const solo=asBrowser(await next.api('/engine.js').then(r=>r.text()));
   assert.equal(chosen.newGame({seed:44}).options.ffbParity,7);
   assert.equal(solo.newGame({seed:44}).options.ffbParity,21);
   await next.srv.close();next=null;
   restarted=await connect({engine:current,legacyEngine:previous,store,handoverMs:400,handoverGeneration:'proof-build-1'});
   const resumed=await ping(restarted);assert(!resumed.handover);assert.equal(resumed.rev,1);
   await body(await restarted.post('/api/join',{token:b.token,client:client(previous)}),200);
   await body(await restarted.post('/api/reset',{token:a.token,abandon:true}),200);
   assert.equal((await ping(restarted)).rulesHash,hash(current));
   assert.equal((await restarted.api('/room/r7/',{redirect:'manual'})).headers.get('Location'),'/');
   assert.equal((await body(await restarted.post('/api/join',{token:b.token,client:client(previous)}),403)).code,'unauthorized');
   assert(store.archives[0].some(x=>JSON.parse(x).commandId===command.commandId));
   const fresh=await body(await restarted.post('/api/join',{code,seat:'A',client:client(current)}),200);
   await body(await restarted.post('/api/start',{token:fresh.token,state:createMatch(current)}),200);
   assert.equal(restarted.srv.room.state.options.ffbParity,21);
 } finally {
   await next?.srv.close();await restarted?.srv.close();
 }
});

test('unknown journal rules are refused without replay or mutation',async()=>{
 const store=memoryStore(), live=await connect({engine:previous,store});
 await live.srv.close();
 const hdr=JSON.parse(store.lines[0]); hdr.rulesHash='unsupported-fixture-rules'; store.lines[0]=JSON.stringify(hdr);
 const original=[...store.lines];
 await assert.rejects(()=>createServer({engine:current,legacyEngine:previous,code,store}),/No installed engine/);
 assert.deepEqual(store.lines,original);
});

test('the last lobby spectator can leave and the next entrant uses r21',async()=>{
 const store=memoryStore();
 const old=await connect({engine:previous,store});
 const b=await body(await old.post('/api/join',{code,seat:'B',name:'Fixture B',client:client(previous)}),200);
 await old.srv.close();
 const next=await connect({engine:current,legacyEngine:previous,store});
 try {
   assert.equal((await ping(next)).rulesHash,hash(previous));
   const s=await body(await next.post('/api/join',{code,seat:'S',client:client(previous)}),200);
   await body(await next.post('/api/leave',{token:b.token}),200);
   assert.equal((await ping(next)).roomUiPath,'/room/r7/');
   await body(await next.post('/api/leave',{token:s.token}),200);
   const after=await ping(next);
   assert.equal(after.rulesHash,hash(current));
   assert.equal(after.roomUiPath,'/');
   assert.equal((await next.api('/network/',{redirect:'manual'})).headers.get('Location'),'/');
   assert.equal((await body(await next.post('/api/join',{code,seat:'B',client:client(current)}),200)).seat,'B');
 } finally {await next.srv.close();}
});

test('a release made by the old process during handover is discovered and the empty r7 lobby is archived',async()=>{
 const store=memoryStore();
 const old=await connect({engine:previous,store});
 const b=await body(await old.post('/api/join',{code,seat:'B',name:'Fixture B',client:client(previous)}),200);
 const next=await connect({engine:current,legacyEngine:previous,store,handoverMs:150,handoverGeneration:'proof-build-empty'});
 try {
   assert((await ping(next)).seats.B);
   await next.api('/');
   await body(await old.post('/api/leave',{token:b.token}),200);
   await old.srv.close();
   for(let i=0;i<50;i++){if(!(await ping(next)).handover)break;await delay(15);}
   const currentLobby=await ping(next);
   assert(!currentLobby.handover && !currentLobby.started && !currentLobby.seats.B);
   assert.equal(currentLobby.rulesHash,hash(current));
   assert.equal(currentLobby.roomUiPath,'/');
   assert(store.archives[0].some(line=>JSON.parse(line).k==='release'));
 } finally {await next.srv.close();}
});


test('the hosted CLI starts with the frozen engine and existing durable B seat',async()=>{
 const fake=await fakeUpstash();
 try {
   const env={UPSTASH_REDIS_REST_URL:fake.url,UPSTASH_REDIS_REST_TOKEN:'tok-test',BLOODBOARD_ROOM_CODE:code,RENDER_GIT_COMMIT:'compat-cli-fixture'};
   const store=storeFromEnv(env,{code});
   const before=await createServer({code,engine:previous,store});
   const seat=await before.room.tx(()=>before.room.join({code,seat:'B',name:'CLI fixture',client:client(previous)}));
   assert(seat.ok);
   await store.append([JSON.stringify({k:'handover',generation:env.RENDER_GIT_COMMIT})]);
   const child=spawn(process.execPath,['lan/server.mjs','--hosted','--host','127.0.0.1','--port','0'],{cwd:root,env:{...process.env,...env},stdio:['ignore','pipe','pipe']});
   try {
     const ready=await new Promise((resolve,reject)=>{
       let output='',stderr='';
       const timeout=setTimeout(()=>reject(new Error('Hosted CLI did not listen '+stderr)),8000);
       child.stderr.on('data',chunk=>{stderr+=chunk});
       child.stdout.on('data',chunk=>{
         output+=chunk;
         const match=output.match(/^BLOODBOARD_LAN_READY (\{.*\})$/m);
         if(match){clearTimeout(timeout);resolve(JSON.parse(match[1]));}
       });
       child.once('exit',status=>{clearTimeout(timeout);reject(new Error('Hosted CLI exited '+status+' '+stderr));});
     });
     const origin='http://127.0.0.1:'+ready.port;
     const live=await body(await fetch(origin+'/api/ping'),200);
     assert(live.store.durable && !live.handover && live.seats.B);
     assert.equal(live.roomUiPath,'/room/r7/');
     const rejoin=await fetch(origin+'/api/join',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client:client(previous),token:seat.token})});
     assert.equal((await body(rejoin,200)).token,seat.token);
   } finally {
     if(child.exitCode===null && child.signalCode===null){child.kill('SIGTERM');await once(child,'exit');}
     await before.close();
   }
 } finally { await fake.close(); }
});
