import {captchaConfig,protectAccountRequest,recordAccountSecurityEvent} from '../_shared/bot-protection.ts';
import {adminDb,query,hash,secret} from '../_shared/services.ts';
import {accountOtpFlex,passwordChangedFlex,financeSite} from '../_shared/line-flex.ts';
import {queueAdminPush} from '../_shared/admin-push.ts';
function queueNewMemberPush(db:any,invite:any,userId:string){
 const name=[invite?.name_prefix,invite?.first_name,invite?.last_name].filter((part:any)=>typeof part==='string'&&part.trim()).join('');
 const studentId=String(invite?.student_id||'').slice(0,20);
 queueAdminPush(db,{
  title:'มีสมาชิกใหม่สมัคร',
  body:[name,studentId?'รหัส '+studentId:null,invite?.batch_id?'สมัครผ่าน LINE':null].filter(Boolean).join(' · '),
  url:financeSite,
  tag:'finance-member-signup-'+userId
 },'Admin member-signup Push failed');
}
Deno.serve(async req=>{
 const origin=req.headers.get('origin')||'',allowed=(Deno.env.get('ALLOWED_ORIGINS')||'').split(',').map(s=>s.trim());
 const headers={'Access-Control-Allow-Origin':allowed.includes(origin)?origin:'null','Access-Control-Allow-Headers':'apikey,content-type','Access-Control-Allow-Methods':'POST,OPTIONS','Cache-Control':'no-store','Vary':'Origin'};
 const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json'}});
 if(origin&&!allowed.includes(origin))return json({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{headers});
 if(req.method!=='POST')return json({error:'Method not allowed'},405);
 try{
  const raw=await req.text();if(raw.length>4096)return json({error:'คำขอใหญ่เกินไป'},413);const input=JSON.parse(raw),db=adminDb();
  if(input.action==='security-config')return json(captchaConfig());
  const securityContext=await protectAccountRequest(db,req,input);
  if(input.action==='login'){
   if(typeof input.student_id!=='string'||!/^[A-Za-z0-9_-]{3,20}$/.test(input.student_id)||typeof input.password!=='string'||!input.password||input.password.length>1024)
    return json({error:'รหัสนักศึกษาหรือรหัสผ่านไม่ถูกต้อง'},400);
   const domain=Deno.env.get('STUDENT_EMAIL_DOMAIN')||'students.finance-medtech.invalid';
   const email=input.student_id.toLowerCase()+'@'+domain;
   const signed=await db.auth.signInWithPassword({email,password:input.password});
   if(signed.error||!signed.data?.session||!signed.data?.user){
    let profileId=null;
    try{const owner=await db.from('profiles').select('id').eq('student_id',input.student_id).maybeSingle();profileId=owner.data?.id||null}catch{}
    await recordAccountSecurityEvent(db,securityContext,{type:'login_failed',profileId,severity:'warning',message:'เข้าสู่ระบบไม่สำเร็จด้วยรหัสนักศึกษาและรหัสผ่าน'});
    return json({error:'รหัสนักศึกษาหรือรหัสผ่านไม่ถูกต้อง'},401);
   }
   await recordAccountSecurityEvent(adminDb(),securityContext,{type:'login_succeeded',profileId:signed.data.user.id,severity:'info',message:'เข้าสู่ระบบสำเร็จด้วยรหัสนักศึกษาและรหัสผ่าน'});
   const session=signed.data.session;
   return json({access_token:session.access_token,refresh_token:session.refresh_token,expires_at:session.expires_at,expires_in:session.expires_in,token_type:session.token_type});
  }
  if(input.action==='forgot'||input.action==='resend-otp'){
   if(typeof input.student_id!=='string'||!/^\d{5,20}$/.test(input.student_id))return json({error:'กรุณาระบุรหัสนักศึกษาให้ถูกต้อง'},400);
   const ip=(req.headers.get('x-forwarded-for')||'unknown').split(',').at(-1)!.trim();
   const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0');
   const pepper=secret('SUPABASE_SERVICE_ROLE_KEY');
   const codeHash=await hash(pepper+':finance-medtech-password-recovery:'+input.student_id+':'+code);
   const request=await query(db.rpc('request_line_recovery_otp',{p_student:input.student_id,p_student_hash:await hash(input.student_id),p_ip_hash:await hash(ip),p_code_hash:codeHash}));
   if(request?.id&&request?.line_user_id){
    await recordAccountSecurityEvent(db,securityContext,{type:'otp_requested',profileId:request.profile_id,severity:'info',message:'ขอรหัส OTP สำหรับตั้งรหัสผ่านใหม่'});
    try{
     const sent=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{Authorization:'Bearer '+secret('LINE_CHANNEL_ACCESS_TOKEN'),'Content-Type':'application/json'},body:JSON.stringify({to:request.line_user_id,messages:[accountOtpFlex(code)]}),signal:AbortSignal.timeout(15000)});
     if(!sent.ok)throw Error('LINE HTTP '+sent.status);
     await recordAccountSecurityEvent(db,securityContext,{type:'otp_sent',profileId:request.profile_id,severity:'info',message:'ส่งรหัส OTP ไปยัง LINE ที่เชื่อมบัญชีแล้ว'});
    }catch(error){
     await query(db.from('password_recovery_otps').delete().eq('id',request.id));
     await recordAccountSecurityEvent(db,securityContext,{type:'otp_delivery_failed',profileId:request.profile_id,severity:'warning',message:'ส่งรหัส OTP ทาง LINE ไม่สำเร็จ'});
     console.warn('Password recovery OTP delivery failed');
    }
   }else{
    await recordAccountSecurityEvent(db,securityContext,{type:'otp_request_unavailable',severity:'info',message:'มีคำขอ OTP แต่ไม่พบช่องทางที่ส่งรหัสได้'});
   }
   return json({message:'หากรหัสนักศึกษานี้มีบัญชีและเชื่อม LINE ไว้ ระบบจะส่งรหัส OTP ไปยัง LINE ที่ผูกบัญชี กรุณาตรวจสอบแชต LINE'});
  }
  if(input.action==='check-otp'){
   if(typeof input.student_id!=='string'||!/^\d{5,20}$/.test(input.student_id)||typeof input.otp!=='string'||!/^\d{6}$/.test(input.otp))return json({valid:false});
   const pepper=secret('SUPABASE_SERVICE_ROLE_KEY');
   const codeHash=await hash(pepper+':finance-medtech-password-recovery:'+input.student_id+':'+input.otp);
   const valid=await query(db.rpc('check_line_recovery_otp',{p_student:input.student_id,p_code_hash:codeHash}));
   let profileId=null;
   try{const owner=await db.from('profiles').select('id').eq('student_id',input.student_id).maybeSingle();profileId=owner.data?.id||null}catch{}
   await recordAccountSecurityEvent(db,securityContext,{
    type:valid===true?'otp_verified':'otp_verification_failed',
    profileId,severity:valid===true?'info':'warning',
    message:valid===true?'ยืนยันรหัส OTP สำเร็จ':'กรอกรหัส OTP ไม่ถูกต้องหรือหมดอายุ'
   });
   return json({valid:valid===true});
  }
  if(input.action==='verify-otp'){
   if(typeof input.student_id!=='string'||!/^\d{5,20}$/.test(input.student_id)||typeof input.otp!=='string'||!/^\d{6}$/.test(input.otp)||typeof input.password!=='string'||input.password.length<6||input.password.length>128)return json({error:'กรุณาตรวจสอบรหัสนักศึกษา รหัส OTP และรหัสผ่านใหม่'},400);
   const pepper=secret('SUPABASE_SERVICE_ROLE_KEY');
   const codeHash=await hash(pepper+':finance-medtech-password-recovery:'+input.student_id+':'+input.otp);
   const profileId=await query(db.rpc('verify_line_recovery_otp',{p_student:input.student_id,p_code_hash:codeHash}));
   if(!profileId){
    let ownerId=null;try{const owner=await db.from('profiles').select('id').eq('student_id',input.student_id).maybeSingle();ownerId=owner.data?.id||null}catch{}
    await recordAccountSecurityEvent(db,securityContext,{type:'otp_verification_failed',profileId:ownerId,severity:'warning',message:'กรอกรหัส OTP ไม่ถูกต้อง หมดอายุ หรือถูกใช้แล้ว'});
    return json({error:'รหัส OTP ไม่ถูกต้อง หมดอายุ หรือถูกใช้แล้ว กรุณาขอรหัสใหม่'},400);
   }
   const changed=await db.auth.admin.updateUserById(profileId,{password:input.password});
   if(changed.error)throw Error('เปลี่ยนรหัสผ่านไม่สำเร็จ กรุณาขอ OTP ใหม่');
   await recordAccountSecurityEvent(db,securityContext,{type:'password_changed',profileId,severity:'info',message:'เปลี่ยนรหัสผ่านสำเร็จผ่านกระบวนการยืนยัน OTP'});
   const revokedCount=await query(db.rpc('revoke_user_auth_sessions',{p_user_id:profileId}));
   await recordAccountSecurityEvent(db,securityContext,{type:'sessions_revoked',profileId,severity:'info',message:'ออกจากระบบทุกอุปกรณ์เดิมหลังเปลี่ยนรหัสผ่าน',details:{revoked_sessions:Number(revokedCount||0)}});
   let notificationSent=false;
   try{
    const lineAccount=await query(db.from('line_accounts').select('line_user_id').eq('profile_id',profileId).maybeSingle());
    if(lineAccount?.line_user_id){
     const stamp=new Intl.DateTimeFormat('th-TH',{dateStyle:'long',timeStyle:'short',hourCycle:'h23',timeZone:'Asia/Bangkok'}).format(new Date());
     const flex=passwordChangedFlex(stamp);
     const sent=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{Authorization:'Bearer '+secret('LINE_CHANNEL_ACCESS_TOKEN'),'Content-Type':'application/json'},body:JSON.stringify({to:lineAccount.line_user_id,messages:[flex]}),signal:AbortSignal.timeout(10000)});
     if(!sent.ok)throw Error('LINE HTTP '+sent.status);
     notificationSent=true;
    }
   }catch(error){console.warn('Password reset LINE security notification failed');}
   return json({message:'ตั้งรหัสผ่านใหม่สำเร็จ',sessions_revoked:true,notification_sent:notificationSent});
  }
  if(!['invite-preview','invite-accept','batch-start','batch-state','batch-accept','batch-reset-line'].includes(input.action)||typeof input.token!=='string'||!/^[0-9a-f]{64}$/.test(input.token))return json({error:'ลิงก์ไม่ถูกต้อง'},400);
  let tokenHash=await hash(input.token);
  if(input.action==='batch-start'){
   if(typeof input.student_id!=='string'||!/^\d{5,20}$/.test(input.student_id))throw Error('รหัสนักศึกษาไม่ถูกต้อง');
   const session=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-',''),code=crypto.randomUUID().replaceAll('-','').slice(0,16).toUpperCase();
   const person=await query(db.rpc('start_registration_session',{p_batch_hash:tokenHash,p_student:input.student_id,p_session_hash:await hash(session),p_code_hash:await hash(code)}));return json({person,session,code});
  }
  if(['batch-state','batch-accept','batch-reset-line'].includes(input.action)&&(typeof input.session!=='string'||!/^[0-9a-f]{64}$/.test(input.session)||typeof input.student_id!=='string'||!/^\d{5,20}$/.test(input.student_id)))throw Error('ข้อมูลการสมัครไม่ถูกต้อง');
  if(input.action==='batch-reset-line'){
   if(typeof input.discard!=='boolean')throw Error('ข้อมูลการสมัครไม่ถูกต้อง');
   const nextSession=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-',''),nextCode=crypto.randomUUID().replaceAll('-','').slice(0,16).toUpperCase();
   await query(db.rpc('reset_registration_line_session',{p_session_hash:await hash(input.session),p_batch_hash:tokenHash,p_student:input.student_id,p_discard:input.discard,p_new_session_hash:input.discard?null:await hash(nextSession),p_new_code_hash:input.discard?null:await hash(nextCode)}));
   return json(input.discard?{ok:true,discarded:true}:{ok:true,session:nextSession,code:nextCode});
  }
  if(input.action==='batch-state')return json(await query(db.rpc('registration_session_state',{p_session_hash:await hash(input.session),p_batch_hash:tokenHash,p_student:input.student_id,p_claim:false})));
  if(input.action==='invite-preview'){
   const batch=await query(db.from('registration_batches').select('id').eq('token_hash',tokenHash).maybeSingle());if(batch){const remaining=await query(db.from('member_invites').select('id').eq('batch_id',batch.id).in('status',['pending','processing']).limit(1));if(!remaining.length)return json({error:'สมาชิกในลิงก์นี้สมัครครบแล้ว หรือผู้ดูแลยกเลิกลิงก์แล้ว'},400);return json({batch:{reusable:true}})}
   const invite=await query(db.from('member_invites').select('student_id,name_prefix,first_name,last_name,year,expires_at').eq('token_hash',tokenHash).eq('status','pending').gt('expires_at',new Date().toISOString()).maybeSingle());
   if(!invite)return json({error:'ลิงก์หมดอายุหรือถูกใช้แล้ว กรุณาติดต่อผู้ดูแลระบบ'},400);
   return json({invite});
  }
  if(typeof input.password!=='string'||input.password.length<6||input.password.length>128)return json({error:'รหัสผ่านต้องมี 6–128 ตัวอักษร'},400);
  const invite=input.action==='batch-accept'?await query(db.rpc('registration_session_state',{p_session_hash:await hash(input.session),p_batch_hash:tokenHash,p_student:input.student_id,p_claim:true})):await query(db.rpc('claim_member_invite',{p_hash:tokenHash}));if(input.action==='batch-accept')tokenHash=invite.token_hash;let userId:string|null=null,completed=false;
  try{
   const created=await db.auth.admin.createUser({email:`${invite.student_id}@${Deno.env.get('STUDENT_EMAIL_DOMAIN')||'students.finance-medtech.invalid'}`,password:input.password,email_confirm:true});
   if(created.error||!created.data.user)throw Error('สร้างบัญชีไม่ได้ รหัสนักศึกษาอาจมีบัญชีแล้ว กรุณาติดต่อผู้ดูแลระบบ');
   userId=created.data.user.id;
   await query(db.rpc('finish_member_invite',{p_hash:tokenHash,p_user:userId}));completed=true;
   queueNewMemberPush(db,invite,userId);
   return json({ok:true});
  }catch(error){
   // Never undo an accepted signup when the finish response was lost.
   const state=await query(db.from('member_invites').select('status').eq('token_hash',tokenHash).single());
   if(state.status==='used'){if(userId)queueNewMemberPush(db,invite,userId);return json({ok:true});}
   if(!completed){if(userId){const removed=await db.auth.admin.deleteUser(userId);if(removed.error)throw Error('สร้างบัญชีไม่สำเร็จ กรุณาติดต่อผู้ดูแลระบบ')}await query(db.from('member_invites').update({status:'pending'}).eq('token_hash',tokenHash).eq('status','processing'))}
   throw error;
  }
 }catch(error){return json({error:error instanceof Error?error.message:'ดำเนินการไม่สำเร็จ'},(error as any)?.status===429?429:400)}
});
