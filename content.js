/*
 * content.js
 * ---------------------------------------------------------------
 * Berjalan di ISOLATED world pada setiap halaman (dijalankan via
 * chrome.scripting.executeScript world:"ISOLATED").
 *
 * Perannya:
 *   - JEMBATAN antara background service worker dan injected.js
 *     (MAIN world) melalui window.postMessage.
 *   - Mengambil bytes media dari background lalu meneruskannya ke
 *     injected.js sebagai ArrayBuffer.
 *   - Mengelola tombol "Quick Access" mengambang di halaman.
 */

(function contentMain() {
  'use strict';

  if (window.__VCS_CONTENT__) return;
  window.__VCS_CONTENT__ = true;

  const state = {
    config: null,
    mediaIndex: [],
    injectedReady: false,
    // mediaId -> { parts:[Uint8Array], received, total, meta }
    incoming: {}
  };

  function bg(message) {
    return chrome.runtime.sendMessage(message).catch(function (err) {
      return { error: err && err.message ? err.message : String(err) };
    });
  }

  function toInjected(payload, transfer) {
    payload.__vcs = true;
    payload.source = 'cs';
    try {
      if (transfer && transfer.length) {
        window.postMessage(payload, '*', transfer);
      } else {
        window.postMessage(payload, '*');
      }
    } catch (e) {
      /* diabaikan */
    }
  }

  // ----------------------------------------------------------------
  // Menerima pesan dari injected.js (MAIN world)
  // ----------------------------------------------------------------
  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__vcs !== true || data.source !== 'inj') return;

    if (data.type === 'VCS_HELLO') {
      state.injectedReady = true;
      if (state.config) {
        toInjected({ type: 'VCS_CONFIG', config: state.config });
      } else {
        requestConfig();
      }
    } else if (data.type === 'VCS_REQUEST_MEDIA') {
      requestMediaBytes(data.mediaId);
    } else if (data.type === 'VCS_STATE') {
      updateQuickButtonStatus(data);
    } else if (data.type === 'VCS_ERROR') {
      showToast(data.message || 'Terjadi kesalahan pada Virtual Camera.', 'error');
    } else if (data.type === 'VCS_MEDIA_LOADED') {
      showToast('Media berhasil dimuat ke Virtual Camera.', 'success');
    }
  });

  // ----------------------------------------------------------------
  // Konfigurasi dari background
  // ----------------------------------------------------------------
  function requestConfig() {
    bg({ type: 'VCS_GET_CONFIG' }).then(function (res) {
      if (res && res.config) {
        applyConfig(res.config, res.mediaIndex || []);
      }
    });
  }

  function applyConfig(config, mediaIndex) {
    state.config = config;
    if (mediaIndex) state.mediaIndex = mediaIndex;

    // Teruskan konfigurasi ke injected.
    toInjected({ type: 'VCS_CONFIG', config: config });

    // Kelola tombol quick access.
    updateQuickButton(config);

    // Jika virtual camera mati, bersihkan media di injected.
    if (!config.enabled && state.injectedReady) {
      toInjected({ type: 'VCS_CLEAR_MEDIA' });
    }
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || !message.type) return;

    if (message.type === 'VCS_CONFIG_UPDATE') {
      applyConfig(message.config, message.mediaIndex);
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === 'VCS_MEDIA_CHUNK') {
      handleMediaChunk(message);
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === 'VCS_MEDIA_ERROR') {
      const pend = state.incoming[message.mediaId];
      delete state.incoming[message.mediaId];
      toInjected({
        type: 'VCS_MEDIA_ERROR',
        mediaId: message.mediaId,
        message: message.message || 'Media gagal dimuat.'
      });
      showToast(message.message || 'Media gagal dimuat.', 'error');
      sendResponse({ ok: true });
      return true;
    }
  });

  // ----------------------------------------------------------------
  // Pengambilan bytes media dari background (chunked base64)
  // ----------------------------------------------------------------
  function requestMediaBytes(mediaId) {
    if (!mediaId) return;
    state.incoming[mediaId] = { parts: [], received: 0, total: 0, meta: null };
    bg({ type: 'VCS_GET_MEDIA', mediaId: mediaId }).then(function (res) {
      if (res && res.error) {
        delete state.incoming[mediaId];
        toInjected({ type: 'VCS_MEDIA_ERROR', mediaId: mediaId, message: res.error });
        showToast(res.error, 'error');
      }
      // Chunk sebenarnya dikirim background lewat VCS_MEDIA_CHUNK.
    });
  }

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function handleMediaChunk(message) {
    const entry = state.incoming[message.mediaId] || {
      parts: [],
      received: 0,
      total: 0,
      meta: null
    };
    entry.total = message.total;
    entry.meta = {
      mimeType: message.mimeType,
      kind: message.kind,
      name: message.name
    };
    try {
      entry.parts[message.index] = base64ToUint8(message.data);
    } catch (e) {
      delete state.incoming[message.mediaId];
      toInjected({
        type: 'VCS_MEDIA_ERROR',
        mediaId: message.mediaId,
        message: 'Gagal mendekode data media.'
      });
      return;
    }
    entry.received++;
    state.incoming[message.mediaId] = entry;

    if (entry.received >= entry.total) {
      // Gabungkan semua bagian menjadi satu ArrayBuffer.
      let totalLen = 0;
      for (let i = 0; i < entry.parts.length; i++) {
        totalLen += entry.parts[i] ? entry.parts[i].length : 0;
      }
      const all = new Uint8Array(totalLen);
      let offset = 0;
      for (let i = 0; i < entry.parts.length; i++) {
        const part = entry.parts[i];
        if (!part) continue;
        all.set(part, offset);
        offset += part.length;
      }
      delete state.incoming[message.mediaId];

      toInjected(
        {
          type: 'VCS_MEDIA_READY',
          mediaId: message.mediaId,
          buffer: all.buffer,
          mimeType: entry.meta.mimeType,
          kind: entry.meta.kind,
          name: entry.meta.name
        },
        [all.buffer]
      );
    }
  }

  // ----------------------------------------------------------------
  // QUICK ACCESS FLOATING BUTTON
  // ----------------------------------------------------------------
  let btnHost = null;
  let btnState = { enabled: false, hasMedia: false };

  function updateQuickButton(config) {
    const qb = config.quickButton || {};
    if (qb.enabled) {
      ensureQuickButton();
      positionQuickButton(qb);
      btnState.enabled = !!config.enabled;
      renderQuickButton();
    } else if (btnHost) {
      btnHost.remove();
      btnHost = null;
    }
  }

  function updateQuickButtonStatus(data) {
    btnState.enabled = !!data.enabled;
    btnState.hasMedia = !!data.hasMedia;
    renderQuickButton();
  }

  function ensureQuickButton() {
    if (btnHost || !document.documentElement) return;
    btnHost = document.createElement('div');
    btnHost.id = 'vcs-quick-button-host';
    btnHost.style.position = 'fixed';
    btnHost.style.zIndex = '2147483646';
    btnHost.style.top = '0';
    btnHost.style.left = '0';
    btnHost.style.width = '0';
    btnHost.style.height = '0';
    const shadow = btnHost.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial;}' +
      '.vcs-btn{position:fixed;display:flex;align-items:center;gap:8px;padding:8px 12px;' +
      'border-radius:999px;background:linear-gradient(135deg,#6d28d9,#0891b2);color:#fff;' +
      'font-family:Segoe UI,system-ui,sans-serif;font-size:12px;font-weight:600;' +
      'box-shadow:0 6px 20px rgba(0,0,0,.35);cursor:grab;user-select:none;' +
      'border:1px solid rgba(255,255,255,.18);backdrop-filter:blur(6px);transition:transform .15s,opacity .2s;}' +
      '.vcs-btn:hover{transform:scale(1.04);}' +
      '.vcs-btn.dragging{cursor:grabbing;}' +
      '.vcs-dot{width:9px;height:9px;border-radius:50%;background:#ef4444;box-shadow:0 0 6px #ef4444;}' +
      '.vcs-btn.on .vcs-dot{background:#22c55e;box-shadow:0 0 8px #22c55e;}' +
      '.vcs-label{white-space:nowrap;}' +
      '.vcs-mini{opacity:.85;font-size:10px;}' +
      '</style>' +
      '<div class="vcs-btn" part="btn">' +
      '<span class="vcs-dot"></span>' +
      '<span class="vcs-label">Virtual Camera</span>' +
      '<span class="vcs-mini"></span>' +
      '</div>';
    (document.body || document.documentElement).appendChild(btnHost);

    const btn = shadow.querySelector('.vcs-btn');
    // Klik (tanpa drag) => toggle.
    btn.addEventListener('click', function () {
      if (btn.__vcsDragged) {
        btn.__vcsDragged = false;
        return;
      }
      bg({ type: 'VCS_TOGGLE_ENABLED' });
    });
    makeDraggable(btn, shadow);
  }

  function renderQuickButton() {
    if (!btnHost) return;
    const shadow = btnHost.shadowRoot;
    if (!shadow) return;
    const btn = shadow.querySelector('.vcs-btn');
    const mini = shadow.querySelector('.vcs-mini');
    if (!btn) return;
    if (btnState.enabled) {
      btn.classList.add('on');
    } else {
      btn.classList.remove('on');
    }
    if (mini) mini.textContent = btnState.enabled ? 'ON' : 'OFF';
    btn.title = btnState.enabled ? 'Virtual Camera AKTIF - klik untuk mematikan' : 'Virtual Camera MATI - klik untuk menyalakan';
  }

  function positionQuickButton(qb) {
    if (!btnHost || !btnHost.shadowRoot) return;
    const btn = btnHost.shadowRoot.querySelector('.vcs-btn');
    if (!btn) return;
    const margin = 18;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (qb.x != null && qb.y != null) {
      btn.style.left = Math.max(0, Math.min(w - 60, qb.x)) + 'px';
      btn.style.top = Math.max(0, Math.min(h - 40, qb.y)) + 'px';
      btn.style.right = 'auto';
      btn.style.bottom = 'auto';
      return;
    }
    // Preset posisi.
    btn.style.left = 'auto';
    btn.style.top = 'auto';
    btn.style.right = 'auto';
    btn.style.bottom = 'auto';
    switch (qb.position) {
      case 'tl':
        btn.style.left = margin + 'px';
        btn.style.top = margin + 'px';
        break;
      case 'tr':
        btn.style.right = margin + 'px';
        btn.style.top = margin + 'px';
        break;
      case 'bl':
        btn.style.left = margin + 'px';
        btn.style.bottom = margin + 'px';
        break;
      default:
        btn.style.right = margin + 'px';
        btn.style.bottom = margin + 'px';
        break;
    }
  }

  function makeDraggable(btn) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    btn.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      const rect = btn.getBoundingClientRect();
      dragging = true;
      btn.__vcsDragged = false;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      btn.classList.add('dragging');
      btn.style.left = startLeft + 'px';
      btn.style.top = startTop + 'px';
      btn.style.right = 'auto';
      btn.style.bottom = 'auto';
      try {
        btn.setPointerCapture(e.pointerId);
      } catch (err) {
        /* diabaikan */
      }
    });

    btn.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        btn.__vcsDragged = true;
      }
      const w = window.innerWidth;
      const h = window.innerHeight;
      const nl = Math.max(0, Math.min(w - btn.offsetWidth, startLeft + dx));
      const nt = Math.max(0, Math.min(h - btn.offsetHeight, startTop + dy));
      btn.style.left = nl + 'px';
      btn.style.top = nt + 'px';
    });

    btn.addEventListener('pointerup', function (e) {
      if (!dragging) return;
      dragging = false;
      btn.classList.remove('dragging');
      try {
        btn.releasePointerCapture(e.pointerId);
      } catch (err) {
        /* diabaikan */
      }
      if (btn.__vcsDragged) {
        bg({
          type: 'VCS_SET_QUICK_POS',
          x: Math.round(parseFloat(btn.style.left) || 0),
          y: Math.round(parseFloat(btn.style.top) || 0)
        });
      }
    });
  }

  // ----------------------------------------------------------------
  // TOAST NOTIFICATIONS (in-page)
  // ----------------------------------------------------------------
  let toastHost = null;

  function ensureToastHost() {
    if (toastHost || !document.documentElement) return toastHost;
    toastHost = document.createElement('div');
    toastHost.id = 'vcs-toast-host';
    const shadow = toastHost.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial;}' +
      '.wrap{position:fixed;top:16px;right:16px;z-index:2147483647;display:flex;flex-direction:column;gap:8px;' +
      'font-family:Segoe UI,system-ui,sans-serif;max-width:320px;}' +
      '.toast{background:rgba(17,19,28,.96);color:#e6e8f0;border:1px solid rgba(255,255,255,.12);' +
      'border-radius:12px;padding:10px 14px;font-size:12.5px;line-height:1.4;box-shadow:0 10px 30px rgba(0,0,0,.45);' +
      'animation:vcsIn .22s ease;}' +
      '.toast.err{border-color:rgba(239,68,68,.6);}' +
      '.toast.ok{border-color:rgba(34,197,94,.6);}' +
      '@keyframes vcsIn{from{opacity:0;transform:translateY(-6px);}to{opacity:1;transform:none;}}' +
      '</style><div class="wrap"></div>';
    (document.body || document.documentElement).appendChild(toastHost);
    return toastHost;
  }

  function showToast(message, type) {
    if (!state.config || (!state.config.quickButton.enabled && !state.config.enabled)) {
      return; // hindari mengganggu saat fitur tidak aktif
    }
    const host = ensureToastHost();
    if (!host) return;
    const wrap = host.shadowRoot.querySelector('.wrap');
    const el = document.createElement('div');
    el.className = 'toast ' + (type === 'error' ? 'err' : type === 'success' ? 'ok' : '');
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      setTimeout(function () {
        el.remove();
      }, 200);
    }, 4200);
  }

  // ----------------------------------------------------------------
  // INISIALISASI
  // ----------------------------------------------------------------
  function init() {
    // Beri tahu background bahwa content script siap (memicu injeksi MAIN).
    bg({ type: 'VCS_CONTENT_READY' }).then(function (res) {
      if (res && res.config) {
        applyConfig(res.config, res.mediaIndex || []);
      }
    });
    // Cadangan: minta config bila belum diterima.
    setTimeout(function () {
      if (!state.config) requestConfig();
    }, 800);
  }

  if (document.documentElement) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
