import webpush from 'npm:web-push@3.6.7';

export const ADMIN_PUSH_PUBLIC_KEY = 'BIF9iZg19cAUuneFY0mOKzzbEwdJ_YEA8txRroGJiexNhdxTVjdtjuv9oA9nHLgSbnP92zP3dCWC2f7M55oHv1c';

type AdminPushPayload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
};

export function queueAdminPush(
  db: any,
  payload: AdminPushPayload,
  logLabel = 'Admin Push delivery failed',
) {
  const task = sendAdminPush(db, payload);
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(task.catch(() => console.warn(logLabel)));
  else void task.catch(() => console.warn(logLabel));
}

export async function sendAdminPush(
  db: any,
  payload: AdminPushPayload,
  targetProfileIds: string[] | null = null,
) {
  const adminQuery = db.from('profiles')
    .select('id')
    .eq('role', 'admin')
    .eq('active', true)
    .is('deleted_at', null);
  const admins = targetProfileIds?.length
    ? await adminQuery.in('id', targetProfileIds)
    : await adminQuery;
  if (admins.error) throw admins.error;
  const adminIds = (admins.data || []).map((row: any) => row.id);
  if (!adminIds.length) return { sent: 0, failed: 0, removed: 0 };

  const found = await db.from('admin_push_subscriptions')
    .select('id,profile_id,endpoint,p256dh,auth')
    .in('profile_id', adminIds);
  if (found.error) throw found.error;
  const subscriptions = found.data || [];
  if (!subscriptions.length) return { sent: 0, failed: 0, removed: 0 };

  const keyResult = await db.rpc('get_admin_push_vapid_private_key');
  if (keyResult.error) throw keyResult.error;
  const privateKey = String(keyResult.data || '').trim();
  if (!privateKey) throw new Error('ยังไม่ได้ตั้งค่า VAPID สำหรับ Push Notification');

  webpush.setVapidDetails(
    'https://choxknn.github.io/finance-MEDTECH/',
    ADMIN_PUSH_PUBLIC_KEY,
    privateKey,
  );

  const message = JSON.stringify({
    title: String(payload.title || 'Finance MEDTECH').slice(0, 90),
    body: String(payload.body || 'มีการแจ้งเตือนใหม่').slice(0, 180),
    url: String(payload.url || 'https://choxknn.github.io/finance-MEDTECH/?view=dashboard').slice(0, 500),
    tag: String(payload.tag || 'finance-medtech-admin').slice(0, 100),
  });

  let sent = 0;
  let failed = 0;
  let removed = 0;
  await Promise.all(subscriptions.map(async (subscription: any) => {
    try {
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      }, message, { TTL: 3600, urgency: 'high' });
      sent++;
    } catch (error) {
      const status = Number((error as any)?.statusCode || (error as any)?.status || 0);
      if (status === 404 || status === 410) {
        const deletion = await db.from('admin_push_subscriptions')
          .delete()
          .eq('id', subscription.id);
        if (!deletion.error) removed++;
      } else {
        failed++;
        console.warn('Admin Push delivery failed', status || 'unknown');
      }
    }
  }));
  return { sent, failed, removed };
}
