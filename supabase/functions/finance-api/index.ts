import {limitRequest} from '../_shared/bot-protection.ts';
import {attendanceAction} from '../_shared/attendance.ts';
import {shopAction} from '../_shared/shop.ts';
import {evidenceOverview,maintainEvidence,downloadEvidence,deleteEvidenceByAdmin} from '../_shared/evidence-storage.ts';
import {driveHealth} from '../_shared/drive-health.ts';
import {financeSite,financeLiffUrl} from '../_shared/line-flex.ts';
import {changeStudentLogin} from '../_shared/student-login.ts';
import {adminDb,query,secret,hash,uploadDrive,deleteDrive,readEvidence,checkSlip,isRecentSlip,slipRejectionReason,slipOverpaid,overpaidMessage,discardRejectedSlip,notify,paymentSuccess,deliverNotification,validateImage,validateReceipt} from '../_shared/services.ts';
import {ADMIN_PUSH_PUBLIC_KEY,sendAdminPush,queueAdminPush} from '../_shared/admin-push.ts';
function queueAdminPaymentPush(db:any,paymentId:string,billTitle:string,value:number){
 const task=sendAdminPush(db,{title:'มีสลิปรอตรวจสอบ',body:`${String(billTitle||'บิล').slice(0,90)} · ฿${value.toFixed(2)} มีรายการใหม่ในคิวตรวจสอบ`,url:financeSite,tag:`finance-payment-review-${paymentId}`});
 const runtime=(globalThis as any).EdgeRuntime;
 if(runtime?.waitUntil)runtime.waitUntil(task.catch((e:any)=>console.warn('Admin payment push failed',e)));
 else void task.catch((e:any)=>console.warn('Admin payment push failed',e));
}

function queueAdminSlipOkPush(db:any,paymentId:string,memberName:string,studentId:string,billTitle:string,value:number){
 queueAdminPush(db,{
  title:'ชำระเงินสำเร็จผ่าน SlipOK',
  body:String(memberName||'สมาชิก').slice(0,60)+(studentId?' ('+String(studentId).slice(0,20)+')':'')+' · '+String(billTitle||'บิล').slice(0,55)+' · ฿'+Number(value||0).toFixed(2),
  url:financeSite,
  tag:'finance-slipok-'+paymentId
 },'Admin SlipOK payment Push failed');
}

