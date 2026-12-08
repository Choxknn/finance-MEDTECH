(() => {
  'use strict';

  let registrationPromise = null;
  const FLOAT_ID = 'admin-push-floater';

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

  function updateFloatPosition(node) {
    const topbar = document.querySelector('.workspace > .topbar');
    const rect = topbar?.getBoundingClientRect();
    const visibleBottom = rect && rect.bottom > 0
      ? rect.bottom
      : (topbar?.offsetHeight || 83);
    const top = Math.max(96, Math.ceil(visibleBottom + 12));
    node.style.setProperty('--admin-push-float-top', top + 'px');
  }

  function syncFloatingTab() {
    const current = document.getElementById(FLOAT_ID);
    const shouldShow = isAdminLive()
      && pushSupported()
      && Notification.permission !== 'granted';

    // Once permission is granted, remove the prompt entirely on this device.
    if (!shouldShow) {
      current?.remove();
      return;
    }

    let tab = current;
    if (!tab) {
      tab = document.createElement('div');
      tab.id = FLOAT_ID;
      tab.className = 'admin-push-floater';
      tab.innerHTML = `
        <button type="button" class="admin-push-floater-button" data-admin-push-toggle>
          <span class="admin-push-floater-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"></path>
              <path d="M10 21h4"></path>
            </svg>
          </span>
          <span class="admin-push-floater-copy">เปิดการแจ้งเตือนมือถือ</span>
          <span class="admin-push-floater-arrow" aria-hidden="true">›</span>
        </button>`;
      document.body.append(tab);
    }

    const button = tab.querySelector('[data-admin-push-toggle]');
    const copy = tab.querySelector('.admin-push-floater-copy');
    if (button) button.disabled = false;
    if (copy) copy.textContent = Notification.permission === 'denied'
      ? 'วิธีอนุญาตการแจ้งเตือน'
      : 'เปิดการแจ้งเตือนมือถือ';
    tab.setAttribute('aria-label', 'การแจ้งเตือนสำหรับแอดมิน');
    updateFloatPosition(tab);
  }

  async function togglePush() {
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

  document.addEventListener('click', async event => {
    const toggle = event.target.closest?.('[data-admin-push-toggle]');
    if (!toggle) return;
    event.preventDefault();
    if (toggle.disabled) return;
    toggle.disabled = true;
    try {
      await togglePush();
    } catch (error) {
      message(error?.message || 'ตั้งค่าการแจ้งเตือนไม่สำเร็จ');
    } finally {
      syncFloatingTab();
    }
  });

  const app = document.getElementById('app');
  if (app && 'MutationObserver' in window) {
    const observer = new MutationObserver(syncFloatingTab);
    observer.observe(app, { childList: true, subtree: true });
  }

  window.addEventListener('load', syncFloatingTab);
  window.addEventListener('resize', () => {
    const tab = document.getElementById(FLOAT_ID);
    if (tab) updateFloatPosition(tab);
  }, { passive: true });
  window.addEventListener('scroll', () => {
    const tab = document.getElementById(FLOAT_ID);
    if (tab) updateFloatPosition(tab);
  }, { passive: true });
  document.addEventListener('visibilitychange', syncFloatingTab);
  window.addEventListener('focus', syncFloatingTab);
  syncFloatingTab();
})();
