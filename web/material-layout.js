let recentLoginsExpanded=false,recentLoginsOwner='';
'use strict';
// Icons copied from the approved reference sprite.
Object.assign(icons,{"home": "<path d=\"m3 10 9-7 9 7v10H3Z M9 20v-7h6v7\"></path>", "bill": "<path d=\"M6 3h9l4 4v14H6Z M14 3v5h5 M9 12h7 M9 16h5\"></path>", "wallet": "<path d=\"M4 6h16v14H4Z M4 6l13-3v3 M15 11h5v5h-5Z\"></path>", "history": "<path d=\"M3 11a9 9 0 1 1 2 7 M3 4v7h7 M12 7v5l3 2\"></path>", "bell": "<path d=\"M5 17h14l-2-3V9a5 5 0 0 0-10 0v5Z M10 21h4\"></path>", "arrow": "<path d=\"M5 12h14m-5-5 5 5-5 5\"></path>", "check": "<path d=\"m5 12 4 4L19 6\"></path><circle cx=\"12\" cy=\"12\" r=\"10\"></circle>", "clock": "<circle cx=\"12\" cy=\"12\" r=\"9\"></circle><path d=\"M12 7v5l3 2\"></path>", "chat": "<path d=\"M4 4h16v13H9l-5 4Z M8 8h8 M8 12h5\"></path>", "up": "<path d=\"M6 18 18 6 M6 6h12v12\"></path>", "heart": "<path d=\"M12 20 4 12C-2 3 9-1 12 6c3-7 14-3 8 6Z\"></path>", "close": "<path d=\"m6 6 12 12M6 18 18 6\"></path>", "upload": "<path d=\"M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6\"></path>", "spark": "<path d=\"m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3Z\"></path>", "pause": "<path d=\"M9 5v14M15 5v14\"></path>", "document": "<path d=\"M6 3h9l4 4v14H6Z M14 3v5h5 M9 12h7 M9 16h5\"></path>"});
// The approved prototype's composition, using existing authenticated records and actions.
const mpAmount = value => Number(value||0).toLocaleString('en-US',{minimumFractionDigits:Number(value)%1?2:0,maximumFractionDigits:2});
function mpDateTime(value){const d=new Date(value);return !value||Number.isNaN(d.getTime())?'—':date(value)+' · '+d.toLocaleTimeString('th-TH',{timeZone:'Asia/Bangkok',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})}
const mpPayments = () => latestPaymentHistory((db.payments||[]).filter(p=>!p.deleted_at&&(user.role==='admin'||p.profile_id===user.id)));
const mpCharges = () => (db.charges||[]).filter(c=>!c.deleted_at&&(user.role==='admin'||c.profile_id===user.id));
function mpStat(label,value,note,tone,name){return `<article class="mp-stat mp-stat-${tone}"><div class="mp-stat-label">${icon(name)}${esc(label)}</div><strong>฿${mpAmount(value)}</strong><small>${esc(note)}</small></article>`}
function mpCard(title,name,body,action='',classes=''){return `<section class="mp-card ${classes}"><div class="mp-card-head"><h2>${name?icon(name):''}${esc(title)}</h2>${action}</div>${body}</section>`}
function mpLink(label,page){return `<button class="muted-link mp-link" data-view="${esc(page)}">${esc(label)}${icon('arrow')}</button>`}
function mpBill(c){
 const r=round(c.round_id),due=balance(c),pending=hasPending(c),latest=mpPayments().find(p=>p.charge_id===c.id),closed=r.archived||r.deleted_at;
 const overdue=due>0&&!pending&&!closed&&r.due_date&&Date.now()>billDeadline(r);
 const needsCorrection=due>0&&!pending&&!closed&&(db.payments||[]).filter(p=>p.charge_id===c.id&&!p.deleted_at).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))[0]?.status==='rejected';
 const statusHtml=needsCorrection?`<span class="badge rejected">${icon('bell')}ต้องแก้ไขสลิป</span>${overdue?'<span class="badge rejected">เกินกำหนด</span>':''}`:closed?'<span class="badge unpaid">ปิดรับชำระ</span>':overdue?`<span class="badge rejected">${icon('clock')}เกินกำหนด</span>`:badge(status(c));
 let action=pending?`<button class="mp-secondary secondary" data-mp-bill="${esc(c.id)}">${icon('clock')}ติดตามผล</button>`:due>0&&!closed?`<button class="mp-primary" data-pay="${esc(c.id)}">${icon('wallet')}ชำระบิล</button>`:latest&&(latest.drive_file_id||latest.preview)?`<button class="mp-secondary secondary" data-history-proof="${esc(latest.id)}">${icon('eye')}ดูสลิป</button>`:'';
 return `<article data-bill-card="${esc(c.id)}" tabindex="-1" class="mp-bill ${overdue||needsCorrection?'bill-attention':''} ${overdue?'bill-overdue':''}"><div class="mp-bill-top"><span class="mp-bill-symbol">${icon('document')}</span><div class="mp-bill-title"><h3>${esc(r.title)}</h3>${r.description?`<div class="mp-bill-description"><span class="mp-bill-description-label">รายละเอียด</span><p>${esc(r.description)}</p></div>`:'' }<p class="mp-bill-due">${icon('calendar')}<span>ครบกำหนด</span><strong>${esc(recordTime(r,'due_date'))}</strong></p></div>${statusHtml}</div><div class="mp-bill-bottom"><div class="mp-bill-amount"><small>${due?'ยอดที่ต้องชำระ':'ชำระแล้ว'}</small><strong>฿${mpAmount(due||paid(c))}</strong></div>${action}</div>${Number(c.fee_amount)>0?`<p class="mp-fee">${icon('clock')}รวมค่าปรับ ฿${mpAmount(c.fee_amount)}</p>`:''}<button class="muted-link mp-link mp-bill-detail" data-mp-bill="${esc(c.id)}">ดูรายละเอียดบิล${icon('arrow')}</button></article>`;
}
function mpPaymentVerification(p,hideSlipOk=false){
 if(hideSlipOk)return '';
 return paymentVerificationHtml(p);
}
function mpPaymentRows(rows,review=false,history=false,hideVerification=false){return rows.length?`<div class="mp-activity">${rows.map(p=>{
 const c=(db.charges||[]).find(c=>c.id===p.charge_id)||(db.references?.charges||[]).find(c=>c.id===p.charge_id),r=round(c?.round_id),person=review?db.profiles.find(x=>x.id===p.profile_id):null;
 if(history)return `<article class="mp-history-row"><span class="mp-activity-icon ${p.status==='approved'?'':'is-waiting'}">${icon(p.status==='approved'?'check':'clock')}</span><div><strong>${esc(r.title||'รายการชำระเงิน')}</strong><p class="sub">${esc(mpDateTime(p.created_at))}</p><p class="mp-activity-value">฿${mpAmount(p.amount)} ${badge(p.status)}${mpPaymentVerification(p,hideVerification)}</p></div>${p.drive_file_id||p.preview?`<button class="mp-proof secondary" data-history-proof="${esc(p.id)}" aria-label="ดูหลักฐาน ${esc(r.title||'รายการชำระเงิน')}">ดูสลิป</button>`:''}</article>`;
 return `<article class="mp-activity-row"><span class="mp-activity-icon ${p.status==='approved'?'':'is-waiting'}">${icon(p.status==='approved'?'check':'clock')}</span><div class="mp-activity-copy"><b>${esc(r.title||'รายการชำระเงิน')}</b>${person?`<small>${esc(person.name)}</small>`:''}${review?`<span class="review-record-time">${recordStamp(p.created_at,'แจ้งชำระ')}</span>`:`<small>${esc(mpDateTime(p.created_at))}</small>`}<div class="mp-activity-value"><strong>฿${mpAmount(p.amount)}</strong>${badge(p.status)}${mpPaymentVerification(p,hideVerification)}</div></div>${review?`<button class="mp-secondary secondary" data-review="${esc(p.id)}">${icon('eye')}ตรวจสอบ</button>`:(p.drive_file_id||p.preview)?`<button class="mp-proof secondary" data-history-proof="${esc(p.id)}" aria-label="ดูสลิป ${esc(r.title||'รายการชำระ')}">${icon('eye')}<span>ดูสลิป</span></button>`:''}</article>`}).join('')}</div>`:'<div class="mp-empty">'+icon('document')+'<p>ยังไม่มีรายการในส่วนนี้</p></div>'}
