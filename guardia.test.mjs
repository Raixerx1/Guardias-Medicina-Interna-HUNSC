import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {createApp,initialState} from './server.mjs';
import {positions,saliente} from './domain.mjs';
import {photoDates,readCells} from './public/ocr.js';

test('la lectura asigna solo nombres inequívocos de una fila confirmada',()=>{
  const dates=photoDates('2026-11-23','2026-11-24');
  const columns=['date',...Object.keys(positions)];
  const divisions=[0,0.1,0.25,0.4,0.55,0.7,0.85,1];
  const word=(text,x,y,confidence=92)=>({text,confidence,bbox:{x0:x,x1:x+8,y0:y,y1:y+8}});
  const people=[{id:'a',name:'Lía Prueba'},{id:'b',name:'Dani Demo'},{id:'c',name:'Dani Demo'}];
  const rows=readCells([
    word('23',20,30),word('Lía',130,30),word('Prueba',175,30),word('Dani Demo',265,30),
    word('Lía Prueba',420,30,50),word('25',20,130),word('Lía Prueba',130,130)
  ],{width:1000,height:200,dates,columns,divisions,people});
  assert.equal(rows.length,12);
  assert.equal(rows[0].physicianId,'a');
  assert.equal(rows[1].physicianId,null);
  assert.equal(rows[2].physicianId,null);
  assert.match(rows[6].sourceText,/Revisa la fecha/);
  assert.equal(rows[6].physicianId,null);
});

test('la activación de coordinación es de uso único y la sesión exige HTTPS',async t=>{
  let persisted=initialState();
  const legacyToken='enlace-antiguo-ficticio';
  persisted.signupLink={hash:createHash('sha256').update(legacyToken).digest('hex'),expires:Date.now()+7*86400000,uses:0};
  const store={
    async read(){return structuredClone(persisted);},
    async write(change){
      const next=structuredClone(persisted);
      const result=change(next);
      persisted=next;
      return result;
    }
  };
  const token='token-ficticio-de-activación';
  const setupHash=createHash('sha256').update(token).digest('hex');
  const server=createApp({store,setupHash,secure:true}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/gateway?route=';
  const session=async()=>await (await fetch(url+'session')).json();
  const activate=code=>fetch(url+'setup',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({token:code,email:'coord@example.invalid',password:'contraseña-demo-privada'})});
  const legacy=await fetch(url+'register',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({token:legacyToken,email:'legacy@example.invalid',name:'Cuenta ficticia',password:'contraseña-demo-privada'})});
  assert.equal(legacy.status,403);
  assert.equal((await session()).setup,true);
  assert.equal((await activate('incorrecto')).status,403);
  const response=await activate(token);
  assert.equal(response.status,200);
  assert.match(response.headers.get('set-cookie'),/HttpOnly; SameSite=Strict;.*; Secure$/);
  assert.equal(persisted.users.coord.email,'coord@example.invalid');
  assert.equal((await session()).setup,false);
  assert.equal((await activate(token)).status,403);
});

test('salientes y límites de calendario', () => {
  const weeks = [
    ['2026-11-23','2026-11-24'],['2026-11-24','2026-11-25'],['2026-11-25','2026-11-26'],
    ['2026-12-31','2027-01-01'],['2026-11-27',null],['2027-01-30','2027-02-01'],['2027-01-31','2027-02-01']
  ];
  for (const [date,output] of weeks) {
    assert.equal(saliente({date,position:'HUNSC_1'}),output);
    assert.equal(saliente({date,position:'REF_HSUR'}),null);
  }
});