// Return only monthly totals; never expose another member's payment evidence.
function fundMonthly(payments:any[],incomes:any[],expenses:any[],at=new Date()){
 const now=new Date(at.getTime()+7*3600000),months=Array.from({length:6},(_,i)=>({month:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-5+i,1)).toISOString().slice(0,7),income:0,expense:0}));
 const add=(date:any,value:any,kind:'income'|'expense')=>{if(!date)return;const parsed=new Date(date);if(!Number.isFinite(parsed.getTime()))return;const key=String(date).length===10?String(date).slice(0,7):new Date(parsed.getTime()+7*3600000).toISOString().slice(0,7),row=months.find(m=>m.month===key),n=Number(value);if(row&&Number.isFinite(n))row[kind]+=Math.round(n*100)};
 payments.filter(p=>p.status==='approved'&&!p.deleted_at).forEach(p=>add(p.reviewed_at||p.created_at,p.amount,'income'));
 incomes.filter(i=>!i.deleted_at&&(i.workflow_status||'settled')==='settled').forEach(i=>add(i.received_on||i.created_at,i.amount,'income'));
 expenses.filter(e=>!e.deleted_at&&!e.voided&&(e.workflow_status||'settled')==='settled').forEach(e=>add(e.spent_on||e.created_at,e.amount,'expense'));
 return months.map(m=>({...m,income:m.income/100,expense:m.expense/100}));
}
const text=(v:unknown,max=500)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw new Error('ข้อมูลข้อความไม่ถูกต้อง');return v.trim()};
const amount=(v:unknown)=>{const n=Number(v);if(!Number.isFinite(n)||n<=0||n>1000000||Math.abs(n*100-Math.round(n*100))>1e-6)throw new Error('จำนวนเงินไม่ถูกต้อง');return n};
const memberIds=(v:any)=>{if(!Array.isArray(v)||!v.length||v.length>500||v.some(x=>typeof x!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)))throw new Error('เลือกสมาชิกที่ถูกต้อง 1–500 คน');return [...new Set(v)]};
const clock=(v:unknown)=>{if(v==null||v==='')return null;const s=String(v);if(!/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(s))throw Error('เวลาไม่ถูกต้อง');return s.slice(0,5)};
const day=(v:unknown)=>{const s=text(v,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||new Date(s).toISOString().slice(0,10)!==s)throw new Error('วันที่ไม่ถูกต้อง');return s};
const registrationBase64Url=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const registrationBase64Decode=(value:string)=>{const raw=atob(value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'='));return Uint8Array.from(raw,c=>c.charCodeAt(0))};
const registrationEncryptionKey=async()=>{const material=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secret('SUPABASE_SERVICE_ROLE_KEY')+':finance-medtech:registration-link-encryption:v1'));return crypto.subtle.importKey('raw',material,{name:'AES-GCM'},false,['encrypt','decrypt'])};
const sealRegistrationToken=async(token:string)=>{const iv=crypto.getRandomValues(new Uint8Array(12)),key=await registrationEncryptionKey(),cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(token)));return 'v1.'+registrationBase64Url(iv)+'.'+registrationBase64Url(cipher)};
const openRegistrationToken=async(value:string|null|undefined)=>{if(!value)return null;const [version,iv,cipher]=value.split('.');if(version!=='v1'||!iv||!cipher)throw Error('รูปแบบลิงก์สมัครที่บันทึกไว้ไม่ถูกต้อง');const key=await registrationEncryptionKey(),plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:registrationBase64Decode(iv)},key,registrationBase64Decode(cipher));return new TextDecoder().decode(plain)};
// Auth deletion must never wait behind failed Drive jobs.
async function cleanupAuthAccounts(db:any,limit=500){
 const jobs=await query(db.from('trash_cleanup_queue').select('id,target').eq('kind','auth').order('created_at').limit(limit));
 let failed=0;
 for(let offset=0;offset<jobs.length;offset+=10)await Promise.all(jobs.slice(offset,offset+10).map(async(job:any)=>{
  try{
   const owner=await query(db.from('profiles').select('id').eq('id',job.target).maybeSingle());
   if(owner)throw Error('Profile still exists');
   const result=await db.auth.admin.deleteUser(job.target);
   if(result.error&&result.error.code!=='user_not_found'&&result.error.status!==404)throw result.error;
   await query(db.from('trash_cleanup_queue').delete().eq('id',job.id));
  }catch{failed++}
 }));
 const remaining=await query(db.from('trash_cleanup_queue').select('id').eq('kind','auth').limit(1));
 return {processed:jobs.length-failed,failed,pending:remaining.length>0};
}
async function cleanupDriveFiles(db:any){
 const jobs=await query(db.from('trash_cleanup_queue').select('*').eq('kind','drive').order('created_at').limit(3));
 await Promise.all(jobs.map(async(job:any)=>{try{await deleteDrive(job.target,true);await query(db.from('trash_cleanup_queue').delete().eq('id',job.id))}catch{/* Keep failed file jobs for retry, independently of Auth. */}}));
}
async function loadAnnouncements(db:any,profileId:string){
 const [rows,recipients]=await Promise.all([
  query(db.from('web_announcements').select('*').order('created_at',{ascending:false}).limit(100)),
  query(db.from('web_announcement_recipients').select('announcement_id,dismissed_at,seen_at').eq('profile_id',profileId))
 ]);
 return await Promise.all(rows.map(async(a:any)=>{
  let image_url=null,image_url_expires_at=null;
  if(a.drive_file_id?.startsWith('sb:')){
   const signed=await db.storage.from('finance-evidence').createSignedUrl(a.drive_file_id.slice(3),3600);
   image_url=signed.data?.signedUrl||null;
   if(image_url)image_url_expires_at=new Date(Date.now()+55*60*1000).toISOString();
  }
  const recipient=recipients.find((r:any)=>r.announcement_id===a.id);
  return {...a,image_url,image_url_expires_at,dismissed_at:recipient?.dismissed_at||null,seen_at:recipient?.seen_at||null,recipient:true};
 }));
}
async function cleanupShopProductFiles(db:any){
 const jobs=await query(db.from('trash_cleanup_queue').select('id,target').eq('kind','shop-product').order('created_at').limit(100));
 for(const job of jobs){try{await query(db.storage.from('shop-products').remove([job.target]));await query(db.from('trash_cleanup_queue').delete().eq('id',job.id))}catch{/* Retain failed shop image jobs for the next maintenance pass. */}}
}
Deno.serve(async req=>{
 const origin=req.headers.get('origin')||'',allowed=(Deno.env.get('ALLOWED_ORIGINS')||'').split(',').map(s=>s.trim());
 const cors={'Access-Control-Allow-Origin':allowed.includes(origin)?origin:'null','Access-Control-Allow-Headers':'authorization,apikey,content-type','Access-Control-Allow-Methods':'POST,GET,OPTIONS','Vary':'Origin','Cache-Control':'no-store'};
 let activityContext:any=null;
 const json=async(data:any,status=200)=>{
  if(activityContext&&status<400&&!data?.error){
   const c=activityContext;activityContext=null;
   const details={...c.details,after:c.fields(data?.product||data?.session||c.input)};
   const result=await c.db.from('audit').insert({actor:c.actor,action:c.title,details});
   if(result.error)console.error('Activity log write failed',c.details.action_code);
  }
  return new Response(JSON.stringify(data),{status,headers:{...cors,'Content-Type':'application/json'}});
 };
 if(origin&&!allowed.includes(origin))return json({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{headers:cors});
 if(!['POST','GET'].includes(req.method))return json({error:'Method not allowed'},405);
 try{
  const db=adminDb();
  // Only public decorative preferences are available before authentication.
  if(req.method==='GET'&&new URL(req.url).searchParams.get('action')==='festival-theme'){
   const row=await query(db.from('site_settings').select('data->festival').eq('id',true).single());const s=row?.festival||{};
   const theme=['christmas','songkran','halloween','valentine','loykrathong','exams'].includes(s.theme)?s.theme:'none';
   return new Response(JSON.stringify({festival:{theme,start:/^\d{4}-\d{2}-\d{2}$/.test(s.start)?s.start:'',end:/^\d{4}-\d{2}-\d{2}$/.test(s.end)?s.end:'',start_time:clock(s.start_time),end_time:clock(s.end_time),costumes:s.costumes!==false,decorations:s.decorations!==false,motion:s.motion!==false}}),{headers:{...cors,'Content-Type':'application/json','Cache-Control':'public, max-age=60'}});
  }
  const bearer=req.headers.get('authorization')?.replace(/^Bearer /,'');if(!bearer)return json({error:'กรุณาเข้าสู่ระบบ'},401);
  const auth=await db.auth.getUser(bearer);if(auth.error||!auth.data.user)return json({error:'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่'},401);
  let claims:any;
  try{
   const encoded=bearer.split('.')[1];if(!encoded)throw Error('Missing JWT payload');
   const normalized=encoded.replace(/-/g,'+').replace(/_/g,'/');
   const binary=atob(normalized.padEnd(Math.ceil(normalized.length/4)*4,'='));
   claims=JSON.parse(new TextDecoder().decode(Uint8Array.from(binary,c=>c.charCodeAt(0))));
  }catch{return json({error:'เซสชันไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่'},401);}
  const sessionId=String(claims?.session_id||'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId))return json({error:'ไม่พบเซสชันการเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่'},401);
  const sessionActive=await query(db.rpc('is_auth_session_active',{p_user_id:auth.data.user.id,p_session_id:sessionId}));
  if(sessionActive!==true)return json({error:'เซสชันนี้ถูกยกเลิกแล้ว กรุณาเข้าสู่ระบบใหม่'},401);
  const profile=await query(db.from('profiles').select('*').eq('id',auth.data.user.id).eq('active',true).is('deleted_at',null).single());
  const isAdmin=profile.role==='admin';const requireAdmin=()=>{if(!isAdmin)throw new Error('ไม่มีสิทธิ์ดำเนินการ')};
  if(req.method==='GET'){
   const url=new URL(req.url),kind=url.searchParams.get('kind'),id=url.searchParams.get('id');
   if(url.searchParams.get('action')==='storage-file'){requireAdmin();const r=await downloadEvidence(db,'sb:'+text(id,100));return new Response(r.body,{headers:{...cors,'Content-Type':r.headers.get('Content-Type')||'application/octet-stream','X-Content-Type-Options':'nosniff'}})}
   if(url.searchParams.get('action')!=='download'||!['charge','payment','legacy','expense','expense-receipt','income','income-receipt'].includes(kind||''))return json({error:'Not found'},404);
   const table=kind==='charge'?'charges':kind==='legacy'?'legacy_payments':kind==='payment'?'payments':kind?.startsWith('income')?'manual_incomes':'expenses';const record=await query(db.from(table).select('*').eq('id',id).single());if(kind!=='payment'&&!isAdmin&&(record.deleted_at||record.voided))throw Error('ไม่มีสิทธิ์เข้าถึงหลักฐานรายการนี้');
   if(['charge','payment','legacy'].includes(kind||'')&&!isAdmin&&record.profile_id!==profile.id)throw new Error('ไม่มีสิทธิ์เข้าถึงหลักฐาน');
   const attachment=url.searchParams.get('attachment');if(attachment!==null&&(!['income','expense'].includes(kind||'')||!/^\d+$/.test(attachment)))throw Error('ไฟล์แนบไม่ถูกต้อง');const fileId=attachment!==null?record.attachments?.[Number(attachment)]?.file_id:kind?.endsWith('-receipt')?record.receipt_file_id:record.drive_file_id;if(!fileId)throw new Error('ยังไม่มีไฟล์หลักฐาน');const r=await readEvidence(fileId);if(!r.ok)throw new Error('เปิดหลักฐานไม่สำเร็จ');return new Response(r.body,{headers:{...cors,'Content-Type':r.headers.get('Content-Type')||'application/octet-stream','X-Content-Type-Options':'nosniff'}});
  }
  let input:any,file:File|null=null,receiptFile:File|null=null,galleryFiles:File[]=[],galleryReceipts:File[]=[];
  if(req.headers.get('content-type')?.startsWith('multipart/form-data')){const fd=await req.formData();input={...JSON.parse(String(fd.get('payload')||'{}')),action:fd.get('action')};file=fd.get('file') as File|null;receiptFile=fd.get('receipt') as File|null;galleryFiles=fd.getAll('gallery_slip') as File[];galleryReceipts=fd.getAll('gallery_receipt') as File[]}else input=await req.json();
  await limitRequest(db,'finance:'+profile.id,300,60);
  // Log previously uncovered mutations; never retain passwords, tokens or rejected slips.
  const extraActivities:Record<string,[string,string]>= {
   'shop-save':['บันทึกสินค้า','shop_products'],'shop-delete':['ลบสินค้า','shop_products'],
   'shop-set-active':['เปลี่ยนสถานะเปิดขายสินค้า','shop_products'],'shop-upload':['เพิ่มรูปสินค้า','shop_products'],
   'shop-image-remove':['ลบรูปสินค้า','shop_products'],
   'attendance-create':['สร้างรอบเช็กชื่อ','attendance_sessions'],'attendance-delete':['ลบรอบเช็กชื่อ','attendance_sessions'],
   'attendance-toggle':['เปลี่ยนสถานะรอบเช็กชื่อ','attendance_sessions'],
   'attendance-set':['ปรับสถานะเช็กชื่อ',''],'attendance-check':['สแกนเช็กชื่อ',''],
   'announcement-entry-setting':['เปลี่ยนการแสดงประกาศตอนเข้าเว็บ','web_announcements'],
   'delete-announcement':['ลบประกาศ','web_announcements'],
   'read-notification':['อ่านข้อความแจ้งเตือน',''],'dismiss-announcement':['ปิดประกาศ','']
  };
  const event=extraActivities[input.action];
  if(event){
   if(event[1])requireAdmin();
   const fields=(row:any)=>Object.fromEntries(['checked','student_id','id','title','price','stock','active','held_on','held_time','sale_starts_at','sale_ends_at','show_on_entry'].filter(k=>row&&row[k]!==undefined).map(k=>[k,row[k]]));
   const before=event[1]&&input.id?await query(db.from(event[1]).select('*').eq('id',input.id).maybeSingle()):null;
   activityContext={db,input,fields,actor:profile.name,title:event[0],details:{actor_id:profile.id,actor_student_id:profile.student_id,action_code:input.action,target_id:input.id||input.session_id||null,target_student_id:input.student_id||null,target_title:before?.title||input.title||null,before:fields(before)}};
  }
  if(String(input.action||'').startsWith('attendance-'))return json(await attendanceAction(db,profile,input));
  if(String(input.action||'').startsWith('shop-'))return json(await shopAction(db,profile,input,file));
  switch(input.action){
   case 'admin-push-config':{requireAdmin();return json({public_key:ADMIN_PUSH_PUBLIC_KEY});}
   case 'admin-push-subscribe':{
    requireAdmin();
    const sub=input.subscription||{},endpoint=String(sub.endpoint||'').trim(),p256dh=String(sub.keys?.p256dh||''),authKey=String(sub.keys?.auth||'');
    let endpointUrl:URL;try{endpointUrl=new URL(endpoint)}catch{throw Error('ข้อมูลอุปกรณ์ไม่ถูกต้อง')}
    if(endpointUrl.protocol!=='https:'||endpoint.length>2048||!/^https:\/\//i.test(endpoint))throw Error('ปลายทางแจ้งเตือนไม่ถูกต้อง');
    if(!/^[A-Za-z0-9_-]{20,200}$/.test(p256dh)||!/^[A-Za-z0-9_-]{10,200}$/.test(authKey))throw Error('กุญแจอุปกรณ์ไม่ถูกต้อง');
    await query(db.from('admin_push_subscriptions').upsert({profile_id:profile.id,endpoint,p256dh,auth:authKey,user_agent:String(input.user_agent||'').slice(0,300),updated_at:new Date().toISOString()},{onConflict:'endpoint'}));
    return json({ok:true});
   }
   case 'admin-push-unsubscribe':{
    requireAdmin();const endpoint=text(input.endpoint,2048);
    await query(db.from('admin_push_subscriptions').delete().eq('profile_id',profile.id).eq('endpoint',endpoint));
    return json({ok:true});
   }
   case 'admin-push-test':{
    requireAdmin();
    const result=await sendAdminPush(db,{title:'ทดสอบการแจ้งเตือน',body:'Finance MEDTECH พร้อมส่ง Push Notification ให้แอดมินแล้ว',url:financeSite+'?view=dashboard',tag:'finance-admin-push-test'},[profile.id]);
    if(!result.sent)throw Error(result.failed?'ส่งแจ้งเตือนไม่สำเร็จ กรุณาลองใหม่':'ยังไม่มีอุปกรณ์ที่เปิดรับ Push Notification');
    return json({ok:true,sent:result.sent});
   }
   case 'manage-user-history':{requireAdmin();await query(db.rpc('manage_user_history',{p_id:text(input.id,36),p_patch:input.patch||{},p_delete:input.delete===true,p_actor:profile.id}));if(input.delete===true)await cleanupDriveFiles(db);return json({ok:true});}
   case 'prepare-members':{requireAdmin();const count=await query(db.rpc('prepare_registration_members',{p_rows:input.rows,p_actor:profile.id}));return json({count});}
   case 'create-registration-batch':{
    requireAdmin();const token=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
    const id=await query(db.rpc('create_registration_batch',{p_ids:memberIds(input.ids),p_expires:input.expires_at,p_hash:await hash(token),p_actor:profile.id}));
    await query(db.from('registration_batches').update({token_ciphertext:await sealRegistrationToken(token)}).eq('id',id));
    return json({id,url:financeLiffUrl(financeSite+'register.html#token='+token),expires_at:input.expires_at});
   }
   case 'delete-fund-category':{requireAdmin();await query(db.rpc('delete_fund_category',{p_name:text(input.name,100),p_actor:profile.id}));return json({ok:true});}
   case 'create-password-link':{
    requireAdmin();const target=await query(db.from('profiles').select('id,student_id,name').eq('id',text(input.id,36)).eq('active',true).is('deleted_at',null).single());
    const account=await db.auth.admin.getUserById(target.id);if(account.error||!account.data.user?.email)throw Error('ไม่พบบัญชีสมาชิก');
    const link=await db.auth.admin.generateLink({type:'recovery',email:account.data.user.email});
    if(link.error||!link.data.properties?.hashed_token)throw Error('สร้างลิงก์เปลี่ยนรหัสผ่านไม่สำเร็จ');
    await query(db.from('audit').insert({actor:profile.name,action:'สร้างลิงก์เปลี่ยนรหัสผ่าน: '+target.student_id}));
    return json({url:financeLiffUrl(financeSite+'reset-password.html#token_hash='+encodeURIComponent(link.data.properties.hashed_token)),student_id:target.student_id,name:target.name});
   }
   case 'create-member-invite':{
    requireAdmin();const token=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
    const id=await query(db.rpc('create_member_invite',{p_student:text(input.student_id,20),p_prefix:text(input.name_prefix,30),p_first:text(input.first_name,60),p_last:text(input.last_name,60),p_year:text(input.year,1),p_expires:input.expires_at,p_hash:await hash(token),p_actor:profile.id}));
    await query(db.from('member_invites').update({token_ciphertext:await sealRegistrationToken(token)}).eq('id',id));
    return json({id,url:financeLiffUrl(financeSite+'register.html#token='+token),expires_at:input.expires_at});
   }
   case 'list-member-invites':{
    requireAdmin();
    const [rows,batchRows]=await Promise.all([
     query(db.from('member_invites').select('id,student_id,name_prefix,first_name,last_name,expires_at,status,created_at,batch_id,year,token_ciphertext').order('created_at',{ascending:false}).limit(1000)),
     query(db.from('registration_batches').select('id,expires_at,created_at,created_by,token_ciphertext').order('created_at',{ascending:false}).limit(1000))
    ]);
    const invites=await Promise.all(rows.map(async(row:any)=>({...row,url:!row.batch_id&&row.token_ciphertext?financeLiffUrl(financeSite+'register.html#token='+await openRegistrationToken(row.token_ciphertext)):null,token_ciphertext:undefined})));
    const batches=await Promise.all(batchRows.map(async(row:any)=>({...row,url:row.token_ciphertext?financeLiffUrl(financeSite+'register.html#token='+await openRegistrationToken(row.token_ciphertext)):null,token_ciphertext:undefined})));
    return json({invites,batches});
   }
   case 'revoke-member-invite':{requireAdmin();await query(db.rpc('revoke_member_invite',{p_id:text(input.id,36),p_actor:profile.id}));return json({ok:true});}
   case 'revoke-registration-batch':{
    requireAdmin();const id=text(input.id,36);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw Error('รหัสลิงก์สมัครไม่ถูกต้อง');
    const revoked=await query(db.rpc('revoke_registration_batch',{p_id:id,p_actor:profile.id}));
    return json({ok:true,revoked});
   }
   case 'cleanup-preview':case 'cleanup-history':{
    requireAdmin();const months=Number(input.months);if(!['notifications','audit'].includes(input.kind)||!Number.isInteger(months)||months<1||months>120)throw new Error('เลือกชนิดข้อมูลและจำนวนเดือน 1–120');
    const confirmed=input.action==='cleanup-history';if(confirmed&&(input.confirmation!=='ลบข้อมูล'||typeof input.anchor!=='string'||!Number.isFinite(Date.parse(input.anchor))))throw new Error('กรุณาตรวจสอบจำนวนรายการและยืนยันก่อนลบ');
    const result=await query(db.rpc('clear_old_messages',{p_kind:input.kind,p_months:months,p_actor:profile.id,p_confirmed:confirmed,p_anchor:confirmed?input.anchor:null}));return json(result);
   }
   case 'publish-announcement':{requireAdmin();const title=text(input.title,120),body=String(input.body||'').trim();if(body.length>2000||(!body&&!file))throw Error('ระบุข้อความหรือแนบรูปประกาศ');let stored:string|null=null,published=false;try{if(file)stored=await uploadDrive(await validateImage(file),'announcement-'+crypto.randomUUID());const row=await query(db.from('web_announcements').insert({title,body,show_on_entry:input.show_on_entry===true,drive_file_id:stored,created_by:profile.id}).select('id').single());published=true;await query(db.from('audit').insert({actor:profile.name,action:'สร้างประกาศในเว็บ '+title}));return json({id:row.id});}catch(e){if(stored&&!published)await deleteDrive(stored);throw e}}
   case 'edit-announcement':{
    requireAdmin();
    const id=text(input.id,36),title=text(input.title,120),body=String(input.body||'').trim();
    if(body.length>2000)throw Error('ข้อความประกาศต้องไม่เกิน 2,000 ตัวอักษร');
    const current=await query(db.from('web_announcements').select('id,drive_file_id').eq('id',id).maybeSingle());
    if(!current)throw Error('ไม่พบประกาศนี้แล้ว กรุณาโหลดข้อมูลใหม่');
    if(!body&&!file&&!current.drive_file_id)throw Error('ระบุข้อความหรือแนบรูปประกาศ');
    let stored:string|null=null,updated=false;
    try{
     if(file)stored=await uploadDrive(await validateImage(file),'announcement-edit-'+crypto.randomUUID());
     const patch:any={title,body,show_on_entry:input.show_on_entry===true};
     if(stored)patch.drive_file_id=stored;
     await query(db.from('web_announcements').update(patch).eq('id',id).select('id').single());
     updated=true;
    }catch(e){if(stored&&!updated)await deleteDrive(stored);throw e}
    await query(db.from('audit').insert({actor:profile.name,action:'แก้ไขประกาศในเว็บ '+title,details:{announcement_id:id}}));
    return json({ok:true});
   }
   case 'announcement-entry-setting':{requireAdmin();if(typeof input.show_on_entry!=='boolean')throw Error('ข้อมูลไม่ถูกต้อง');await query(db.from('web_announcements').update({show_on_entry:input.show_on_entry}).eq('id',text(input.id,36)));return json({ok:true});}
   case 'dismiss-announcement':{await query(db.from('web_announcement_recipients').upsert({announcement_id:text(input.id,36),profile_id:profile.id,dismissed_at:new Date().toISOString()},{onConflict:'announcement_id,profile_id'}));return json({ok:true});}
   case 'delete-announcement':{requireAdmin();await query(db.from('web_announcements').delete().eq('id',text(input.id,36)));return json({ok:true});}
   case 'read-notification':{await query(db.from('notifications').update({seen_at:new Date().toISOString()}).eq('id',text(input.id,36)).eq('profile_id',profile.id));return json({ok:true});}
   case 'notice-state':{
    const id=text(input.id,36),kind=String(input.kind||''),state=String(input.state||'');
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)||!['notification','announcement','charge'].includes(kind)||!['read','dismiss'].includes(state))throw Error('ข้อมูลการแจ้งเตือนไม่ถูกต้อง');
    const stamp=new Date().toISOString(),field=state==='read'?'seen_at':'dismissed_at';
    if(kind==='notification'){
     const rows=await query(db.from('notifications').update({[field]:stamp}).eq('id',id).eq('profile_id',profile.id).is('dismissed_at',null).select('id'));
     if(!rows.length)throw Error('ไม่พบการแจ้งเตือนนี้แล้ว');
    }else if(kind==='announcement'){
     const exists=await query(db.from('web_announcements').select('id').eq('id',id).maybeSingle());if(!exists)throw Error('ไม่พบประกาศนี้แล้ว');
     const prior=await query(db.from('web_announcement_recipients').select('seen_at,dismissed_at').eq('announcement_id',id).eq('profile_id',profile.id).maybeSingle());
     await query(db.from('web_announcement_recipients').upsert({announcement_id:id,profile_id:profile.id,seen_at:field==='seen_at'?stamp:prior?.seen_at||null,dismissed_at:field==='dismissed_at'?stamp:prior?.dismissed_at||null},{onConflict:'announcement_id,profile_id'}));
    }else{
     const owned=await query(db.from('charges').select('id').eq('id',id).eq('profile_id',profile.id).is('deleted_at',null).maybeSingle());if(!owned)throw Error('ไม่พบรายการบิลนี้แล้ว');
     const prior=await query(db.from('charge_notice_states').select('seen_at,dismissed_at').eq('profile_id',profile.id).eq('charge_id',id).maybeSingle());
     await query(db.from('charge_notice_states').upsert({profile_id:profile.id,charge_id:id,seen_at:field==='seen_at'?stamp:prior?.seen_at||null,dismissed_at:field==='dismissed_at'?stamp:prior?.dismissed_at||null,updated_at:stamp},{onConflict:'profile_id,charge_id'}));
    }
    return json({ok:true,state});
   }
   case 'send-campaign':case 'process-campaign':{
    requireAdmin();const id=text(input.campaign_id,36);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw Error('รหัสชุดข้อความไม่ถูกต้อง');
    if(input.action==='send-campaign'){if(input.confirmation!=='ส่งข้อความ')throw Error('ยืนยันส่งข้อความก่อน');if(!['message','announcement','password'].includes(input.kind))throw Error('ประเภทข้อความไม่ถูกต้อง');await query(db.rpc('enqueue_campaign',{p_id:id,p_kind:input.kind,p_title:text(input.title,120),p_body:text(input.body,2000),p_members:memberIds(input.profile_ids),p_actor:profile.id}))}
    const jobs=await query(db.rpc('claim_campaign',{p_id:id,p_actor:profile.id}));for(let i=0;i<jobs.length;i+=5)await Promise.all(jobs.slice(i,i+5).map((n:any)=>deliverNotification(db,n)));
    const summary=await query(db.rpc('campaign_summary',{p_actor:profile.id,p_id:id}));if(!summary.length)throw Error('ไม่พบชุดข้อความ');return json({campaign:summary[0],processed:jobs.length});
   }
   case 'record-password-change':{
    const ip=(req.headers.get('x-forwarded-for')||'unknown').split(',').at(-1).trim();
    await query(db.from('account_security_events').insert({
     profile_id:profile.id,event_type:'password_changed',severity:'info',
     message:'เปลี่ยนรหัสผ่านสำเร็จจากหน้าโปรไฟล์',
     ip_hash:await hash(secret('SUPABASE_SERVICE_ROLE_KEY')+':finance-medtech:ip:'+ip)
    }));
    return json({ok:true});
   }
   case 'account-security-history':{
    let request=db.from('account_security_events').select('id,profile_id,event_type,severity,message,created_at').order('created_at',{ascending:false}).limit(isAdmin?100:50);
    if(!isAdmin)request=request.eq('profile_id',profile.id);
    const events=await query(request);
    let people=new Map();
    if(isAdmin){
     const ids=[...new Set(events.map((event:any)=>event.profile_id).filter(Boolean))];
     if(ids.length){
      const rows=await query(db.from('profiles').select('id,name,student_id').in('id',ids));
      people=new Map(rows.map((person:any)=>[person.id,{name:person.name,student_id:person.student_id}]));
     }
    }
    return json({events:events.map((event:any)=>({...event,member:event.profile_id?(people.get(event.profile_id)||null):null}))});
   }
   case 'presence':{
    if(input.online===false)await query(db.from('account_security_events').insert({profile_id:profile.id,event_type:'session_ended',severity:'info',message:'ออกจากระบบจากอุปกรณ์นี้'}));
    await query(db.from('profiles').update({last_seen_at:input.online===false?null:new Date().toISOString()}).eq('id',profile.id));
    return json({ok:true});
   }
   case 'admin-payment-records':{
    requireAdmin();
    const payments=await query(db.from('payments').select('id,profile_id,charge_id,amount,status,drive_file_id,trans_ref,source,note,verification,verification_method,reviewed_by,reviewed_at,created_at,deleted_at,charge_snapshot,member_snapshot').order('created_at',{ascending:false}).limit(500));
    const profileIds=[...new Set(payments.map((p:any)=>p.profile_id).filter(Boolean))];
    const chargeIds=[...new Set(payments.map((p:any)=>p.charge_id).filter(Boolean))];
    const [memberRows,chargeRows]=await Promise.all([
     profileIds.length?query(db.from('profiles').select('id,name,student_id').in('id',profileIds)):Promise.resolve([]),
     chargeIds.length?query(db.from('charges').select('id,round_id,round_snapshot').in('id',chargeIds)):Promise.resolve([])
    ]);
    const roundIds=[...new Set(chargeRows.map((c:any)=>c.round_id).filter(Boolean))];
    const roundRows=roundIds.length?await query(db.from('rounds').select('id,title').in('id',roundIds)):[];
    const memberMap=new Map(memberRows.map((p:any)=>[p.id,p]));
    const chargeMap=new Map(chargeRows.map((c:any)=>[c.id,c]));
    const roundMap=new Map(roundRows.map((r:any)=>[r.id,r]));
    for(const p of payments){
     p.profiles=memberMap.get(p.profile_id)||p.member_snapshot||null;
     const c=chargeMap.get(p.charge_id)||p.charge_snapshot||null;
     p.charges=c?{...c,rounds:roundMap.get(c.round_id)||c.round_snapshot||null}:null;
    }
    return json({payments});
   }
   case 'announcements-list':{return json({announcements:await loadAnnouncements(db,profile.id)});}
   case 'bootstrap':{
    await query(db.from('profiles').update({last_seen_at:new Date().toISOString()}).eq('id',profile.id));
    const signedAt=auth.data.user.last_sign_in_at;if(signedAt&&(!profile.last_login_at||Date.parse(signedAt)>Date.parse(profile.last_login_at)))await query(db.from('profiles').update({last_login_at:signedAt}).eq('id',profile.id));
    const preparedMembers=isAdmin?await query(db.from('member_invites').select('id,student_id,name_prefix,first_name,last_name,year').in('status',['draft','pending'])):[];
    const preparedBillAssignments=isAdmin?await query(db.from('prepared_bill_members').select('round_id,invite_id')):[];
    const preparedBillInviteIds=[...new Set(preparedBillAssignments.map((b:any)=>b.invite_id).filter(Boolean))];
    const preparedBillInvites=preparedBillInviteIds.length?await query(db.from('member_invites').select('id,student_id,status').in('id',preparedBillInviteIds).in('status',['draft','pending','processing'])):[];
    const activePreparedInviteIds=new Set(preparedBillInvites.map((i:any)=>i.id));
    const preparedBills=preparedBillAssignments.filter((b:any)=>activePreparedInviteIds.has(b.invite_id));
    const onlineUsers=isAdmin?await query(db.from('profiles').select('id,student_id,name,last_seen_at').eq('active',true).is('deleted_at',null).gte('last_seen_at',new Date(Date.now()-90000).toISOString()).order('last_seen_at',{ascending:false})):[];
    const recentLogins=isAdmin?await query(db.from('profiles').select('id,student_id,name,last_login_at').eq('active',true).is('deleted_at',null).not('last_login_at','is',null).order('last_login_at',{ascending:false}).limit(10)):[];
    await query(db.rpc('purge_trash',{p_all:false,p_actor:null}));
    const cleanupTask=Promise.allSettled([cleanupAuthAccounts(db,100),cleanupDriveFiles(db),cleanupShopProductFiles(db)]);
    const runtime=(globalThis as any).EdgeRuntime;if(runtime?.waitUntil)runtime.waitUntil(cleanupTask);else await cleanupTask;

    const rounds=await query(db.from('rounds').select('*').order('created_at'));
    const charges=await query(isAdmin?db.from('charges').select('*'):db.from('charges').select('*').eq('profile_id',profile.id));
    const totals=await query(db.rpc('charge_totals',{p_ids:charges.map((c:any)=>c.id)}));for(const c of charges)Object.assign(c,totals.find((t:any)=>t.id===c.id)||{});
    const allPayments=await query(db.from('payments').select('id,charge_id,profile_id,amount,status,drive_file_id,trans_ref,source,verification_method,note,reviewed_at,created_at,deleted_at,review_stage,review_cleared_at,charge_snapshot,member_snapshot').order('created_at'));
    const allIncomes=await query(db.from('manual_incomes').select('*').order('received_on',{ascending:false}));
    const allExpenses=await query(db.from('expenses').select('*').order('spent_on',{ascending:false}));
    const accounts=await query(isAdmin?db.from('line_accounts').select('profile_id,line_user_id,oa_friend_added_at,oa_friend_checked_at,oa_friend_check_status,oa_friend_check_error'):db.from('line_accounts').select('profile_id').eq('profile_id',profile.id));
    const profiles=(await query(isAdmin?db.from('profiles').select('id,student_id,name,year,role,active,deleted_at,phone,contact_email,profile_note'):db.from('profiles').select('id,student_id,name,year,role,active,deleted_at,phone,contact_email,profile_note').eq('id',profile.id))).map((p:any)=>{const lineAccount=accounts.find((a:any)=>a.profile_id===p.id);if(!isAdmin)delete p.profile_note;return {...p,line_linked:!!lineAccount,...(isAdmin?{line_user_id:lineAccount?.line_user_id||'',line_friend_added_at:lineAccount?.oa_friend_added_at||null,line_friend_checked_at:lineAccount?.oa_friend_checked_at||null,line_friend_check_status:lineAccount?.oa_friend_check_status||null,line_friend_check_error:lineAccount?.oa_friend_check_error||null}:{})}});
    const notifications=await query(db.from('notifications').select('id,profile_id,title,body,status,created_at,message_kind,campaign_id,seen_at,dismissed_at').eq('profile_id',profile.id).is('dismissed_at',null).order('created_at',{ascending:false}).limit(500));
    const announcements=input.skip_announcements===true?undefined:await loadAnnouncements(db,profile.id);
    const chargeNoticeStates=await query(db.from('charge_notice_states').select('charge_id,seen_at,dismissed_at').eq('profile_id',profile.id));
    const campaigns=isAdmin?await query(db.rpc('campaign_summary',{p_actor:profile.id,p_id:null})):[];
    const audit=isAdmin?await query(db.from('audit').select('*').order('created_at',{ascending:false}).limit(200)):[];
    const paymentQrs=await query(db.from('payment_qrs').select('id,amount_cents,image_url').order('amount_cents'));
    const settings=await query(db.from('site_settings').select('data').eq('id',true).single());
    const expenseTotal=allExpenses.filter((e:any)=>!e.voided&&!e.deleted_at&&(e.workflow_status||'settled')==='settled').reduce((s:number,e:any)=>s+Number(e.amount),0),income=allIncomes.filter((i:any)=>!i.deleted_at&&(i.workflow_status||'settled')==='settled').reduce((s:number,i:any)=>s+Number(i.amount),0);
    const incomes=isAdmin?allIncomes:allIncomes.map(({created_by,...i}:any)=>i);
    const expenses=isAdmin?allExpenses:allExpenses.map(({created_by,...e}:any)=>e);
    // Expose only aggregate bill receipts, never other members' payment evidence or IDs.
    const collectionCharges=isAdmin?charges:await query(db.from('charges').select('id,round_id,round_snapshot'));
    const collectionMap=new Map<string,any>();
    for(const p of allPayments.filter((p:any)=>p.status==='approved'&&!p.deleted_at)){
     const c=collectionCharges.find((c:any)=>c.id===p.charge_id)||p.charge_snapshot;
     const rid=c?.round_id||c?.round_snapshot?.id||'archived';const r=rounds.find((r:any)=>r.id===rid)||c?.round_snapshot;
     const g=collectionMap.get(rid)||{id:rid,title:r?.title||'บิลที่เก็บถาวร',amount:0,count:0,last_at:null};g.amount+=Number(p.amount);g.count++;const at=p.reviewed_at||p.created_at;if(!g.last_at||at>g.last_at)g.last_at=at;collectionMap.set(rid,g);
    }
    const fundCollections=[...collectionMap.values()];
    // Minimal public display summary: no full IDs, names, amounts or evidence.
    const payerCharges=await query(db.from('charges').select('id,profile_id,round_id').is('deleted_at',null));
    const openRoundIds=new Set(rounds.filter((r:any)=>!r.deleted_at&&!r.archived).map((r:any)=>r.id));
    const validUuid=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    const candidateCharges=payerCharges.filter((c:any)=>openRoundIds.has(c.round_id)&&validUuid(c.profile_id));
    const candidateProfileIds=[...new Set(candidateCharges.map((c:any)=>c.profile_id))];
    const eligibleProfiles=candidateProfileIds.length?await query(db.from('profiles').select('id,student_id,name,role,active,deleted_at').in('id',candidateProfileIds).eq('role','member').eq('active',true).is('deleted_at',null)):[];
    const eligibleProfileById=new Map(eligibleProfiles.map((p:any)=>[p.id,p]));
    const eligibleCharges=candidateCharges.filter((c:any)=>eligibleProfileById.has(c.profile_id));
    const personKey=(person:any,prefix='profile')=>{const sid=String(person?.student_id||'').trim();return sid?'student:'+sid:prefix+':'+String(person?.id||'');};
    const payerTotals=eligibleCharges.length?await query(db.rpc('charge_totals',{p_ids:eligibleCharges.map((c:any)=>c.id)})):[];
    const approvedByCharge=new Map<string,{amount:number,at:string}>();
    for(const p of allPayments){if(p.status!=='approved'||p.deleted_at||!p.charge_id)continue;const prior=approvedByCharge.get(p.charge_id)||{amount:0,at:''};prior.amount+=Number(p.amount);const at=p.reviewed_at||p.created_at;if(at>prior.at)prior.at=at;approvedByCharge.set(p.charge_id,prior);}
    const chargeIsPaid=(c:any)=>{const receipt=approvedByCharge.get(c.id),total=payerTotals.find((t:any)=>t.id===c.id);return !!receipt&&!!total&&Math.round(receipt.amount*100)>=Math.round(Number(total.total_amount)*100);};
    const personPaymentProgress=new Map<string,{complete:boolean,latest:string}>();
    for(const c of eligibleCharges){
     const receipt=approvedByCharge.get(c.id),complete=chargeIsPaid(c);
     const prior=personPaymentProgress.get(c.profile_id)||{complete:true,latest:''};
     prior.complete=prior.complete&&complete;
     if(receipt?.at&&receipt.at>prior.latest)prior.latest=receipt.at;
     personPaymentProgress.set(c.profile_id,prior);
    }
    const latestByPerson=new Map([...personPaymentProgress].filter(([,p])=>p.complete&&p.latest).map(([id,p])=>[id,p.latest]));
    const payerProfiles=eligibleProfiles.filter((p:any)=>latestByPerson.has(p.id));
    payerProfiles.sort((a:any,b:any)=>(latestByPerson.get(a.id)||'').localeCompare(latestByPerson.get(b.id)||'')||a.id.localeCompare(b.id));
    const waitingAssignments=isAdmin?preparedBills:await query(db.from('prepared_bill_members').select('round_id,invite_id'));
    const waitingIds=[...new Set(waitingAssignments.filter((b:any)=>openRoundIds.has(b.round_id)).map((b:any)=>b.invite_id).filter(validUuid))];
    const waitingPeople=waitingIds.length?await query(db.from('member_invites').select('id,student_id').in('id',waitingIds).in('status',['draft','pending','processing'])):[];
    const waitingPeopleById=new Map(waitingPeople.map((p:any)=>[p.id,p]));
    const registeredPersonKeys=new Set(eligibleProfiles.map((p:any)=>personKey(p)));
    const waitingPersonKeys=new Set<string>();
    for(const person of waitingPeople){const key=personKey(person,'invite');if(!registeredPersonKeys.has(key))waitingPersonKeys.add(key);}
    const assignedCount=registeredPersonKeys.size+waitingPersonKeys.size;
    const roundPeople=new Map<string,Map<string,{charges:any[]}>>();
    for(const c of eligibleCharges){
     const person=eligibleProfileById.get(c.profile_id),key=personKey(person);
     const people=roundPeople.get(c.round_id)||new Map<string,{charges:any[]}>();
     const group=people.get(key)||{charges:[]};group.charges.push(c);people.set(key,group);roundPeople.set(c.round_id,people);
    }
    const roundWaiting=new Map<string,Map<string,any>>();
    for(const assignment of waitingAssignments){
     if(!openRoundIds.has(assignment.round_id))continue;
     const person=waitingPeopleById.get(assignment.invite_id);if(!person)continue;
     const key=personKey(person,'invite'),registered=roundPeople.get(assignment.round_id);
     if(registered?.has(key))continue;
     const people=roundWaiting.get(assignment.round_id)||new Map<string,any>();people.set(key,person);roundWaiting.set(assignment.round_id,people);
    }
    const roundIds=new Set([...roundPeople.keys(),...roundWaiting.keys()]);
    const billProgress=[...roundIds].map(round_id=>{
     const people=roundPeople.get(round_id)||new Map<string,{charges:any[]}>(),waiting=roundWaiting.get(round_id)||new Map<string,any>();
     let paid=0;for(const person of people.values())if(person.charges.length&&person.charges.every(chargeIsPaid))paid++;
     const waitingCount=waiting.size,total=people.size+waitingCount;
     return {round_id,paid,waiting:waitingCount,total,unpaid:Math.max(0,total-paid),complete:total>0&&waitingCount===0&&paid===total};
    });
    const recentPayers={assigned:assignedCount,waiting:waitingPersonKeys.size,total:payerProfiles.length,people:payerProfiles.slice(0,10).map((p:any)=>({suffix:String(p.student_id||'—').slice(-2),initial:Array.from(String(p.name||'สมาชิก').trim())[0]||'ส'}))};

    const visiblePayments=(isAdmin?allPayments:allPayments.filter((p:any)=>p.profile_id===profile.id));
    const activeRounds=rounds.filter((r:any)=>!r.deleted_at),activeProfiles=profiles.filter((p:any)=>!p.deleted_at);
    const activeCharges=charges.filter((c:any)=>!c.deleted_at&&activeRounds.some((r:any)=>r.id===c.round_id)&&activeProfiles.some((p:any)=>p.id===c.profile_id));
    const trashedShopProducts=isAdmin?await query(db.from('shop_products').select('*').not('deleted_at','is',null).order('deleted_at',{ascending:false}).limit(500)):[];
    const trash=isAdmin?{member:profiles.filter((p:any)=>p.deleted_at),round:rounds.filter((r:any)=>r.deleted_at),charge:charges.filter((c:any)=>c.deleted_at),payment:allPayments.filter((p:any)=>p.deleted_at),income:allIncomes.filter((i:any)=>i.deleted_at),expense:allExpenses.filter((e:any)=>e.deleted_at),shop_product:trashedShopProducts}:{};
    const refCharges=[...charges,...(isAdmin?allPayments:visiblePayments).filter((p:any)=>!p.charge_id&&p.charge_snapshot).map((p:any)=>p.charge_snapshot)].map((c:any)=>({...c,round_id:c.round_id||c.round_snapshot?.id,profile_id:c.profile_id||c.profile_snapshot?.id}));
    const refRounds=[...rounds,...refCharges.filter((c:any)=>c.round_snapshot&&!rounds.some((r:any)=>r.id===c.round_snapshot.id)).map((c:any)=>c.round_snapshot)];
    const refProfiles=[...profiles,...refCharges.map((c:any)=>c.profile_snapshot).filter(Boolean),...(isAdmin?allPayments:visiblePayments).map((p:any)=>p.member_snapshot).filter(Boolean)];
    for(const p of allPayments){p.charge_id??=p.charge_snapshot?.id;p.profile_id??=p.member_snapshot?.id;delete p.charge_snapshot;delete p.member_snapshot}
    const legacyQuery=db.from('legacy_payments').select('id,student_id,profile_id,title,amount,paid_at,original_status,drive_file_id,evidence_state').order('paid_at',{ascending:false});const legacyPayments=await query(isAdmin?legacyQuery:legacyQuery.eq('profile_id',profile.id));
    return json({profile:profiles.find((p:any)=>p.id===profile.id),data:{shop_orders:await query((isAdmin?db.from('shop_orders').select('*').is('deleted_at',null).eq('checkout_draft',false):db.from('shop_orders').select('*').is('deleted_at',null).eq('checkout_draft',false).eq('profile_id',profile.id)).order('created_at',{ascending:false}).limit(100)),online_users:onlineUsers,prepared_members:preparedMembers,prepared_bills:preparedBills,bill_progress:billProgress,recent_logins:recentLogins,legacy_payments:legacyPayments,recent_payers:recentPayers,fund_monthly:fundMonthly([],allIncomes,allExpenses),fund_collections:fundCollections,campaigns,...(announcements===undefined?{}:{announcements}),payment_qrs:paymentQrs,settings:settings.data,rounds:activeRounds,charges:activeCharges,profiles:activeProfiles,payments:visiblePayments.filter((p:any)=>!p.deleted_at),incomes:incomes.filter((i:any)=>!i.deleted_at),expenses:expenses.filter((e:any)=>!e.deleted_at),references:{rounds:refRounds,charges:refCharges,profiles:refProfiles},trash,notifications,charge_notice_states:chargeNoticeStates,audit,fund_totals:{income,expense:expenseTotal}}});
   }
   case 'storage-delete':{requireAdmin();if(input.confirmation!=='ลบรูปถาวร')throw Error('ยืนยันลบรูปถาวรก่อน');await deleteEvidenceByAdmin(db,text(input.path,100),profile.name);return json({ok:true});}
   case 'replace-evidence':{requireAdmin();const kinds:any={'payment':['payments','drive_file_id'],'expense':['expenses','drive_file_id'],'expense-receipt':['expenses','receipt_file_id'],'income':['manual_incomes','drive_file_id'],'income-receipt':['manual_incomes','receipt_file_id']};const target=kinds[input.kind];if(!target)throw Error('ประเภทรายการไม่ถูกต้อง');const record=await query(db.from(target[0]).select('id,deleted_at').eq('id',text(input.id,36)).single());if(record.deleted_at)throw Error('กู้คืนรายการก่อนอัปโหลดหลักฐาน');const image=input.kind.endsWith('receipt')?await validateReceipt(file):await validateImage(file);const stored=await uploadDrive(image,input.kind+'-replacement-'+record.id);try{await query(db.from(target[0]).update({[target[1]]:stored}).eq('id',record.id));}catch(e){await deleteDrive(stored);throw e}await query(db.from('audit').insert({actor:profile.name,action:'เปลี่ยนหลักฐาน '+input.kind+' '+record.id}));return json({ok:true});}
   case 'storage-overview':{requireAdmin();const page=Number(input.page||0);if(!Number.isInteger(page)||page<0||page>100000)throw Error('หน้าไม่ถูกต้อง');return json(await evidenceOverview(db,page));}
   case 'storage-maintain':{requireAdmin();return json(await maintainEvidence(db));}
   case 'storage-settings':{requireAdmin();const mb=Number(input.budget_mb);if(!Number.isInteger(mb)||mb<100||mb>102400||typeof input.auto_cleanup!=='boolean')throw Error('กำหนดพื้นที่ 100–102400 MB');await query(db.from('evidence_storage_settings').update({budget_bytes:mb*1048576,auto_cleanup:input.auto_cleanup}).eq('id',true));await query(db.from('audit').insert({actor:profile.name,action:`ตั้งพื้นที่หลักฐาน ${mb} MB · ลบอัตโนมัติ ${input.auto_cleanup?'เปิด':'ปิด'}`}));return json({ok:true});}
   case 'drive-health':{requireAdmin();return json(await driveHealth());}
   case 'set-fund-workflow':{requireAdmin();await query(db.rpc('set_fund_workflow',{p_kind:input.kind,p_id:text(input.id,36),p_status:input.status,p_label:String(input.label||'').slice(0,80),p_actor:profile.id}));return json({ok:true});}
   case 'import-bill-income':{
    requireAdmin();const rid=text(input.round_id,36),r=await query(db.from('rounds').select('id,title').eq('id',rid).is('deleted_at',null).single());
    const cs=await query(db.from('charges').select('id,profile_id,amount').eq('round_id',rid).is('deleted_at',null));
    const ps=cs.length?await query(db.from('payments').select('charge_id,profile_id,amount').in('charge_id',cs.map((c:any)=>c.id)).eq('status','approved').is('deleted_at',null)):[];
    const sums=new Map<string,number>();for(const p of ps)sums.set(p.charge_id,(sums.get(p.charge_id)||0)+Number(p.amount));
    const collected=ps.reduce((n:number,p:any)=>n+Number(p.amount),0),penalties=cs.reduce((n:number,c:any)=>n+Math.max(0,(sums.get(c.id)||0)-Number(c.amount)),0);
    const snapshot={title:r.title,paid_people:new Set(ps.map((p:any)=>p.profile_id)).size,principal:Math.round((collected-penalties)*100)/100,penalties:Math.round(penalties*100)/100,collected:Math.round(collected*100)/100,captured_at:new Date().toISOString()};
    if(collected<=0)throw Error('บิลนี้ยังไม่มีการชำระที่ยืนยันแล้ว');
    const patch={title:text(input.title||'รับเงินจากบิล '+r.title,120),category:text(input.category||'เงินเก็บประจำเดือน',100),amount:amount(input.amount),received_on:day(input.received_on),received_time:clock(input.received_time),responsible_name:text(input.responsible_name||profile.name,120),note:String(input.note||'').slice(0,500),reason:input.id?text(input.reason,500):'นำรายรับจากบิลเข้ากองกลาง'};
    const id=await query(db.rpc('save_bill_fund_income',{p_round:rid,p_id:input.id||null,p_patch:patch,p_snapshot:snapshot,p_actor:profile.id}));return json({ok:true,id});
   }
   case 'save-finance-gallery':{
    requireAdmin();const kind=text(input.kind,10);if(!['income','expense'].includes(kind))throw Error('ชนิดรายการไม่ถูกต้อง');
    const patch:any={title:text(input.title,120),category:text(input.category,100),amount:amount(input.amount),responsible_name:text(input.responsible_name||profile.name,120),note:String(input.note||'').slice(0,500),reason:input.id?text(input.reason,500):'เพิ่มรายการการเงิน',voided:input.voided===true};
    if(kind==='income'){patch.received_on=day(input.received_on);patch.received_time=clock(input.received_time)}else{patch.spent_on=day(input.spent_on);patch.spent_time=clock(input.spent_time)}
    const id=input.id?text(input.id,36):null,request=text(input.request_key,36),uploads:any[]=[];
    if(galleryFiles.length+galleryReceipts.length>20)throw Error('แนบได้ครั้งละไม่เกิน 20 ไฟล์ สามารถเพิ่มต่อในครั้งถัดไปได้');
    // Validate the entire batch before uploading any file.
    const validated=[];for(const f of galleryFiles)validated.push({file:await validateImage(f),kind:'slip'});for(const f of galleryReceipts)validated.push({file:await validateReceipt(f),kind:'receipt'});
    try{for(const v of validated){const file_id=await uploadDrive(v.file,'finance-gallery-'+crypto.randomUUID());uploads.push({file_id,kind:v.kind,name:v.file.name.slice(0,200),mime_type:v.file.type})}
     const result=await query(db.rpc('save_finance_gallery',{p_kind:kind,p_id:id,p_patch:patch,p_files:uploads,p_actor:profile.id,p_request:request}));
     if(result.reused)for(const f of uploads)await deleteDrive(f.file_id);
     return json({ok:true,...result});
    }catch(e){for(const f of uploads){try{await deleteDrive(f.file_id)}catch{}}throw e}
   }
   case 'save-income':{
    requireAdmin();const patch:any={request_key:input.request_key||null,responsible_name:text(input.responsible_name||profile.name,120),title:text(input.title,120),category:text(input.category,100),amount:amount(input.amount),received_on:day(input.received_on),received_time:clock(input.received_time),note:String(input.note||'').slice(0,500),reason:input.id?text(input.reason,500):'เพิ่มรายรับ'};
    if(input.id&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.id))throw new Error('รหัสรายการไม่ถูกต้อง');
    if(!input.id&&input.request_key){const existing=await query(db.from('manual_incomes').select('id').eq('created_by',profile.id).eq('request_key',input.request_key).maybeSingle());if(existing)return json({ok:true,id:existing.id});}
    const uploaded:string[]=[];try{if(file){patch.drive_file_id=await uploadDrive(await validateImage(file),`income-${crypto.randomUUID()}`);uploaded.push(patch.drive_file_id)}if(receiptFile){patch.receipt_file_id=await uploadDrive(await validateReceipt(receiptFile),`income-receipt-${crypto.randomUUID()}`);uploaded.push(patch.receipt_file_id)}await query(db.rpc('save_manual_income',{p_id:input.id||null,p_patch:patch,p_actor:profile.id}))}catch(e){for(const id of uploaded)await deleteDrive(id);throw e}return json({ok:true});
   }
   case 'purge-trash':{
    requireAdmin();if(input.confirmation!=='ลบถาวร')throw new Error('ยืนยันลบถาวรก่อนดำเนินการ');const count=await query(db.rpc('purge_trash',{p_all:true,p_actor:profile.id}));const authCleanup=await cleanupAuthAccounts(db);await maintainEvidence(db);await cleanupDriveFiles(db);await cleanupShopProductFiles(db);if(authCleanup.pending)throw Error('ลบข้อมูลในถังขยะแล้ว แต่ยังลบบัญชีเข้าสู่ระบบไม่ครบ กรุณากดล้างถังขยะซ้ำเพื่อลองอีกครั้ง');return json({ok:true,count,authCleanup});
   }
   case 'delete-records':{
    requireAdmin();const entity=text(input.entity,20);if(!['member','round','charge','payment','expense','income','shop_product'].includes(entity)||!Array.isArray(input.ids)||!input.ids.length||input.ids.length>500||typeof input.deleted!=='boolean')throw new Error('ข้อมูลรายการไม่ถูกต้อง');
    const ids=input.ids.map((id:unknown)=>{const s=text(id,36);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))throw new Error('รหัสรายการไม่ถูกต้อง');return s});
    const reason=text(input.reason,500);
    if(entity==='shop_product'){
     if(input.deleted!==false)throw Error('สินค้าสามารถลบได้จากหน้าจัดการสินค้าเท่านั้น');
     for(const id of ids){const restored=await query(db.from('shop_products').update({deleted_at:null,active:false}).eq('id',id).not('deleted_at','is',null).select('id').maybeSingle());if(!restored)throw Error('ไม่พบสินค้าที่อยู่ในถังขยะแล้ว');await query(db.from('audit').insert({actor:profile.name,action:'กู้คืนสินค้า '+id,details:{reason}}))}
     return json({ok:true});
    }
    await query(db.rpc('delete_records',{p_entity:entity,p_ids:ids,p_deleted:input.deleted,p_reason:reason,p_actor:profile.id}));return json({ok:true});
   }
   case 'edit-self':return json({error:'ข้อมูลโปรไฟล์แก้ไขได้โดยแอดมินเท่านั้น'},403);
   case 'add-fund-category':{requireAdmin();const result=await query(db.rpc('add_fund_category',{p_name:text(input.name,100),p_actor:profile.id}));return json({ok:true,result});}
   case 'set-line-destination':{requireAdmin();const lineId=text(input.line_user_id,33);if(!/^U[0-9a-f]{32}$/.test(lineId))throw Error('LINE User ID ไม่ถูกต้อง');await query(db.rpc('set_line_destination',{p_profile:input.id,p_line_user:lineId,p_actor:profile.id,p_reason:text(input.reason,500)}));return json({ok:true});}
   case 'unlink-line':{
    requireAdmin();const target=await query(db.from('profiles').select('id,student_id').eq('id',input.id).is('deleted_at',null).single());await query(db.from('line_accounts').delete().eq('profile_id',target.id));await query(db.from('line_link_codes').delete().eq('profile_id',target.id));await query(db.from('audit').insert({actor:profile.name,action:'ยกเลิกการเชื่อม LINE '+target.student_id}));return json({ok:true});
   }
   case 'save-payment-qr':{
    requireAdmin();const n=input.amount===''||input.amount==null?0:Number(input.amount);
    if(!Number.isFinite(n)||n<=0||n>1000000||Math.abs(n*100-Math.round(n*100))>1e-6)throw new Error('ยอด QR ไม่ถูกต้อง');
    const image=await validateImage(file);if(image.size>1024*1024)throw new Error('QR ต้องไม่เกิน 1 MB');
    const bytes=new Uint8Array(await image.arrayBuffer());let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);
    await query(db.rpc('manage_payment_qr',{p_cents:Math.round(n*100),p_image:`data:${image.type};base64,${btoa(binary)}`,p_delete:false,p_actor:profile.id}));return json({ok:true});
   }
   case 'delete-payment-qr':{
    requireAdmin();const n=Number(input.amount_cents);if(!Number.isInteger(n)||n<0||n>100000000)throw new Error('ยอด QR ไม่ถูกต้อง');
    await query(db.rpc('manage_payment_qr',{p_cents:n,p_image:null,p_delete:true,p_actor:profile.id}));return json({ok:true});
   }
   case 'save-festival':{
    requireAdmin();const s=input.festival||{};
    if(!['none','christmas','songkran','halloween','valentine','loykrathong','exams'].includes(s.theme))throw Error('ธีมไม่ถูกต้อง');
    const start=s.start?day(s.start):'',end=s.end?day(s.end):'',start_time=clock(s.start_time),end_time=clock(s.end_time);
    if(start&&end&&(end+'T'+(end_time||'23:59'))<(start+'T'+(start_time||'00:00')))throw Error('วันสิ้นสุดต้องไม่ก่อนวันเริ่มต้น');
    for(const key of ['costumes','decorations','motion'])if(typeof s[key]!=='boolean')throw Error('ตัวเลือกธีมไม่ถูกต้อง');
    await query(db.rpc('save_settings',{p_values:{festival:{theme:s.theme,start,end,start_time,end_time,costumes:s.costumes,decorations:s.decorations,motion:s.motion}},p_actor:profile.id}));return json({ok:true});
   }
   case 'save-settings':{
    requireAdmin();const s=input.settings||{},value:any={siteName:text(s.siteName,80),bankName:text(s.bankName,120),accountName:text(s.accountName,120),accountNumber:text(s.accountNumber,40),lineOaUrl:String(s.lineOaUrl||''),paymentQrUrl:String(s.paymentQrUrl||'')};
    if(value.lineOaUrl&&!/^https:\/\/(lin\.ee|line\.me)\//.test(value.lineOaUrl))throw new Error('ลิงก์ LINE ต้องมาจาก lin.ee หรือ line.me');
    if(file){const image=await validateImage(file);if(image.size>1024*1024)throw new Error('QR ต้องไม่เกิน 1 MB');const bytes=new Uint8Array(await image.arrayBuffer());let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);value.paymentQrUrl=`data:${image.type};base64,${btoa(binary)}`}
    else if(value.paymentQrUrl!=='./payment-qr.png'&&!/^https:\/\//.test(value.paymentQrUrl)&&!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value.paymentQrUrl))throw new Error('URL QR ไม่ถูกต้อง');
    if(value.paymentQrUrl.length>1500000)throw new Error('QR ใหญ่เกินไป');
    await query(db.rpc('save_settings',{p_values:value,p_actor:profile.id}));return json({ok:true});
   }
   case 'edit-record':{
    requireAdmin();const entity=text(input.entity,20),s=input.patch||{};let patch:any;
    if(entity==='member'){if(!['member','admin'].includes(s.role)||typeof s.active!=='boolean'||!['1','2','3','4',''].includes(String(s.year)))throw new Error('สิทธิ์ สถานะ หรือชั้นปีไม่ถูกต้อง');patch={name:text(s.name,120),year:String(s.year),role:s.role,active:s.active,phone:String(s.phone||'').slice(0,30),contact_email:String(s.contact_email||'').slice(0,254),profile_note:String(s.profile_note||'').slice(0,1000)}}
    else if(entity==='round'){if(typeof s.archived!=='boolean')throw new Error('สถานะไม่ถูกต้อง');patch={title:text(s.title,120),description:String(s.description||'').slice(0,1000),amount:amount(s.amount),due_date:day(s.due_date),due_time:clock(s.due_time),archived:s.archived,profile_ids:memberIds(s.profile_ids),penalty_enabled:s.penalty_enabled===true,penalty_per_day:s.penalty_enabled===true?amount(s.penalty_per_day):0,penalty_max:s.penalty_enabled===true&&s.penalty_max!=null?amount(s.penalty_max):null}}
    else if(entity==='expense'){if(typeof s.voided!=='boolean')throw new Error('สถานะไม่ถูกต้อง');patch={responsible_name:text(s.responsible_name||profile.name,120),title:text(s.title,120),category:text(s.category,100),amount:amount(s.amount),spent_on:day(s.spent_on),spent_time:clock(s.spent_time),note:String(s.note||'').slice(0,500),voided:s.voided,reason:text(s.reason,500)}}
    else if(entity==='payment')patch={note:String(s.note||'').slice(0,500),reason:text(s.reason,500)};
    else if(entity==='charge')patch={amount:amount(s.amount),reason:text(s.reason,500)};
    else throw new Error('ชนิดรายการไม่ถูกต้อง');
    const table={member:'profiles',round:'rounds',charge:'charges',payment:'payments',expense:'expenses'}[entity];const prior=await query(db.from(table!).select(entity==='charge'?'id,amount,profile_id,round_id':'id').eq('id',input.id).is('deleted_at',null).single());
    let driveId:string|undefined,receiptId:string|undefined;if(file){if(!['expense','charge'].includes(entity))throw new Error('รายการนี้ไม่รองรับไฟล์');const image=await validateImage(file);driveId=await uploadDrive(image,`${entity}-edit-${crypto.randomUUID()}.${image.type.split('/')[1]}`);patch.drive_file_id=driveId}
    try{if(receiptFile){if(entity!=='expense')throw Error('รายการนี้ไม่รองรับใบเสร็จ');receiptId=await uploadDrive(await validateReceipt(receiptFile),`expense-receipt-${crypto.randomUUID()}`);patch.receipt_file_id=receiptId}await query(entity==='charge'&&driveId?db.rpc('admin_bill_with_evidence',{p_charge:text(input.id,36),p_actor:profile.id,p_file:driveId,p_patch:patch}):db.rpc('manage_record',{p_entity:entity,p_id:text(input.id,36),p_patch:patch,p_actor:profile.id}))}catch(e){if(driveId)await deleteDrive(driveId);if(receiptId)await deleteDrive(receiptId);throw e}
    let lineNotification='not_requested';
    if(entity==='charge'&&input.notify_line===true&&Number(prior.amount)!==Number(patch.amount)){const bill=await query(db.from('rounds').select('title').eq('id',prior.round_id).maybeSingle());const body=`finance MEDTECH\nมีการเปลี่ยนแปลงยอดบิลรายบุคคล\nรายการ: ${bill?.title||'บิล'}\nยอดเดิม: ${Number(prior.amount).toFixed(2)} บาท\nยอดใหม่: ${Number(patch.amount).toFixed(2)} บาท\nเหตุผล: ${patch.reason}`;try{lineNotification=await notify(db,prior.profile_id,body,'bill_updated','ปรับยอดบิลรายบุคคล');if(lineNotification!=='sent')console.warn('Bill update LINE delivery status',lineNotification)}catch(error){lineNotification='failed';console.warn('Bill update LINE notification could not be queued',error)}}
    return json({ok:true,line_notification:lineNotification});
   }
   case 'change-student-id':{
    requireAdmin();const sid=text(input.student_id,20);if(!/^\d{5,20}$/.test(sid))throw new Error('รหัสนักศึกษาไม่ถูกต้อง');const target=await query(db.from('profiles').select('id,student_id,role').eq('id',input.id).is('deleted_at',null).single());
    if(target.student_id===sid)return json({ok:true});const duplicate=await query(db.from('profiles').select('id').eq('student_id',sid).maybeSingle());if(duplicate)throw new Error('รหัสนี้มีบัญชีแล้ว');
    const domain=Deno.env.get('STUDENT_EMAIL_DOMAIN')||'students.finance-medtech.invalid',loginChange=await changeStudentLogin(db,target.id,sid,domain);
    try{await query(db.from('profiles').update({student_id:sid}).eq('id',target.id))}catch(e){const rollback=await db.auth.admin.updateUserById(target.id,{email:loginChange.oldEmail,email_confirm:true});if(rollback.error)throw new Error('ข้อมูลเข้าสู่ระบบเปลี่ยนแล้ว แต่บันทึกรหัสไม่สำเร็จ กรุณาติดต่อผู้ดูแลระบบ');throw e}
    await query(db.from('audit').insert({actor:profile.name,action:'เปลี่ยนรหัสนักศึกษา',details:{profile_id:target.id,before:target.student_id,after:sid,retired_login_user_id:loginChange.retiredId}}));return json({ok:true});
   }
   case 'reset-password':{requireAdmin();throw Error('กรุณาสร้างลิงก์ให้สมาชิกตั้งรหัสผ่านเอง');}
   case 'import-members':{
    requireAdmin();if(!Array.isArray(input.rows)||!input.rows.length||input.rows.length>25)throw new Error('นำเข้าได้ครั้งละ 1–25 คน');
    const seen=new Set<string>();const rows=input.rows.map((r:any)=>{const sid=text(r.student_id,20),password=text(r.password,128),name=text(r.name,120),year=text(r.year,1);if(!/^\d{5,20}$/.test(sid)||password.length<6||!['1','2','3','4'].includes(year)||seen.has(sid))throw new Error('ตรวจรหัสนักศึกษา ชั้นปี รหัสผ่าน และข้อมูลซ้ำใน CSV');seen.add(sid);return {sid,password,name,year}});
    const results=[];for(const r of rows){const existing=await query(db.from('profiles').select('id').eq('student_id',r.sid).maybeSingle());if(existing){results.push({student_id:r.sid,status:'skipped',message:'มีบัญชีอยู่แล้ว'});continue}
     const {data,error}=await db.auth.admin.createUser({email:`${r.sid}@${Deno.env.get('STUDENT_EMAIL_DOMAIN')||'students.finance-medtech.invalid'}`,password:r.password,email_confirm:true});if(error){results.push({student_id:r.sid,status:'failed',message:'สร้างบัญชีไม่สำเร็จ'});continue}
     try{await query(db.from('profiles').insert({id:data.user!.id,student_id:r.sid,name:r.name,year:r.year,role:'member'}));await query(db.from('audit').insert({actor:profile.name,action:'นำเข้าสมาชิก CSV '+r.sid}));results.push({student_id:r.sid,status:'created',message:'เพิ่มแล้ว'})}catch{await db.auth.admin.deleteUser(data.user!.id);results.push({student_id:r.sid,status:'failed',message:'บันทึกข้อมูลไม่สำเร็จ'})}
    }return json({results});
   }
   case 'assign-round':{
    requireAdmin();const r=await query(db.from('rounds').select('*').eq('id',input.round_id).eq('archived',false).is('deleted_at',null).single());const p=await query(db.from('profiles').select('id,student_id').eq('id',input.profile_id).eq('role','member').eq('active',true).is('deleted_at',null).single());
    await query(db.from('charges').insert({profile_id:p.id,round_id:r.id,amount:r.amount}));await query(db.from('audit').insert({actor:profile.name,action:'เพิ่ม '+p.student_id+' ในรอบ '+r.title}));return json({ok:true});
   }
   case 'new-round':{requireAdmin();const dueTime=clock(input.due_time);const id=await query(db.rpc('create_bill_with_notice',{p_title:text(input.title,120),p_description:String(input.description||'').slice(0,1000),p_amount:amount(input.amount),p_due:day(input.due_date),p_members:memberIds(input.profile_ids),p_penalty:input.penalty_enabled===true,p_rate:input.penalty_enabled===true?amount(input.penalty_per_day):0,p_actor:profile.id,p_max:input.penalty_enabled===true?amount(input.penalty_max):null,p_notify:input.notify_line===true}));if(dueTime)await query(db.from('rounds').update({due_time:dueTime}).eq('id',id));if(input.notify_line===true){
     const task=(async()=>{const jobs=await query(db.rpc('claim_new_bill_notices',{p_round:id}));for(let i=0;i<jobs.length;i+=10)await Promise.all(jobs.slice(i,i+10).map((n:any)=>deliverNotification(db,n)))})();
     const runtime=(globalThis as any).EdgeRuntime;if(runtime?.waitUntil)runtime.waitUntil(task.catch(()=>{}));else await task.catch(()=>{});
    }return json({ok:true,id,notification_queued:input.notify_line===true});}
   case 'new-member':{
    requireAdmin();const sid=text(input.student_id,20);if(!/^\d{5,20}$/.test(sid))throw new Error('รหัสนักศึกษาไม่ถูกต้อง');const password=text(input.password,128);if(password.length<6)throw new Error('รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร');const name=text(input.name,120);const year=text(input.year,2);if(!['1','2','3','4'].includes(year))throw new Error('ชั้นปีไม่ถูกต้อง');
    const {data,error}=await db.auth.admin.createUser({email:`${sid}@${Deno.env.get('STUDENT_EMAIL_DOMAIN')||'students.finance-medtech.invalid'}`,password,email_confirm:true});if(error)throw new Error('สร้างบัญชีไม่ได้ รหัสนักศึกษาอาจมีอยู่แล้ว');
    try{await query(db.from('profiles').insert({id:data.user!.id,student_id:sid,name,year,role:'member'}))}catch(e){await db.auth.admin.deleteUser(data.user!.id);throw e}
    await query(db.from('audit').insert({actor:profile.name,action:'เพิ่มสมาชิก '+sid}));return json({ok:true});
   }
   case 'submit-payment':{
    if(!await query(db.rpc('payment_window_open')))throw Error('พักรับชำระเวลา 23:50–01:00 น. กรุณากลับมาเวลา 01:00 น.');
    const image=await validateImage(file),value=amount(input.amount),charge=await query(db.from('charges').select('*,rounds(title,created_at)').eq('id',input.charge_id).single());if(charge.profile_id!==profile.id)throw new Error('ไม่มีสิทธิ์ในรายการนี้');
    // Check required configuration before reserving or charging vendor quota.
    for(const k of ['SLIPOK_BRANCH_ID','SLIPOK_API_KEY'])secret(k);
    const pid=await query(db.rpc('reserve_payment',{p_profile:profile.id,p_charge:charge.id,p_amount:value}));
    let driveId:string;
    try{driveId=await uploadDrive(image,`slip-${pid}.${image.type.split('/')[1]}`);await query(db.from('payments').update({drive_file_id:driveId}).eq('id',pid))}
    catch{await query(db.from('payments').update({status:'rejected',note:'บันทึกหลักฐานไม่สำเร็จ กรุณาส่งใหม่'}).eq('id',pid));return json({message:'บันทึกหลักฐานไม่สำเร็จ กรุณาส่งใหม่'});}
    let verified=false,note='ระบบตรวจสอบอัตโนมัติไม่สำเร็จ รอแอดมินตรวจ';
    try{
     const settings=await query(db.from('site_settings').select('data').eq('id',true).single());const result=await checkSlip(image,value,String(settings.data.accountNumber||'')),detail=result.body.data;
     // Old transfers must not automatically pay a newly created round.
     const validDate=isRecentSlip(detail,charge.rounds.created_at);
     await query(db.from('payments').update({verification:result.body}).eq('id',pid));
     const correction=slipRejectionReason(result.body);if(correction){await query(db.rpc('decide_payment',{p_id:pid,p_decision:'rejected',p_note:correction,p_ref:null,p_actor:null}));await discardRejectedSlip(db,'payments',pid);return json({message:correction,status:'rejected'});}
     if(validDate&&slipOverpaid(result.body,value)){await query(db.from('payments').update({status:'review',note:overpaidMessage}).eq('id',pid).eq('status','pending'));queueAdminPaymentPush(db,pid,charge.rounds.title,value);return json({message:overpaidMessage,status:'review',payment_id:pid,contact_admin:true});}
     if(result.ok&&validDate){await query(db.rpc('decide_payment',{p_id:pid,p_decision:'approved',p_note:'ตรวจสอบผ่าน SlipOK',p_ref:String(detail.transRef),p_actor:null}));verified=true;note='ยืนยันการชำระเงินแล้ว'}
     else note=!validDate&&(result.ok||detail?.transTimestamp)?'สลิปเกิน 48 ชั่วโมง ก่อนสร้างบิล หรือวันเวลาบนสลิปไม่ถูกต้อง':'ผลตรวจต้องตรวจเพิ่มเติม: '+String(result.body.message||detail?.message||'ยอดหรือบัญชีไม่ตรง');
    }catch{note='ตรวจสอบอัตโนมัติไม่สำเร็จ หรือพบเลขอ้างอิงซ้ำ รอแอดมินตรวจ';}
    if(!verified){
     await query(db.from('payments').update({status:'review',note:note.slice(0,500)}).eq('id',pid).eq('status','pending'));
     queueAdminPaymentPush(db,pid,charge.rounds.title,value);
    }
    if(verified){
     queueAdminSlipOkPush(db,pid,profile.name,profile.student_id,charge.rounds.title,value);
     await paymentSuccess(db,profile.id,`finance MEDTECH\nยืนยันชำระ ${charge.rounds.title}\nจำนวน ${value.toFixed(2)} บาท`);
    }
    return json({message:verified?'ยืนยันการชำระแล้ว':'บันทึกสลิปแล้ว รอแอดมินตรวจสอบ',status:verified?'approved':'review',payment_id:pid});
   }
   case 'retry-payment':{
    requireAdmin();
    const p=await query(db.from('payments').select('*,charges(rounds(title,created_at))').eq('id',input.payment_id).single());
    if(!['pending','review'].includes(p.status)||!p.drive_file_id)throw new Error('ตรวจซ้ำได้เฉพาะรายการที่รอตรวจและมีหลักฐาน');
    const r=await readEvidence(p.drive_file_id);
    if(!r.ok)throw new Error('เปิดหลักฐานไม่สำเร็จ');
    const blob=await r.blob();const image=await validateImage(new File([blob],'slip',{type:blob.type}));
    const settings=await query(db.from('site_settings').select('data').eq('id',true).single());const result=await checkSlip(image,Number(p.amount),String(settings.data.accountNumber||'')),detail=result.body.data;
    await query(db.from('payments').update({verification:result.body}).eq('id',p.id));
    const validDate=isRecentSlip(detail,p.charges.rounds.created_at);
    const correction=slipRejectionReason(result.body);if(correction){await query(db.rpc('decide_payment',{p_id:p.id,p_decision:'rejected',p_note:correction,p_ref:null,p_actor:profile.id}));await discardRejectedSlip(db,'payments',p.id);return json({message:correction,status:'rejected'});}
    if(validDate&&slipOverpaid(result.body,Number(p.amount))){await query(db.from('payments').update({status:'review',note:overpaidMessage}).eq('id',p.id).in('status',['pending','review']));return json({message:overpaidMessage,status:'review',contact_admin:true});}
    if(result.ok&&validDate){
     await query(db.rpc('decide_payment',{p_id:p.id,p_decision:'approved',p_note:'ตรวจสอบผ่าน SlipOK (ตรวจซ้ำ)',p_ref:String(detail.transRef),p_actor:null}));
     let member:any=null;try{member=await query(db.from('profiles').select('name,student_id').eq('id',p.profile_id).maybeSingle())}catch{}
     queueAdminSlipOkPush(db,p.id,member?.name||'สมาชิก',member?.student_id||'',p.charges.rounds.title,Number(p.amount));
     await paymentSuccess(db,p.profile_id,`finance MEDTECH\nยืนยันชำระ ${p.charges.rounds.title}\nจำนวน ${Number(p.amount).toFixed(2)} บาท`,true);
     return json({message:'SlipOK ยืนยันการชำระแล้ว'});
    }
    const note=!validDate&&(result.ok||detail?.transTimestamp)?'สลิปเกิน 48 ชั่วโมง ก่อนสร้างบิล หรือวันเวลาบนสลิปไม่ถูกต้อง':'ผลตรวจต้องตรวจเพิ่มเติม: '+String(result.body.message||detail?.message||'ยอดหรือบัญชีไม่ตรง');
    await query(db.from('payments').update({note:note.slice(0,500)}).eq('id',p.id).in('status',['pending','review']));
    return json({message:note});
   }
   case 'set-bill-status':{
    requireAdmin();
    const args={p_charge:text(input.charge_id,36),p_status:text(input.status,20),p_reason:text(input.reason,500),p_actor:profile.id,p_expected_paid:Number(input.expected_paid),p_expected_balance:Number(input.expected_balance),p_request:text(input.request_id,36)};
    let stored:string|undefined;try{if(file)stored=await uploadDrive(await validateImage(file),'bill-admin-'+crypto.randomUUID());const result=await query(stored?db.rpc('admin_bill_with_evidence',{...args,p_file:stored}):db.rpc('admin_set_bill_status',args));if(args.p_status==='approved'&&input.notify_line===true){const charge=await query(db.from('charges').select('profile_id,round_id').eq('id',args.p_charge).single());const bill=await query(db.from('rounds').select('title').eq('id',charge.round_id).maybeSingle());await paymentSuccess(db,charge.profile_id,`finance MEDTECH\nยืนยันรับเงินแล้ว\nรายการ: ${bill?.title||'บิล'}\nจำนวน: ${Number(args.p_expected_balance||0).toFixed(2)} บาท\nเหตุผล: ${args.p_reason}`,true)}return json({ok:true,result})}catch(e){if(stored)await deleteDrive(stored);throw e}
   }
   case 'review-stage':{
    requireAdmin();const stage=text(input.stage,20);if(!['waiting','checking'].includes(stage))throw Error('ขั้นตอนตรวจไม่ถูกต้อง');
    const rows=await query(db.from('payments').update({review_stage:stage}).eq('id',input.payment_id).is('deleted_at',null).is('review_cleared_at',null).in('status',['pending','review']).select('id'));
    if(!rows.length)throw Error('รายการนี้ตรวจเสร็จแล้วหรือไม่อยู่ในคิว');return json({ok:true});
   }
   case 'clear-review':{
    requireAdmin();const rows=await query(db.from('payments').update({review_cleared_at:new Date().toISOString()}).eq('id',input.payment_id).is('deleted_at',null).in('status',['approved','rejected']).select('id'));
    if(!rows.length)throw Error('เคลียร์ได้เฉพาะรายการที่ตรวจเสร็จแล้ว');return json({ok:true});
   }
   case 'review':{
    requireAdmin();const decision=text(input.decision,20);if(!['approved','rejected'].includes(decision))throw new Error('สถานะไม่ถูกต้อง');const p=await query(db.from('payments').select('*').eq('id',input.payment_id).single());
    await query(db.rpc('decide_payment',{p_id:p.id,p_decision:decision,p_note:text(input.note,500),p_ref:p.trans_ref||p.verification?.data?.transRef||`ADMIN-${p.id}`,p_actor:profile.id}));
    if(decision==='rejected')await discardRejectedSlip(db,'payments',p.id);
    if(decision==='approved'){const charge=await query(db.from('charges').select('round_id').eq('id',p.charge_id).maybeSingle());const bill=charge?await query(db.from('rounds').select('title').eq('id',charge.round_id).maybeSingle()):null;await paymentSuccess(db,p.profile_id,`finance MEDTECH\nยืนยันรับเงินแล้ว\nรายการ: ${bill?.title||'บิล'}\nจำนวน: ${Number(p.amount).toFixed(2)} บาท\nหมายเหตุ: ${text(input.note,500)}`,input.notify_line===true)}return json({ok:true,message:decision==='rejected'?'ปฏิเสธสลิปและลบรายการแล้ว':'ยืนยันการชำระแล้ว'});
   }
   case 'new-expense':{
    requireAdmin();if(input.request_key){const existing=await query(db.from('expenses').select('id').eq('created_by',profile.id).eq('request_key',input.request_key).maybeSingle());if(existing)return json({ok:true,id:existing.id});}const title=text(input.title,120),category=text(input.category,100),value=amount(input.amount),spentOn=day(input.spent_on),responsible=text(input.responsible_name||profile.name,120),id=crypto.randomUUID();const uploaded:string[]=[];
    try{const driveId=file?await uploadDrive(await validateImage(file),`expense-${id}`):null;if(driveId)uploaded.push(driveId);const receiptId=receiptFile?await uploadDrive(await validateReceipt(receiptFile),`expense-receipt-${id}`):null;if(receiptId)uploaded.push(receiptId);await query(db.from('expenses').upsert({request_key:input.request_key||null,id,title,category,amount:value,spent_on:spentOn,spent_time:clock(input.spent_time),responsible_name:responsible,note:String(input.note||'').slice(0,500),drive_file_id:driveId,receipt_file_id:receiptId,created_by:profile.id},{onConflict:'created_by,request_key',ignoreDuplicates:true}))}catch(e){for(const f of uploaded)await deleteDrive(f);throw e}
    await query(db.from('audit').insert({actor:profile.name,action:'บันทึกรายจ่าย '+title}));return json({ok:true});
   }
   case 'remind-preview':
   case 'remind':{
    requireAdmin();const p=await query(db.from('profiles').select('*').eq('id',input.profile_id).eq('active',true).is('deleted_at',null).single());
    const account=await query(db.from('line_accounts').select('profile_id').eq('profile_id',p.id).maybeSingle());if(!account)throw Error('สมาชิกยังไม่ได้เชื่อม LINE');
    const rounds=await query(db.from('rounds').select('id,title,due_date,archived').is('deleted_at',null));
    const cs=await query(db.from('charges').select('id,amount,round_id').eq('profile_id',p.id).is('deleted_at',null));
    const ps=await query(db.from('payments').select('amount,charge_id,status').eq('profile_id',p.id).is('deleted_at',null));
    const totals=cs.length?await query(db.rpc('charge_totals',{p_ids:cs.map((c:any)=>c.id)})):[];
    const items=cs.flatMap((c:any)=>{const r=rounds.find((r:any)=>r.id===c.round_id&&!r.archived);if(!r||ps.some((x:any)=>x.charge_id===c.id&&['pending','review'].includes(x.status)))return [];
     const due=Math.max(0,Number(totals.find((t:any)=>t.id===c.id)?.total_amount??c.amount)-ps.filter((x:any)=>x.charge_id===c.id&&x.status==='approved').reduce((sum:number,x:any)=>sum+Number(x.amount),0));if(due<=0)return [];
     const deadline=r.due_date?new Intl.DateTimeFormat('th-TH',{dateStyle:'long',timeZone:'Asia/Bangkok'}).format(new Date(r.due_date+'T00:00:00+07:00')):'ยังไม่ระบุ';
     return [{charge_id:c.id,due_date:r.due_date,title:'แจ้งเตือนกำหนดชำระ',body:`${r.title}\nยอดค้าง ${due.toFixed(2)} บาท\nครบกำหนด ${deadline}\nกรุณาตรวจสอบยอดล่าสุดก่อนชำระเงิน`}];});
    if(input.action==='remind-preview')return json({items});
    if(input.confirmation!=='ส่งแจ้งเตือน')throw Error('กรุณาตรวจสอบก่อนส่ง');
    const ids=Array.isArray(input.charge_ids)?input.charge_ids:[];if(!ids.length||ids.length>100)throw Error('เลือกรายการ 1–100 บิล');
    const selected=items.filter((i:any)=>ids.includes(i.charge_id));if(!selected.length)throw Error('ไม่มีรายการที่ต้องแจ้งเตือนแล้ว');
    const recent=await query(db.from('notifications').select('id').eq('profile_id',p.id).eq('message_kind','reminder').gte('created_at',new Date(Date.now()-60000).toISOString()).limit(1));if(recent.length)throw Error('เพิ่งส่งแจ้งเตือน กรุณารออย่างน้อย 1 นาที');
    let sent=0;for(const i of selected){const n=await query(db.from('notifications').insert({profile_id:p.id,title:i.title,body:i.body,message_kind:'reminder',reminder_charge_id:i.charge_id,reminder_key:`${i.charge_id}:${i.due_date}:manual-${crypto.randomUUID()}`,expires_at:new Date(Date.now()+600000).toISOString(),delivery_started_at:new Date().toISOString()}).select('*').single());if(await deliverNotification(db,n)==='sent')sent++;}
    await query(db.from('audit').insert({actor:profile.name,action:`ส่งแจ้งเตือนกำหนดชำระ ${p.student_id} · ${sent}/${selected.length} บิล`}));
    return json({message:`LINE ${sent}/${selected.length} บิล`,sent,total:selected.length});
   }
   case 'line-profile':{
    const account=await query(db.from('line_accounts').select('line_user_id,display_name').eq('profile_id',profile.id).maybeSingle());
    if(!account)return json({linked:false});
    let name=account.display_name||'';
    try{const r=await fetch('https://api.line.me/v2/bot/profile/'+encodeURIComponent(account.line_user_id),{headers:{Authorization:'Bearer '+secret('LINE_CHANNEL_ACCESS_TOKEN')},signal:AbortSignal.timeout(5000)});if(r.ok){const data=await r.json();if(typeof data.displayName==='string'&&data.displayName){name=data.displayName.slice(0,200);await query(db.from('line_accounts').update({display_name:name}).eq('profile_id',profile.id).eq('line_user_id',account.line_user_id));}}}catch{}
    return json({linked:true,display_name:name});
   }
   case 'link-code':{
    const code=crypto.randomUUID().replaceAll('-','').slice(0,16).toUpperCase();await query(db.from('line_link_codes').delete().eq('profile_id',profile.id));await query(db.from('line_link_codes').insert({profile_id:profile.id,code_hash:await hash(code),expires_at:new Date(Date.now()+600000).toISOString()}));return json({code});
   }
   case 'file':{const kind=text(input.kind,10);if(!['payment','expense'].includes(kind))throw new Error('ชนิดรายการไม่ถูกต้อง');if(kind==='expense')requireAdmin();const record=await query(db.from(kind==='payment'?'payments':'expenses').select('*').eq('id',input.id).single());if(['charge','payment','legacy'].includes(kind||'')&&!isAdmin&&record.profile_id!==profile.id)throw new Error('ไม่มีสิทธิ์เข้าถึง');return json({url:`${secret('SUPABASE_URL')}/functions/v1/finance-api?action=download&kind=${kind}&id=${encodeURIComponent(record.id)}`});}
   default:return json({error:'Action not found'},404);
  }
 }catch(e){return json({error:e instanceof Error?e.message:'ทำรายการไม่สำเร็จ'},(e as any)?.status===429?429:400)}
});