function mpRecentPaymentRows(rows){
 if(!rows.length)return '<div class="mp-empty">'+icon('document')+'<p>ยังไม่มีรายการในส่วนนี้</p></div>';
 return `<div class="mp-activity">${rows.map(p=>{
  const c=(db.charges||[]).find(c=>c.id===p.charge_id)||(db.references?.charges||[]).find(c=>c.id===p.charge_id),r=round(c?.round_id);
  return `<article class="mp-activity-row"><span class="mp-activity-icon ${p.status==='approved'?'':'is-waiting'}">${icon(p.status==='approved'?'check':'clock')}</span><div class="mp-activity-copy"><b>${esc(r.title||'รายการชำระเงิน')}</b><small>${esc(mpDateTime(p.created_at))}</small><div class="mp-activity-value"><strong>฿${mpAmount(p.amount)}</strong>${badge(p.status)}</div></div>${p.drive_file_id||p.preview?`<button class="mp-proof secondary" data-history-proof="${esc(p.id)}" aria-label="ดูสลิป ${esc(r.title||'รายการชำระ') }">${icon('eye')}<span>ดูสลิป</span></button>`:''}</article>`;
 }).join('')}</div>`;
}
function mpRecentPayers(){
 const summary=db.recent_payers;
 if(!summary?.people?.length)return '';
 return `<div class="mp-paid-people" aria-label="ผู้ชำระเงิน 10 คนแรก">${summary.people.slice(0,10).map(p=>`<span class="mp-paid-avatar" title="ผู้ชำระแล้ว · รหัสลงท้าย ${esc(p.suffix)}">${esc(p.suffix||'—')}</span>`).join('')}${summary.total>10?`<span class="mp-paid-avatar mp-paid-more" aria-label="ผู้ชำระแล้วอีก ${summary.total-10} คน" title="อีก ${summary.total-10} คน">…</span>`:''}</div><small class="mp-paid-caption">ผู้ชำระเงิน 10 คนแรก</small>`;
}
function mpProgress(charges){
 const summary=db.recent_payers,total=Number(summary?.assigned)||0,complete=Number(summary?.total)||0;
 if(!total)return '';
 const billNames=[...new Set(charges.map(c=>round(c.round_id)?.title).filter(Boolean))];
 const billName=billNames.length===1?billNames[0]:billNames.length>1?'หลายบิล':'รายการบิล';
 const cardTitle=`ความคืบหน้าบิล · ${billName}`;
 const percent=Math.min(100,complete/total*100);
 return mpCard(cardTitle,'',`<div class="mp-progress-top"><div class="mp-ring"><svg viewBox="0 0 82 82" aria-hidden="true"><circle cx="41" cy="41" r="35" fill="none" stroke="#f5eaf0" stroke-width="7"/><circle cx="41" cy="41" r="35" fill="none" stroke="#ce5378" stroke-width="7" stroke-linecap="round" pathLength="100" stroke-dasharray="${percent} 100"/></svg><div class="mp-ring-label"><span>${complete}/${total}</span><small>ชำระแล้ว</small></div></div><div class="mp-progress-copy"><h3>ขอบคุณที่ช่วยดูแลส่วนกลาง ♡</h3><p>ชำระแล้ว ${complete} จาก ${total} คน</p>${mpRecentPayers()}</div></div>`, '','mp-progress-card');
}
function mpRoundProgress(){const rows=db.rounds.filter(r=>!r.deleted_at&&!r.archived);return rows.length?rows.map(r=>{const p=billRoundProgress(r);return `<div class="mp-round-progress"><div><strong>${esc(r.title)}</strong><small>ชำระแล้ว ${p.paid}/${p.total} คน · ยังไม่ชำระ ${p.unpaid} คน${p.waiting?` · รอสมัคร ${p.waiting} คน`:``}</small></div><div class="progress"><span style="width:${p.total?p.paid/p.total*100:0}%"></span></div><div><small>ครบกำหนด ${esc(recordTime(r,'due_date'))}</small><button class="muted-link mp-link" data-round-bills="${esc(r.id)}">ดูบิล${icon('arrow')}</button></div></div>`}).join(''):'<div class="mp-empty">ยังไม่มีบิล</div>'}
function mpDashboard(main){
 const admin=user.role==='admin',hero=main.querySelector('.meddy-hero'),head=main.querySelector('.page-head'),demo=main.querySelector('.demo-banner'),announcement=main.querySelector('.dashboard-announcements');
 const charges=mpCharges(),active=charges.filter(c=>!round(c.round_id).archived&&!round(c.round_id).deleted_at),unpaid=active.filter(c=>balance(c)>0),payments=mpPayments();
 const due=active.reduce((s,c)=>s+balance(c),0),received=admin?(db.payments||[]).filter(p=>p.status==='approved'&&!p.deleted_at).reduce((s,p)=>s+Number(p.amount),0):charges.reduce((s,c)=>s+paid(c),0),income=Number(db.fund_totals?.income||0),expense=Number(db.fund_totals?.expense||0),pending=(db.payments||[]).filter(p=>!p.deleted_at&&(admin?reviewQueueVisible(p):['pending','review'].includes(p.status)&&p.profile_id===user.id));
 const stats=`<section class="mp-stats" aria-label="สรุปการเงิน">${mpStat(admin?'ยอดรับที่ยืนยันแล้ว':'ยอดที่ต้องชำระ',admin?received:due,admin?'ยอดรับจากบิลที่ยืนยันแล้ว':`${unpaid.length} รายการที่ยังชำระไม่ครบ`,'main','wallet')}${mpStat(admin?'ยอดค้างชำระ':'ชำระแล้วทั้งหมด',admin?due:received,admin?`${unpaid.length} รายการที่ยังชำระไม่ครบ`:'ยอดที่ได้รับการยืนยัน','mint',admin?'clock':'check')}${mpStat('เงินส่วนกลาง',income-expense,'เพื่อน ๆ ร่วมกันดูแล ♡','purple','users')}</section>`;
 const left=admin?mpCard('รายการรอตรวจสอบ','document',mpPaymentRows(pending.slice(0,4),true),mpLink('ดูทั้งหมด','review'))+mpCard('ความคืบหน้ารายการบิล','wallet',mpRoundProgress(),mpLink('รายการบิล','rounds'))+mpCard('ประวัติกิจกรรมล่าสุด','history',activityList([...db.audit].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)).slice(0,3)),mpLink('ดูทั้งหมด','audit')):mpCard('บิลของฉัน','document',unpaid.length?unpaid.slice(0,3).map(mpBill).join(''):'<div class="mp-empty">'+icon('check')+'<p>ตอนนี้ไม่มีบิลค้างชำระแล้ว ♡</p></div>',mpLink('ดูทั้งหมด','bills'))+mpCard('รายการของฉันล่าสุด','history',mpRecentPaymentRows(payments.slice(0,3)),mpLink('ดูประวัติ','history'));
 const right=`<div class="mp-announcement-slot"></div>${mpProgress(active)}${admin?mpCard('จัดการอย่างรวดเร็ว','spark','<div class="mp-quick-actions"><button class="mp-secondary secondary" data-action="new-member">'+icon('users')+'เพิ่มสมาชิก</button><button class="mp-secondary secondary" data-action="new-expense">'+icon('wallet')+'บันทึกรายจ่าย</button><button class="mp-secondary secondary" data-view="notifications">'+icon('bell')+'ข้อความและประกาศ</button></div>'):''}`;
 main.replaceChildren();if(demo)main.append(demo);if(hero)main.append(hero);if(head)main.append(head);
 main.insertAdjacentHTML('beforeend',stats+`<div class="mp-main-grid"><div class="mp-main-column">${left}</div><div class="mp-side-column">${right}${admin?mpCard('เข้าสู่ระบบล่าสุด','users',`<div class="online-users"><strong>🟢 ออนไลน์ ${(db.online_users||[]).length} คน</strong><p class="help">กำลังใช้งานเว็บในช่วง 90 วินาทีล่าสุด</p>${(db.online_users||[]).map(p=>`<div class="summary-line"><span>${esc(p.name)}<small class="help">${esc(p.student_id)}</small></span><span class="badge approved">ออนไลน์</span></div>`).join('')}<h3>เข้าสู่ระบบล่าสุด</h3></div>`+recentLoginRows()||'<div class="mp-empty">ยังไม่มีประวัติเข้าสู่ระบบ</div>'):''}</div></div>`);
 const slot=main.querySelector('.mp-announcement-slot');
 if(announcement){announcement.classList.add('mp-announcement','mp-card');announcement.insertAdjacentHTML('afterbegin','<div class="mp-card-head"><h2>'+icon('bell')+'ประกาศจากผู้ดูแล</h2><span class="mp-caption">ล่าสุด</span></div>');announcement.insertAdjacentHTML('beforeend','<span class="mp-flower" aria-hidden="true">✿</span>');slot.replaceWith(announcement)}
 else slot.remove();
}
function mpShell(layout){
 layout.classList.add('material-shell');layout.querySelector('.clay-notifications')?.classList.remove('secondary');const sidebar=layout.querySelector('.sidebar');
 const brandMarkup='<img class="brand-illustration" src="./medtech-mark-20261011.png" alt="MEDTECH PTU" width="72" height="72"><div>Finance<br><small>MEDTECH</small></div>';sidebar.querySelector('.brand-row').innerHTML='<button type="button" class="reference-brand" data-view="dashboard" aria-label="หน้าหลัก">'+brandMarkup+'</button>';
 const names={dashboard:'ภาพรวม',bills:'รายการบิล',history:'ประวัติชำระเงิน',fund:'การเงิน'};
 sidebar.querySelectorAll('button[data-view]').forEach(b=>{const name=names[b.dataset.view];if(name&&b.querySelector('.nav-label')){b.querySelector('.nav-label').textContent=name;b.title=name;b.setAttribute('aria-label',name)}});
 if(user.role!=='admin'){
  const nav=sidebar.querySelector('.nav'),groups=[...nav.querySelectorAll('.nav-section')],first=groups[0];if(first){first.querySelector('h2').textContent='YOUR SPACE';for(const key of ['bills','history','fund']){const b=nav.querySelector(`[data-view="${key}"]`);if(b)first.append(b)}for(const g of groups.slice(1))if(!g.querySelector('button'))g.remove()}
  const billButton=nav.querySelector('[data-view=bills]'),n=mpCharges().filter(c=>balance(c)>0&&!round(c.round_id).archived).length;if(billButton&&n)billButton.insertAdjacentHTML('beforeend',`<em class="mp-nav-count">${n}</em>`);
 }
 const mobileBrand=layout.querySelector('.mobile-brand');if(mobileBrand){mobileBrand.classList.add('topbar-brand');mobileBrand.innerHTML='<img src="./medtech-mark-20261011.png" alt="MEDTECH logo">';}
 if(user.role!=='admin'){sidebar.querySelector('.sidebar-tools>span').textContent='YOUR SPACE';sidebar.querySelectorAll('.nav-section h2').forEach(e=>e.hidden=true);sidebar.querySelectorAll('.nav [data-view=profile],.nav [data-view=notifications]').forEach(e=>e.remove());sidebar.querySelectorAll('.nav-section').forEach(e=>{if(!e.querySelector('button'))e.remove()});layout.querySelector('.clay-dock [data-action=menu]')?.remove()}
 layout.querySelectorAll('.clay-dock [data-view=fund] span').forEach(e=>e.textContent='การเงิน');layout.querySelectorAll('.meddy-overdue[role=status]').forEach(e=>e.classList.add('reference-overdue'));
 const title=layout.querySelector('.topbar-title'),page=layout.querySelector('main h1')?.textContent||names[view]||'Finance MEDTECH';title.innerHTML=`${user.role==='admin'?'พื้นที่ผู้ดูแล':'พื้นที่ของฉัน'} <span>/</span> <b>${esc(names[view]||page)}</b>`;
 const box=layout.querySelector('.topbar .user'),avatar=box.querySelector('.avatar'),name=box.querySelector('.material-profile-name');
 if(avatar&&name){const trigger=document.createElement('button');trigger.className='mp-profile-trigger';for(const a of ['aria-label','aria-expanded','aria-haspopup','aria-controls'])trigger.setAttribute(a,avatar.getAttribute(a));trigger.dataset.materialProfileToggle='';trigger.innerHTML=`<span class="avatar">${esc(String(user.student_id||'—').slice(-2))}</span><span class="mp-chevron" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg></span>`;avatar.replaceWith(trigger);name.remove()}
 const footer=layout.querySelector('.clay-footer');if(footer)footer.innerHTML=`Finance · MEDTECH &nbsp; ♡ &nbsp; ${window.FINANCE_APP_VERSION||'V.1.3.2'}`;
}
function mergedFundRows(){return [...(db.incomes||[]).filter(r=>!r.deleted_at).map(r=>({...r,kind:'income'})),...(db.expenses||[]).filter(r=>!r.deleted_at&&(user.role==='admin'||!r.voided)).map(r=>({...r,kind:'expense'}))].sort((a,b)=>String(b.received_on||b.spent_on||'').localeCompare(String(a.received_on||a.spent_on||''))||String(b.id).localeCompare(String(a.id)))}
function mpFundChart(){
 const rows=mergedFundRows().slice(0,3);
 return mpCard('รายการล่าสุด','history',`${rows.length?rows.map(r=>`<div class="fund-movement"><span class="fund-kind ${r.kind==='income'?'fund-in':'fund-out'}">${icon(r.kind==='income'?'up':'wallet')}${r.kind==='income'?'รายรับ':'รายจ่าย'}</span>${mpFundRows([r],r.kind)}</div>`).join(''):'<div class="mp-empty">ยังไม่มีรายการการเงิน</div>'}`,'','mp-fund-recent');
}
function mpFundFiles(r,kind){return `${r.drive_file_id||r.preview?`<button type="button" class="mp-proof secondary" data-fund-proof="${kind}" data-id="${esc(r.id)}">${icon('eye')}ดูสลิป</button>`:''}${r.receipt_file_id||r.receipt_preview?`<button type="button" class="mp-proof secondary" data-fund-proof="${kind}-receipt" data-id="${esc(r.id)}">${icon('document')}ใบเสร็จ</button>`:''}`;}
function mpFundRows(rows,kind){
 if(!rows.length)return '<div class="mp-empty">ยังไม่มีรายการ</div>';
 return `<div class="mp-activity mp-fund-list">${[...rows].sort((a,b)=>String(b.received_on||b.spent_on||b.last_at||'').localeCompare(String(a.received_on||a.spent_on||a.last_at||''))).map(r=>{
 const collection=kind==='collection',when=collection?r.last_at:kind==='expense'?r.spent_on:r.received_on;
 return `<article class="mp-history-row mp-fund-row"><span class="mp-activity-icon ${kind==='expense'?'is-expense':''}">${icon(kind==='expense'?'wallet':'check')}</span><div class="mp-fund-copy"><button type="button" class="mp-record-title" ${collection?`data-collection-id="${esc(r.id)}"`:`data-fund-detail="${kind}" data-id="${esc(r.id)}"`}>${esc(r.title)}</button>${String(r.note||'').trim()?`<p class="mp-fund-note">${esc(r.note)}</p>`:''}<p class="sub">${esc(collection?mpDateTime(when):recordTime(r,kind==='expense'?'spent_on':'received_on'))}${collection?' · '+r.count+' รายการรับเงิน':''}</p><p class="mp-fund-meta">${!collection&&r.responsible_name?`${icon('users')}${esc(r.responsible_name)}`:''}</p><div class="mp-activity-value"><strong>฿${mpAmount(r.amount)}</strong>${collection?'<span class="badge approved">รับเงินแล้ว</span>':fundWorkflowBadge(r,kind)}</div></div><div class="mp-fund-actions">${collection?'':mpFundFiles(r,kind)}<button type="button" class="mp-proof secondary" ${collection?`data-collection-id="${esc(r.id)}"`:`data-fund-detail="${kind}" data-id="${esc(r.id)}"`}>${icon('document')}รายละเอียด</button></div></article>`;
 }).join('')}</div>`;
}
function mpFundLedger(main){
 const sections=[...main.querySelectorAll('.fund-ledger-section')];if(!sections.length)return;
 const admin=user.role==='admin',expenses=(db.expenses||[]).filter(r=>!r.deleted_at&&(admin||!r.voided)),incomes=(db.incomes||[]).filter(r=>!r.deleted_at);
 const cards=mpCard('รายจ่าย','wallet',groupFundRows(expenses,'expense',mpFundRows),'','mp-fund-ledger')+mpCard('รายรับเพิ่มเติม','up',groupFundRows(incomes,'income',mpFundRows),'','mp-fund-ledger')+mpCard('รายรับจากการเก็บเงิน','check',mpFundRows(collectionRows(),'collection'),'','mp-fund-ledger');
 sections[0].insertAdjacentHTML('beforebegin',cards);sections.forEach(el=>el.remove());
}
function mpReadingRow(label,value,name=detailIcon(label)){return `<div class="reading-row"><span class="reading-icon">${icon(name)}</span><div><dt>${esc(label)}</dt><dd>${value}</dd></div></div>`;}
function mpFundDetail(kind,id){
 if(!user||!['income','expense'].includes(kind))return;
 const r=(kind==='expense'?db.expenses:db.incomes||[]).find(r=>r.id===id&&!r.deleted_at&&(user.role==='admin'||!r.voided));if(!r)return;
 const admin=user.role==='admin';
 modal(r.title,`<section class="reading-record"><div class="reading-summary"><span class="reading-summary-icon">${icon(kind==='expense'?'wallet':'up')}</span><div><small>${kind==='expense'?'รายจ่าย':'รายรับ'}</small><strong>฿${mpAmount(r.amount)}</strong></div>${fundWorkflowBadge(r,kind)}</div><dl class="reading-list">${mpReadingRow('หมวดหมู่',esc(categoryName(r.category)),'document')}${mpReadingRow(kind==='expense'?'วันที่จ่าย':'วันที่รับเงิน',esc(recordTime(r,kind==='expense'?'spent_on':'received_on')),'calendar')}${mpReadingRow('ผู้รับผิดชอบ',esc(r.responsible_name||'ยังไม่ระบุ'),'users')}${mpReadingRow('หมายเหตุ',esc(r.note||'ไม่มีหมายเหตุ'),'note')}${mpReadingRow('หลักฐาน',`<div class="reading-files">${mpFundFiles(r,kind)||'<span class="sub">ไม่มีไฟล์แนบ</span>'}</div>`,'document')}</dl>${admin?`<div class="reading-actions">${kind==='income'?`<button class="secondary small" data-income-edit="${esc(r.id)}">แก้ไขรายรับ</button>`:editButton(kind,r.id)}${deleteButton(kind,r.id)}</div>`:''}</section>`);
}
const mpReadingModal=modal;modal=function(...args){mpReadingModal(...args);const dialog=document.getElementById('dialog');dialog.classList.toggle('reading-dialog',!!dialog.querySelector('.record-window,.reading-record,.detail-grid'));};
document.addEventListener('click',e=>{const b=e.target.closest('[data-fund-detail]');if(!b)return;e.preventDefault();mpFundDetail(b.dataset.fundDetail,b.dataset.id);});
function mpApply(){if(!user)return;const layout=document.querySelector('.layout');if(!layout)return;mpShell(layout);const main=layout.querySelector('main');
 if(view==='dashboard')mpDashboard(main);
 if(view==='bills'&&user.role!=='admin')main.querySelectorAll('[data-clay-bill]').forEach(original=>{const c=mpCharges().find(c=>c.id===original.dataset.clayBill);if(!c)return;const wrapper=document.createElement('div');wrapper.className='mp-bill-wrap';original.before(wrapper);wrapper.innerHTML=mpBill(c);const source=document.createElement('div');source.className='mp-bill-source';source.hidden=true;source.append(original);wrapper.append(source)});
 if(view==='history'&&user.role!=='admin'){const head=main.querySelector('.page-head'),demo=main.querySelector('.demo-banner');main.replaceChildren();if(demo)main.append(demo);if(head)main.append(head);main.insertAdjacentHTML('beforeend',mpCard('ประวัติการชำระเงิน','history',mpPaymentRows(mpPayments(),false,true),'','mp-history-card'))}
 if(view==='fund'){mpFundLedger(main);const summary=main.querySelector('.clay-fund-panel');if(summary){const income=Number(db.fund_totals?.income||0),expense=Number(db.fund_totals?.expense||0);summary.outerHTML=`<section class="mp-stats">${mpStat('ยอดเงินส่วนกลาง',income-expense,'ยอดคงเหลือที่ยืนยันแล้ว','main','wallet')}${mpStat('รายรับทั้งหมด',income,'รวมรายรับจากการเก็บเงิน','mint','check')}${mpStat('รายจ่ายทั้งหมด',expense,'รายการจ่ายที่เสร็จสิ้นแล้ว','purple','document')}</section>${mpFundChart()}`}}
}
function mpUnifyStats(main){
 main.querySelectorAll('.stats').forEach(group=>{
  const cards=[...group.children];if(!cards.length||cards.some(card=>!card.matches('.stat')))return;
  const replacement=document.createElement('section');replacement.className='mp-stats';replacement.setAttribute('aria-label','สรุปการเงิน');
  cards.forEach((card,index)=>{const label=card.querySelector('.label')?.textContent||'',value=card.querySelector('.amount')?.textContent||'',note=card.querySelector('small')?.textContent||'';replacement.insertAdjacentHTML('beforeend',`<article class="mp-stat mp-stat-${index===0?'main':index===1?'mint':'purple'}"><div class="mp-stat-label">${icon(index===0?'wallet':index===1?'document':'check')}${esc(label)}</div><strong>${esc(value)}</strong><small>${esc(note)}</small></article>`)});
  group.replaceWith(replacement);
 });
}
const mpRender=render;render=function(){mpRender();mpApply();if(user)mpUnifyStats(document.querySelector('.material-shell main'));};
document.addEventListener('click',e=>{const button=e.target.closest('[data-mp-bill]');if(!button||!user)return;e.preventDefault();e.stopImmediatePropagation();const id=button.dataset.mpBill;if(mpCharges().some(c=>c.id===id&&c.profile_id===user.id))materialOpenCharge(id)},true);
if(user)render();