test('invitación, publicación revisada, intercambio, cobertura y protección',async t=>{
  const server=createApp({demo:true}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  function client() {
    let cookie='';
    return async (path,body,expected=200)=>{
      const response=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers:{cookie,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
      if(response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
      const data=await response.json();
      assert.equal(response.status,expected,JSON.stringify(data));
      return data;
    };
  }
  const coord=client(), a=client(), b=client(), c=client(), guest=client();
  await guest('state',undefined,401);
  await coord('demo',{id:'coord'});
  await a('demo',{id:'demo-001'});
  await b('demo',{id:'demo-002'});
  await c('demo',{id:'demo-007'});
  await a('signup-link',{},403);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const sharedLink=await coord('signup-link',{});
  assert.equal(sharedLink.expires-Date.now(),3600000);
  const register=async (n,expected=200)=>client()('register',{token:sharedLink.token,email:'alta'+n+'@guardia.invalid',
    name:'Facultativo nuevo '+n,password:'contraseña-de-prueba'},expected);
  const newlyRegistered=await register(1);
  assert.equal(newlyRegistered.role,'doctor');
  assert.equal(newlyRegistered.name,'Facultativo nuevo 1');
  await register(2);
  await register(1,409);
  assert.equal((await coord('state')).signupLink.uses,2);
  assert.equal((await a('state')).signupLink,null);
  t.mock.timers.tick(3599999);
  await register(3);
  t.mock.timers.tick(1);
  await register(4,403);
  assert.equal((await coord('state')).signupLink,null);
  const replacement=await coord('signup-link',{});
  await register(5,403);
  await coord('signup-link/revoke',{});
  await client()('register',{token:replacement.token,email:'revocado@guardia.invalid',
    name:'Perfil ficticio',password:'contraseña-de-prueba'},403);
  t.mock.timers.reset();
  const invite=await coord('invite',{email:'invitado@guardia.invalid',name:'Facultativo invitado'});
  await guest('join',{token:invite.token,password:'contraseña-de-prueba'});
  await client()('join',{token:invite.token,password:'contraseña-de-prueba'},409);
  await client()('profile/name',{name:'Sin permiso'},401);
  await coord('profile/name',{name:'Coordinación de pruebas'});
  assert.equal((await coord('state')).me.name,'Coordinación de pruebas');
  await guest('profile/name',{name:' Facultativo de pruebas ',id:'coord'});
  const colleagueView=await a('state');
  assert.deepEqual(colleagueView.people[invite.physicianId],{id:invite.physicianId,name:'Facultativo de pruebas'});
  const oldPassword='contraseña-de-prueba', newPassword='contraseña-nueva-de-prueba';
  const oldSession=client();
  await oldSession('login',{email:'invitado@guardia.invalid',password:oldPassword});
  await guest('profile/email',{email:'demo-001@guardia.invalid',currentPassword:oldPassword},409);
  await guest('profile/email',{email:'nuevo@guardia.invalid',currentPassword:'incorrecta'},403);
  const updated=await guest('profile/email',{email:' NUEVO@guardia.invalid ',currentPassword:oldPassword});
  assert.equal(updated.email,'nuevo@guardia.invalid');
  await oldSession('state',undefined,401);
  await client()('login',{email:'invitado@guardia.invalid',password:oldPassword},401);
  const second=client();
  await second('login',{email:updated.email,password:oldPassword});
  await guest('profile/password',{password:'corta',currentPassword:oldPassword},400);
  await guest('profile/password',{password:newPassword,currentPassword:oldPassword});
  await second('state',undefined,401);
  assert.equal((await guest('state')).me.id,invite.physicianId);
  await client()('login',{email:updated.email,password:oldPassword},401);
  await client()('login',{email:updated.email,password:newPassword});
  const rows = (date,primary) => Object.keys(positions).map((position,i)=>({date,position,physicianId:[primary,'demo-003','demo-004','demo-005','demo-006','demo-008'][i],sourceCell:'fila-'+i}));
  const original={schemaVersion:'1.0',timezone:'Atlantic/Canary',serviceId:'servicio-demo',period:{from:'2026-11-23',to:'2026-11-24'},source:{kind:'integrated_ocr',label:'Ficticio'},assignments:[...rows('2026-11-23','demo-001'),...rows('2026-11-24','demo-002')]};
  original.assignments[0].sourceText='Nombre leído en la foto';
  await a('imports',original,403);
  const {id}=await coord('imports',original);
  assert.equal((await coord('state')).drafts[0].sourceKind,'photo');
  assert.equal((await coord('state')).drafts[0].rows[0].sourceText,'Nombre leído en la foto');
  assert.equal((await a('state')).assignments.length,0);
  await coord('imports/'+id+'/publish',{version:1},409);
  await coord('imports/'+id+'/review',{version:1});
  await coord('imports/'+id+'/publish',{version:1},409);
  await coord('imports/'+id+'/publish',{version:2});
  assert.equal((await b('state')).assignments.length,12);
  assert.equal((await b('state')).assignments[0].sourceText,undefined);
  const swap={type:'swap',own:'2026-11-23/HUNSC_1',target:'2026-11-24/HUNSC_1',ownVersion:1,targetVersion:1};
  const request=await a('changes',swap);
  const competing=await a('changes',swap);
  await c('changes/'+request.id+'/accept',{},404);
  await coord('changes/'+request.id+'/approve',{},403);
  await b('changes/'+request.id+'/accept',{});
  assert.equal((await a('state')).assignments[0].physicianId,'demo-001');
  await coord('changes/'+request.id+'/approve',{});
  const shared=await b('state');
  assert.equal(shared.assignments[0].physicianId,'demo-002');
  assert(shared.rests.some(r=>r.date==='2026-11-25' && r.physicianId==='demo-001'));
  assert.equal(shared.changes.find(r=>r.id===competing.id).status,'invalidated');
  assert.ok(shared.notifications.some(n=>n.message.includes('aplicado')));
  const draft=await coord('imports',original);
  await coord('imports/'+draft.id+'/review',{version:1},409);
  assert.equal((await a('state')).assignments[0].physicianId,'demo-002');
  const coverage=await b('changes',{type:'cover',own:'2026-11-23/HUNSC_1',ownVersion:2,recipient:'demo-007'});
  await c('changes/'+coverage.id+'/accept',{});
  await coord('changes/'+coverage.id+'/approve',{});
  assert.equal((await a('state')).assignments[0].physicianId,'demo-007');
  assert.ok((await coord('state')).audit.some(e=>e.action==='Cambio aplicado'));
  for(const path of ['/','/app.js','/manifest.webmanifest','/sw.js']) assert.equal((await fetch(base+path)).status,200);
});


import {detectTable} from './public/ocr.js';
test('cuadrante completo con columnas reordenadas, con o sin bordes y una fecha dudosa',()=>{
  const vertical=[10,80,205,315,470,610,720,845],lines=[50,100,150,200,250];
  const word=(text,x,y)=>({text,confidence:95,bbox:{x0:x,x1:x+36,y0:y,y1:y+16}});
  const labels=['Día','EAP','HUNSC 1','Sur','HUNSC 2','Ref Sur','Ref HUNSC'];
  const words=[word('Noviembre 2026',220,5),...labels.map((v,i)=>word(v,vertical[i]+8,60))];
  for(const [r,day] of [10,1,12].entries()){
    [String(day),'Alfa','Beta','Gamma','Delta','Norte','Lima'].forEach((v,i)=>words.push(word(v,vertical[i]+8,110+r*50)));
  }
  for(const grid of [{vertical,lines},{}]){
    const t=detectTable(words,900,grid);
    assert.deepEqual(t.columns,['date','EAP','HUNSC_1','HSUR','HUNSC_2','REF_HSUR','REF_HUNSC']);
    assert.deepEqual([t.month,t.from,t.to],['2026-11',10,12]);
    const rows=readCells(t.words,{...t,dates:photoDates('2026-11-10','2026-11-12'),people:[{name:'Alfa',id:'a'}]});
    assert.equal(rows.length,18);
    assert.deepEqual(rows.filter(r=>r.physicianId).map(r=>r.date),['2026-11-10','2026-11-12']);
    assert.ok(rows.slice(6,12).every(r=>r.sourceText.includes('Revisa la fecha')));
  }
  assert.throws(()=>detectTable([],900),/días/);
});

import {blobStore} from './api/gateway.js';
import {BlobPreconditionFailedError} from '@vercel/blob';
test('el acceso conserva las sesiones concurrentes y usa la versión de escritura',async t=>{
  let state=initialState({bootstrapPassword:'clave de prueba larga'}),version=1;
  const store=blobStore('test',{
    head:async()=>({etag:String(version)}),
    get:async(_,opts)=>{
      assert.equal(opts.useCache,false);
      return {statusCode:200,stream:new Response(JSON.stringify(state)).body,blob:{etag:'"otra"'}};
    },
    put:async(_,body,opts)=>{
      assert.equal(opts.ifMatch,String(version));
      if(version++===1){
        state.sessions.other={userId:'coord',expires:Date.now()+60000};
        throw new BlobPreconditionFailedError();
      }
      state=JSON.parse(body);
    }
  });
  const server=createApp({store,secure:true}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const response=await fetch(url+'login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'coord@guardia.invalid',password:'clave de prueba larga'})});
  assert.equal(response.status,200);
  assert.ok(state.sessions.other);
  const cookie=response.headers.get('set-cookie').split(';')[0];
  const session=await (await fetch(url+'session',{headers:{cookie}})).json();
  assert.equal(session.me.id,'coord');
});

import {monthlyResult} from './public/ocr.js';
test('la plantilla mensual no asigna Incidencia a los refuerzos',()=>{
  const sheet={n:31,cells:[0,180,735,1290,1845,2400]};
  const word=(text,x,y)=>({text,confidence:90,bbox:{x0:x,x1:x+30,y0:y,y1:y+25}});
  const words=[word('HUNSC ADJUNTO 1',200,10),word('E.A.P.',1400,10)];
  for(let day=1;day<=31;day++){
    words.push(word(String(day),20,88*day+10));
    for(const x of sheet.cells.slice(1,-1))words.push(word('Ejemplo',x+20,88*day+10));
  }
  const t=monthlyResult(sheet,words);
  const rows=readCells(t.words,{...t,dates:photoDates('2026-12-01','2026-12-31'),people:[]});
  assert.equal(rows.length,124);
  assert.ok(rows.every(r=>!r.position.startsWith('REF_')&&r.sourceText==='Ejemplo'));
  assert.equal(monthlyResult(sheet,words.slice(2)),null);
});

import {cleanName,identify,linkReviewed} from './public/ocr.js';
test('la transcripción revisada distingue cuentas ambiguas y conserva titulares explícitos',()=>{
  const people=[{id:'uno',name:'María Luz Ejemplo'},{id:'dos',name:'Ana Prueba'}];
  assert.equal(identify(cleanName('— EJEMPLO, M* LUZ |'),people),'uno');
  assert.equal(identify('PRUEBA, ANI',people),null);
  assert.equal(identify('PRUEBA, ANA',[...people,{name:'Prueba, Ana',id:'tres'}]),null);
  const data={source:{kind:'integrated_ocr'},assignments:[
    {sourceText:'Prueba, Ana',physicianId:null},{sourceText:'Prueba, Ana',physicianId:'uno'},
    {sourceText:'ANA',physicianId:null}
  ]};
  assert.equal(linkReviewed(data,people).assignments[0].physicianId,null);
  data.source.reviewedNames=true;
  assert.deepEqual(linkReviewed(data,people).assignments.map(r=>r.physicianId),['dos','uno',null]);
});
