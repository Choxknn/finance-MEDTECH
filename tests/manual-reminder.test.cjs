const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),esbuild=require('esbuild');let handler,role='admin',sent=0,rows=[];const dueCharges=Array.from({length:100},(_,i)=>({id:i===0?'c':'c'+i,round_id:'r',amount:100})),dueIds=dueCharges.map(c=>c.id);
const db={auth:{getUser:async()=>({data:{user:{id:'admin'}}})},rpc:async()=>({data:[]}),from(t){let id,insert;const q={select(){return q},eq(k,v){if(k==='id')id=v;return q},is(){return q},gte(){return q},limit(){return q},insert(v){insert=v;rows.push(v);return q},single(){return q},maybeSingle(){return q},then(resolve){let data=t==='profiles'?{id,role,active:true,name:'Test',student_id:'6701'}:t==='line_accounts'?{profile_id:'member'}:t==='rounds'?[{id:'r',title:'Test bill',due_date:'2026-10-10',archived:false}]:t==='charges'?[...dueCharges,{id:'paid',round_id:'r',amount:50},{id:'pending',round_id:'r',amount:50}]:t==='payments'?[{charge_id:'paid',status:'approved',amount:50},{charge_id:'pending',status:'review',amount:50}]:insert||[];return Promise.resolve({data}).then(resolve)}};return q}};
vm.runInNewContext(esbuild.transformSync(fs.readFileSync('supabase/functions/finance-api/index.ts','utf8').replace(/^import .*;\n/gm,''),{loader:'ts'}).code,{Deno:{env:{get:()=>''},serve:f=>handler=f},adminDb:()=>db,query:async p=>(await p).data,deliverNotification:async(db,n)=>{assert.equal(n.message_kind,'reminder');assert.ok(dueIds.includes(n.reminder_charge_id));assert.match(n.reminder_key,/:2026-10-10:manual-/);sent++;return 'sent'},crypto:require('crypto').webcrypto,Request,Response,URL,Intl,Date});
async function call(action,extra={}){const r=await handler(new Request('https://test.invalid',{method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify({action,profile_id:'member',...extra})}));return [r.status,await r.json()]}
(async()=>{
 const ui=fs.readFileSync('web/bulk-reminders.js','utf8');
 assert.match(ui,/เลือกได้สูงสุด 100 บิลต่อครั้ง/);
 assert.match(ui,/ยืนยันส่ง LINE/);
 assert.match(ui,/api\('remind'/);
 assert.doesNotMatch(ui,/showBulkReminderPreview|remind-preview|bulk-reminder-send|ดูตัวอย่างก่อนส่ง/,'the picker sends directly without a preview stage');
 let [status,r]=await call('remind-preview');assert.equal(status,200);assert.equal(r.items.length,100);assert.match(r.items[0].body,/100.00/);assert.match(r.items[0].body,/ครบกำหนด/);assert.equal(sent,0);assert.equal(rows.length,0);
 assert.equal((await call('remind'))[0],400);
 [status,r]=await call('remind',{confirmation:'ส่งแจ้งเตือน',charge_ids:[...dueIds,'paid','pending']});assert.equal(status,200);assert.equal(r.sent,100);assert.equal(r.total,100);assert.equal(sent,100);assert.equal(rows.length,100);
 [status,r]=await call('remind',{confirmation:'ส่งแจ้งเตือน',charge_ids:[...dueIds,'overflow']});assert.equal(status,400);assert.match(r.error,/1–100/);
 role='member';assert.equal((await call('remind-preview'))[0],400);
 console.log('Direct LINE reminder selection supports 100 bills, sends without preview, excludes paid/pending, requires confirmation and admin, and rejects over 100')
})().catch(e=>{console.error(e);process.exitCode=1});