function recentLoginRows(){
 if(recentLoginsOwner!==user?.id){recentLoginsOwner=user?.id;recentLoginsExpanded=false}
 const rows=db.recent_logins||[];
 return `<div id="recent-login-rows">${rows.map((p,i)=>`<div class="summary-line" ${i>=5&&!recentLoginsExpanded?'hidden':''} data-recent-login><span>${icon('users')} ${esc(p.name)}<small class="help">${esc(p.student_id)}</small></span><time class="help">${dateTime(p.last_login_at)}</time></div>`).join('')||'<p class="help">ยังไม่มีประวัติเข้าสู่ระบบ</p>'}</div>${rows.length>5?`<button type="button" class="secondary small" data-toggle-recent-logins aria-controls="recent-login-rows" aria-expanded="${recentLoginsExpanded}">${recentLoginsExpanded?'ย่อรายการ':'ดูทั้งหมด '+rows.length+' คน'}</button>`:''}`;
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-toggle-recent-logins]');if(!b)return;recentLoginsExpanded=!recentLoginsExpanded;document.querySelectorAll('[data-recent-login]').forEach((el,i)=>el.hidden=i>=5&&!recentLoginsExpanded);b.setAttribute('aria-expanded',String(recentLoginsExpanded));b.textContent=recentLoginsExpanded?'ย่อรายการ':'ดูทั้งหมด '+(db.recent_logins||[]).length+' คน'});
