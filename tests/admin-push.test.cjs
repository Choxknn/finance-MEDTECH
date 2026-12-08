const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const api = read('supabase/functions/finance-api/index.ts');
const accountAccess = read('supabase/functions/account-access/index.ts');
const lineLogin = read('supabase/functions/line-login/index.ts');
const shop = read('supabase/functions/_shared/shop.ts');
const helper = read('supabase/functions/_shared/admin-push.ts');
const migration = read('supabase/migrations/20261208174654_admin_push_subscriptions.sql');
const frontend = read('web/admin-push.js');
const floatingCss = read('web/admin-push.css');
const worker = read('web/admin-push-sw.js');
const layout = read('web/material-layout.js');
const html = read('web/index.html');

for (const action of ['admin-push-config', 'admin-push-subscribe', 'admin-push-unsubscribe', 'admin-push-test']) {
  const start = api.indexOf(`case '${action}':`);
  assert.notEqual(start, -1, `missing API action ${action}`);
  const next = api.indexOf("\n   case '", start + 1);
  const block = api.slice(start, next < 0 ? undefined : next);
  assert.match(block, /requireAdmin\(\)/, `${action} must require admin on the server`);
}

assert.match(helper, /\.eq\('role',\s*'admin'\)/);
assert.match(helper, /\.eq\('active',\s*true\)/);
assert.match(helper, /\.is\('deleted_at',\s*null\)/);
assert.match(helper, /get_admin_push_vapid_private_key/);
assert.match(helper, /webpush\.sendNotification/);
assert.match(helper, /TTL:\s*3600/);
assert.match(migration, /enable row level security/i);
assert.match(migration, /revoke all on public\.admin_push_subscriptions from public, anon, authenticated/i);
assert.match(migration, /grant all on public\.admin_push_subscriptions to service_role/i);
assert.match(migration, /revoke all on function public\.get_admin_push_vapid_private_key\(\) from public, anon, authenticated/i);
assert.match(migration, /grant execute on function public\.get_admin_push_vapid_private_key\(\) to service_role/i);

assert.match(frontend, /user\?\.role === 'admin'/);
assert.match(frontend, /cfg\?\.mode === 'live'/);
assert.match(frontend, /Notification\.requestPermission\(\)/);
assert.match(frontend, /navigator\.serviceWorker\.register/);
assert.match(frontend, /admin-push-subscribe/);
assert.match(frontend, /admin-push-unsubscribe/);
assert.match(frontend, /เพิ่มไปยังหน้าจอโฮม/);
assert.doesNotMatch(layout, /pushCard|แจ้งเตือนบนมือถือ/,
  'dashboard must no longer contain a push settings card');
assert.match(frontend, /admin-push-floater/);
assert.match(frontend, /Notification\.permission !== 'granted'/);
assert.match(frontend, /current\?\.remove\(\)/);
assert.match(floatingCss, /position:\s*fixed/);
assert.match(floatingCss, /top:\s*var\(--admin-push-float-top,96px\)/);
assert.match(floatingCss, /z-index:\s*29/);
assert.match(html, /admin-push\.css\?v=/);
assert.match(html, /manifest\.webmanifest/);
assert.match(html, /admin-push\.js\?v=/);
assert.match(html, /material-layout\.js\?v=20261209admin-push-floating1/);

assert.match(worker, /addEventListener\('push'/);
assert.match(worker, /showNotification/);
assert.match(worker, /addEventListener\('notificationclick'/);
assert.match(worker, /target\.origin === self\.location\.origin/);

assert.match(api, /queueAdminPaymentPush\(db,pid,charge\.rounds\.title,value\)/);
assert.equal((api.match(/queueAdminPaymentPush\(db,pid,charge\.rounds\.title,value\)/g) || []).length, 2,
  'both overpaid and manual-review slip outcomes must alert admins');
assert.match(api, /case 'admin-push-test':[\s\S]*?requireAdmin\(\)/);
assert.match(helper, /export function queueAdminPush/);
assert.match(helper, /runtime\?\.waitUntil|runtime\.waitUntil/);
assert.match(accountAccess, /function queueNewMemberPush/);
assert.match(accountAccess, /finish_member_invite[\s\S]*?queueNewMemberPush\(db,invite,userId\)/);
assert.ok((accountAccess.match(/queueNewMemberPush\(db,invite,userId\)/g) || []).length >= 2,
  'new-member signup push must cover successful and lost-response completion');
assert.match(lineLogin, /state\.mode==='link'[\s\S]*?queueAdminPush\(db,[\s\S]*?สมาชิกเชื่อม LINE แล้ว/);
assert.match(api, /function queueAdminSlipOkPush/);
assert.equal((api.match(/queueAdminSlipOkPush\(db,/g) || []).length, 2,
  'SlipOK success must notify on initial approval and automatic retry approval');
assert.match(shop, /hadExistingOrder[\s\S]*?if\(!hadExistingOrder[\s\S]*?มีคำสั่งซื้อจากร้านค้า/);

console.log('Admin-only Push Notification security and event-routing checks passed');
