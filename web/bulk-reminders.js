'use strict';
let bulkReminderSending=false;
function reminderCandidates(){
 if(user?.role!=='admin')return [];
 return db.charges.filter(c=>{const p=db.profiles.find(p=>p.id===c.profile_id),r=round(c.round_id);return !c.deleted_at&&p&&p.active!==false&&!p.deleted_at&&p.line_linked&&!r.deleted_at&&!r.archived&&balance(c)>0&&!hasPending(c)});
}
dueReminderPicker=function(profileId='',selectedIds=[]){
 if(user?.role!=='admin'||bulkReminderSending)return;
 const rows=reminderCandidates(),groups=new Map(),selected=new Set(selectedIds);
 for(const c of rows){if(!groups.has(c.profile_id))groups.set(c.profile_id,[]);groups.get(c.profile_id).push(c);if(profileId===c.profile_id)selected.add(c.id)}
 const rounds=[...new Set(rows.map(c=>c.round_id))].map(id=>round(id));
 modal('แจ้งเตือนกำหนดชำระทาง LINE',`<form id="bulk-reminder-picker"><p class="sub">เลือกสมาชิกและบิลที่ยังไม่ชำระได้หลายรายการ · แสดงเฉพาะผู้ที่เชื่อม LINE แล้ว และไม่รวมบิลที่รอตรวจสลิป</p><div class="reminder-filters"><input type="search" id="reminder-search" aria-label="ค้นหาสมาชิกหรือบิล" placeholder="ค้นหา"><select id="reminder-round" aria-label="เลือกรายการบิล"><option value="">ทุกรายการบิล</option>${rounds.map(r=>`<option value="${esc(r.id)}">${esc(r.title)}</option>`).join('')}</select></div><div class="reminder-selection-tools"><span id="reminder-selected" role="status"></span><div><button type="button" class="ghost" data-reminder-select="all">เลือกที่แสดง</button><button type="button" class="ghost" data-reminder-select="none">ล้างที่เลือก</button></div></div><div class="reminder-members">${[...groups].map(([id,charges])=>{const p=db.profiles.find(p=>p.id===id);return `<section class="reminder-member" data-reminder-member="${esc(id)}"><label class="reminder-person"><input type="checkbox" data-reminder-person="${esc(id)}"><span>${esc(p.name)}<small>${esc(p.student_id)}</small></span></label><div>${charges.map(c=>{const r=round(c.round_id);return `<label class="reminder-charge" data-reminder-round="${esc(r.id)}" data-search="${esc([p.name,p.student_id,r.title].join(' ').toLocaleLowerCase('th'))}"><input type="checkbox" name="charge_ids" value="${esc(c.id)}" data-profile="${esc(id)}" ${selected.has(c.id)?'checked':''}><span><strong>${esc(r.title)}</strong><small>ครบกำหนด ${esc(date(r.due_date))}</small></span><b>฿${money(balance(c))}</b></label>`}).join('')}</div></section>`}).join('')||'<p class="empty">ไม่มีสมาชิกที่เชื่อม LINE และมีบิลค้างชำระ</p>'}</div><p id="reminder-no-results" class="help" hidden>ไม่พบรายการตามที่ค้นหา</p><p class="help">เลือกได้สูงสุด 100 บิลต่อครั้ง ระบบตรวจยอดล่าสุดอีกครั้งก่อนส่ง</p><div class="actions"><button type="button" class="secondary" data-action="close">ยกเลิก</button><button type="submit" data-no-disabled-spinner ${rows.length?'':'disabled'}>ยืนยันส่ง LINE</button></div><p class="form-error" role="alert"></p><div id="bulk-reminder-progress" role="status" aria-live="polite" hidden></div></form>`);
 updateReminderSelection();
};
function updateReminderSelection(){
 const f=document.getElementById('bulk-reminder-picker');if(!f)return;
 const q=f.querySelector('#reminder-search').value.trim().toLocaleLowerCase('th'),r=f.querySelector('#reminder-round').value;
 f.querySelectorAll('.reminder-charge').forEach(row=>row.hidden=!!((r&&row.dataset.reminderRound!==r)||(q&&!row.dataset.search.includes(q))));
 f.querySelectorAll('.reminder-member').forEach(group=>{const visible=[...group.querySelectorAll('.reminder-charge')].filter(row=>!row.hidden),boxes=visible.map(row=>row.querySelector('input')),checked=boxes.filter(b=>b.checked).length,person=group.querySelector('[data-reminder-person]');group.hidden=!visible.length;person.checked=!!boxes.length&&checked===boxes.length;person.indeterminate=checked>0&&checked<boxes.length;});
 const selected=[...f.querySelectorAll('[name=charge_ids]:checked')];f.querySelector('#reminder-selected').textContent=`เลือก ${new Set(selected.map(b=>b.dataset.profile)).size} คน · ${selected.length}/100 บิล${selected.length>100?' · เกินจำนวนสูงสุด':''}`;
 f.querySelector('#reminder-no-results').hidden=!![...f.querySelectorAll('.reminder-member')].find(g=>!g.hidden);
 f.querySelector('[type=submit]').disabled=!selected.length||selected.length>100||!!f.dataset.busy;
}
document.addEventListener('input',e=>{if(e.target.id==='reminder-search')updateReminderSelection()});
document.addEventListener('change',e=>{if(!e.target.closest('#bulk-reminder-picker'))return;if(e.target.hasAttribute('data-reminder-person'))e.target.closest('.reminder-member').querySelectorAll('.reminder-charge:not([hidden]) input').forEach(b=>b.checked=e.target.checked);updateReminderSelection()});
document.addEventListener('click',e=>{const b=e.target.closest('[data-reminder-select]');if(!b)return;const f=b.closest('form');if(b.dataset.reminderSelect==='none')f.querySelectorAll('[name=charge_ids]').forEach(c=>c.checked=false);else f.querySelectorAll('.reminder-charge:not([hidden]) input').forEach(c=>c.checked=true);updateReminderSelection()});
document.addEventListener('submit',async e=>{
 const f=e.target;if(f.id!=='bulk-reminder-picker')return;e.preventDefault();e.stopImmediatePropagation();
 if(user?.role!=='admin'||f.dataset.busy||f.dataset.finished||bulkReminderSending)return;
 const owner=user.id,selected=[...f.querySelectorAll('[name=charge_ids]:checked')].map(b=>b.value),error=f.querySelector('.form-error'),progress=f.querySelector('#bulk-reminder-progress');error.textContent='';
 if(!selected.length||selected.length>100){error.textContent='เลือกรายการ 1–100 บิล';return;}
 f.dataset.busy='true';const buttons=[...f.querySelectorAll('button,input,select')];buttons.forEach(b=>b.disabled=true);bulkReminderSending=true;
 try{
  const selectedSet=new Set(selected),rows=reminderCandidates().filter(c=>selectedSet.has(c.id)),byMember=new Map(),found=new Set(rows.map(c=>c.id)),missing=selected.filter(id=>!found.has(id));
  for(const c of rows){let group=byMember.get(c.profile_id);if(!group){group={person:db.profiles.find(p=>p.id===c.profile_id),chargeIds:[]};byMember.set(c.profile_id,group)}group.chargeIds.push(c.id)}
  const groups=[...byMember.values()].filter(g=>g.person&&g.chargeIds.length);
  if(!groups.length)throw Error('ไม่พบบิลที่ยังค้างชำระ กรุณารีเฟรชข้อมูลแล้วเลือกใหม่');
  progress.hidden=false;progress.replaceChildren();
  const heading=document.createElement('strong'),detail=document.createElement('p'),list=document.createElement('ul');heading.textContent='กำลังเตรียมส่ง LINE';detail.textContent='ส่งข้อความแยกตามสมาชิกและตรวจสอบยอดล่าสุดก่อนส่ง';progress.append(heading,detail,list);
  let accepted=0,total=0,completed=0,started=0,stopped=false;const outcomes=new Array(groups.length),queue=groups.map((group,index)=>({group,index}));
  if(missing.length)outcomes.push('ข้าม '+missing.length+' รายการ เพราะสถานะบิลเปลี่ยนไปแล้ว');
  const worker=async()=>{
   while(queue.length){
    const item=queue.shift();if(!item)return;
    if(user?.id!==owner||user?.role!=='admin'){stopped=true;outcomes[item.index]='หยุดส่งเนื่องจากบัญชีเข้าสู่ระบบเปลี่ยน';break}
    const {group,index}=item;
    started++;heading.textContent=`กำลังส่ง ${started}/${groups.length} คน`;
    detail.textContent=`${group.person.name} · ${group.chargeIds.length} บิล`;
    try{
     const result=cfg.mode==='live'?await api('remind',{profile_id:group.person.id,charge_ids:group.chargeIds,confirmation:'ส่งแจ้งเตือน'}):{sent:0,total:group.chargeIds.length,message:'โหมดตัวอย่าง ไม่ได้ส่ง LINE จริง'};
     accepted+=Number(result.sent||0);total+=Number(result.total||0);outcomes[index]=group.person.name+' · '+(result.message||`LINE ${result.sent||0}/${result.total||group.chargeIds.length} บิล`);
    }catch(err){outcomes[index]=group.person.name+' · ยังยืนยันผลไม่ได้: '+err.message+' (ตรวจประวัติข้อความก่อนส่งซ้ำ)'}
    completed++;heading.textContent=`ส่งแล้ว ${completed}/${groups.length} คน`;detail.textContent='ระบบกำลังดำเนินการส่งรายการที่เหลือ';
    list.replaceChildren(...outcomes.filter(Boolean).map(message=>{const li=document.createElement('li');li.textContent=message;return li}));
   }
  };
  await Promise.all(Array.from({length:Math.min(3,groups.length)},worker));
  if(stopped)detail.textContent='หยุดส่งเนื่องจากบัญชีเข้าสู่ระบบเปลี่ยน';
  f.dataset.finished='true';heading.textContent=cfg.mode==='live'?`LINE รับคำขอแล้ว ${accepted}/${total} บิล`:'จบตัวอย่าง ไม่มีการส่ง LINE จริง';
  detail.textContent=stopped?'การส่งถูกหยุดเมื่อบัญชีเข้าสู่ระบบเปลี่ยน':(missing.length?`ข้าม ${missing.length} รายการที่ไม่ค้างชำระแล้ว`:'ดำเนินการครบแล้ว');
  list.replaceChildren(...outcomes.filter(Boolean).map(message=>{const li=document.createElement('li');li.textContent=message;return li}));
  f.querySelector('.actions').innerHTML='<button type="button" class="secondary" data-action="close">ปิด</button>';
  if(user?.id===owner)try{await refresh();render()}catch{const note=document.createElement('p');note.className='help';note.textContent='อัปเดตข้อมูลหน้าเว็บไม่สำเร็จ กรุณารีเฟรชภายหลัง';progress.append(note)}
 }catch(err){error.textContent=err.message}
 finally{delete f.dataset.busy;bulkReminderSending=false;if(!f.dataset.finished)buttons.forEach(b=>b.disabled=false);if(!f.dataset.finished)updateReminderSelection()}
},true);

document.getElementById('dialog').addEventListener('cancel',e=>{if(bulkReminderSending)e.preventDefault()});
document.addEventListener('click',e=>{if(bulkReminderSending&&e.target.closest('#dialog [data-action=close]')){e.preventDefault();e.stopImmediatePropagation();}},true);
