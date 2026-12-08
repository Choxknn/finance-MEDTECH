(() => {
  'use strict';

  let registrationPromise = null;
  let syncing = false;

  const isAdminLive = () => typeof user !== 'undefined'
    && user?.role === 'admin'
    && typeof cfg !== 'undefined'
    && cfg?.mode === 'live';

  function message(text) {
    if (typeof toast === 'function') toast(text);
    else {
      const node = document.getElementById('toast');
      if (node) {
        node.textContent = text;
        node.style.display = 'block';
      }
    }
  }

  function base64UrlToBytes(value) {
    const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function pushSupported() {
    return window.isSecureContext
      && 'serviceWorker' in navigator
      && 'PushManager' in window
      && 'Notification' in window;
  }

  function isIOS() {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isInstalled() {
    return navigator.standalone === true
      || window.matchMedia?.('(display-mode: standalone)').matches === true;
  }

  function getRegistration() {
    if (!pushSupported()) return Promise.reject(new Error('เบราว์เซอร์นี้ยังไม่รองรับ Push Notification'));
    if (!registrationPromise) {
      const scriptUrl = new URL('./admin-push-sw.js', document.baseURI);
      const scope = new URL('./', document.baseURI).pathname;
      registrationPromise = navigator.serviceWorker.register(scriptUrl.href, { scope })
        .then(() => navigator.serviceWorker.ready)
        .catch(error => {
          registrationPromise = null;
          throw error;
        });
    }
    return registrationPromise;
  }

  function setText(node, value) {
    if (node && node.textContent !== value) node.textContent = value;
  }

  async function syncControls() {
    if (syncing || !isAdminLive()) return;
    const toggle = document.querySelector('[data-admin-push-toggle]');
    if (!toggle) return;
    syncing = true;
    const test = document.querySelector('[data-admin-push-test]');
    const hint = document.querySelector('[data-admin-push-hint]');
    try {
      if (!pushSupported()) {
        setText(toggle, 'อุปกรณ์นี้ไม่รองรับ');
        toggle.disabled = true;
        if (test) test.disabled = true;
        setText(hint, 'ลองเปิดผ่านเบราว์เซอร์ที่รองรับและใช้ HTTPS');
        return;
      }
      const reg = await getRegistration();
      const subscription = await reg.pushManager.getSubscription();
      setText(toggle, subscription ? 'ปิดการแจ้งเตือนมือถือ' : 'เปิดการแจ้งเตือนมือถือ');
      toggle.dataset.enabled = subscription ? 'true' : 'false';
      toggle.disabled = false;
      if (test) test.disabled = !subscription;
      setText(hint, subscription
        ? 'อุปกรณ์นี้พร้อมรับแจ้งเตือนเมื่อมีสลิปใหม่รอตรวจสอบ'
        : 'เปิดใช้งานบนอุปกรณ์นี้เพื่อรับแจ้งเตือน แม้ไม่ได้เปิดหน้าเว็บ');
    } catch (error) {
      setText(toggle, 'ตั้งค่าการแจ้งเตือนไม่สำเร็จ');
      toggle.disabled = false;
      if (test) test.disabled = true;
      setText(hint, error?.message || 'ไม่สามารถเตรียมระบบแจ้งเตือนได้');
    } finally {
      syncing = false;
    }
  }

  async function togglePush(button) {
    if (!isAdminLive()) throw new Error('ระบบนี้เปิดให้เฉพาะแอดมินเท่านั้น');
    if (!pushSupported()) throw new Error('เบราว์เซอร์นี้ยังไม่รองรับ Push Notification');
    if (isIOS() && !isInstalled()) {
      throw new Error('บน iPhone/iPad ต้องเพิ่ม Finance MEDTECH ไปยังหน้าจอโฮมก่อน (แชร์ > เพิ่มไปยังหน้าจอโฮม)');
    }

    const reg = await getRegistration();
    const current = await reg.pushManager.getSubscription();
    if (current) {
      await api('admin-push-unsubscribe', { endpoint: current.endpoint });
      await current.unsubscribe();
      message('ปิดการแจ้งเตือนบนอุปกรณ์นี้แล้ว');
      return;
    }

    if (Notification.permission === 'denied') {
      throw new Error('การแจ้งเตือนถูกปิดไว้ กรุณาอนุญาตในการตั้งค่าเว็บไซต์ของเบราว์เซอร์');
    }
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('ยังไม่ได้อนุญาตให้ส่งการแจ้งเตือน');

    const config = await api('admin-push-config');
    if (!config?.public_key) throw new Error('ไม่พบกุญแจ Push Notification');
    const subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToBytes(config.public_key),
    });
    try {
      await api('admin-push-subscribe', {
        subscription: subscription.toJSON(),
        user_agent: navigator.userAgent.slice(0, 300),
      });
    } catch (error) {
      await subscription.unsubscribe().catch(() => {});
      throw error;
    }
    message('เปิดรับ Push Notification สำหรับแอดมินแล้ว');
  }

  async function sendTest(button) {
    if (!isAdminLive()) throw new Error('ระบบนี้เปิดให้เฉพาะแอดมินเท่านั้น');
    button.disabled = true;
    try {
      await api('admin-push-test');
      message('ส่งการแจ้งเตือนทดสอบแล้ว');
    } finally {
      button.disabled = false;
    }
  }

  document.addEventListener('click', async event => {
    const toggle = event.target.closest?.('[data-admin-push-toggle]');
    const test = event.target.closest?.('[data-admin-push-test]');
    if (!toggle && !test) return;
    event.preventDefault();
    const button = toggle || test;
    if (button.disabled) return;
    button.disabled = true;
    try {
      if (toggle) await togglePush(toggle);
      else await sendTest(test);
    } catch (error) {
      message(error?.message || 'ตั้งค่าการแจ้งเตือนไม่สำเร็จ');
    } finally {
      button.disabled = false;
      syncControls();
    }
  });

  const app = document.getElementById('app');
  if (app && 'MutationObserver' in window) {
    const observer = new MutationObserver(() => {
      if (isAdminLive() && document.querySelector('[data-admin-push-toggle]')) syncControls();
    });
    observer.observe(app, { childList: true, subtree: true });
  }
})();
