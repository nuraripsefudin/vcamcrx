/*
 * popup.js — Logika POPUP MODE.
 * Popup harus ringan: preview kecil, kontrol penting, sisanya di Studio.
 * Semua data & konfigurasi SAMA dengan Full Studio (chrome.storage + IndexedDB).
 */

(function popupApp() {
  'use strict';

  const storage = VCS.storage;
  const media = VCS.media;
  const Renderer = VCS.VirtualCameraRenderer;

  const $ = function (sel) {
    return document.querySelector(sel);
  };

  let config = null;
  let mediaIndex = [];
  let renderer = null;
  let currentMediaId = null;
  let busy = false;

  function send(message) {
    return chrome.runtime.sendMessage(message).catch(function (err) {
      return { error: err && err.message ? err.message : String(err) };
    });
  }

  // ---------------------------------------------------------------
  // Toast
  // ---------------------------------------------------------------
  function showToast(message, type) {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast ' + (type === 'error' ? 'err' : type === 'success' ? 'ok' : 'info');
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      el.style.transition = 'opacity .2s ease';
      setTimeout(function () {
        el.remove();
      }, 220);
    }, 4200);
  }

  // ---------------------------------------------------------------
  // Update konfigurasi
  // ---------------------------------------------------------------
  async function updateConfig(patch) {
    const res = await send({ type: 'VCS_SET_CONFIG', patch: patch });
    if (res && res.config) config = res.config;
  }

  async function setEnabled(enabled) {
    await send({ type: 'VCS_SET_ENABLED', enabled: enabled });
    await refresh(false);
  }

  function findMeta(id) {
    for (let i = 0; i < mediaIndex.length; i++) {
      if (mediaIndex[i].id === id) return mediaIndex[i];
    }
    return null;
  }

  // ---------------------------------------------------------------
  // Muat state & render
  // ---------------------------------------------------------------
  async function refresh(isInitial) {
    const res = await send({ type: 'VCS_GET_CONFIG' });
    if (!res || !res.config) return;
    config = res.config;
    mediaIndex = res.mediaIndex || [];

    applyToRenderer();
    renderUI();
    await syncMedia(isInitial);
  }

  function applyToRenderer() {
    if (!renderer) return;
    renderer.setCanvasSize(config.canvas.width, config.canvas.height);
    renderer.setFps(config.fps);
    renderer.setTransform(config.transform);
    renderer.setMotion(config.motion);
    if (!renderer.running) renderer.start();
  }

  async function syncMedia(force) {
    const id = config.selectedMediaId;
    if (!force && id === currentMediaId) return;
    currentMediaId = id;
    if (!id) {
      renderer.clearMedia();
      updateEmptyState();
      return;
    }
    const rec = await media.getFile(id);
    if (!rec) {
      showToast('Media tidak ditemukan di penyimpanan.', 'error');
      renderer.clearMedia();
      updateEmptyState();
      return;
    }
    const kind = rec.mimeType && rec.mimeType.indexOf('video/') === 0 ? 'video' : 'image';
    const meta = findMeta(id);
    try {
      await renderer.setMediaFromBlob(rec.blob, kind, meta ? meta.name : 'media');
    } catch (err) {
      showToast('Gagal memuat media: ' + err.message, 'error');
    }
    updateEmptyState();
  }

  function updateEmptyState() {
    const has = !!(renderer && renderer.media);
    $('#stageEmpty').classList.toggle('hidden', has);
  }

  function renderUI() {
    // Toggle & status
    $('#masterToggle').checked = !!config.enabled;
    const pill = $('#statusPill');
    pill.classList.toggle('on', !!config.enabled);
    pill.classList.toggle('off', !config.enabled);
    $('#statusText').textContent = config.enabled ? 'ON' : 'OFF';
    $('#toggleHint').textContent = config.enabled
      ? 'Website akan menerima media Anda'
      : 'Kamera asli akan digantikan media Anda';

    // Media select
    const sel = $('#mediaSelect');
    sel.innerHTML = '';
    if (!mediaIndex.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '— Belum ada media —';
      sel.appendChild(opt);
    } else {
      mediaIndex.forEach(function (m) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = (m.kind === 'video' ? '🎬 ' : '🖼 ') + m.name;
        sel.appendChild(opt);
      });
    }
    sel.value = config.selectedMediaId || '';
    $('#mediaCount').textContent = String(mediaIndex.length);

    // Info media aktif
    const meta = findMeta(config.selectedMediaId);
    $('#activeName').textContent = meta ? meta.name : 'Belum ada media aktif';
    $('#activeKind').textContent = meta ? (meta.kind === 'video' ? 'VIDEO' : 'GAMBAR') : '-';

    // Mini settings
    $('#motionToggle').checked = !!config.motion.enabled;
    $('#quickToggle').checked = !!config.quickButton.enabled;
    $('#uploadBtn').disabled = busy;
  }

  // ---------------------------------------------------------------
  // Menambah media
  // ---------------------------------------------------------------
  async function saveIndex(list) {
    mediaIndex = list;
    await storage.setMediaIndex(list);
  }

  async function handleFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    busy = true;
    renderUI();
    const added = [];
    for (let i = 0; i < files.length; i++) {
      try {
        const meta = await media.addMediaFromFile(files[i]);
        added.push(meta);
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
    if (added.length) {
      const list = mediaIndex.concat(added);
      await saveIndex(list);
      await updateConfig({ selectedMediaId: added[0].id });
      showToast(added.length + ' media ditambahkan.', 'success');
    }
    busy = false;
    await refresh(true);
  }

  async function handleUrl() {
    const input = $('#urlInput');
    const url = input.value.trim();
    if (!url) return;
    const btn = $('#urlAddBtn');
    btn.disabled = true;
    btn.textContent = 'Memuat…';
    try {
      const meta =
        url.indexOf('data:') === 0 ? await media.addMediaFromDataUrl(url) : await media.addMediaFromUrl(url);
      const list = mediaIndex.concat([meta]);
      await saveIndex(list);
      await updateConfig({ selectedMediaId: meta.id });
      input.value = '';
      $('#urlRow').classList.add('hidden');
      showToast('Media dari URL berhasil ditambahkan.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tambah';
      await refresh(true);
    }
  }

  // ---------------------------------------------------------------
  // Event binding
  // ---------------------------------------------------------------
  function bindEvents() {
    $('#masterToggle').addEventListener('change', function (e) {
      setEnabled(e.target.checked);
    });

    $('#motionToggle').addEventListener('change', function (e) {
      updateConfig({ motion: { enabled: e.target.checked } });
    });

    $('#quickToggle').addEventListener('change', function (e) {
      updateConfig({ quickButton: { enabled: e.target.checked } });
    });

    $('#uploadBtn').addEventListener('click', function () {
      $('#fileInput').click();
    });

    $('#fileInput').addEventListener('change', function (e) {
      handleFiles(e.target.files);
      e.target.value = '';
    });

    $('#urlBtn').addEventListener('click', function () {
      $('#urlRow').classList.toggle('hidden');
      if (!$('#urlRow').classList.contains('hidden')) {
        $('#urlInput').focus();
      }
    });

    $('#urlAddBtn').addEventListener('click', handleUrl);

    $('#urlInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') handleUrl();
    });

    $('#mediaSelect').addEventListener('change', function (e) {
      const id = e.target.value || null;
      updateConfig({ selectedMediaId: id });
    });

    $('#openStudioBtn').addEventListener('click', function () {
      chrome.tabs.create({ url: chrome.runtime.getURL('studio.html') });
      window.close();
    });

    $('#openLibraryBtn').addEventListener('click', function () {
      chrome.tabs.create({ url: chrome.runtime.getURL('studio.html') + '#view=media' });
      window.close();
    });

    // Drag & drop ke popup.
    document.addEventListener('dragover', function (e) {
      e.preventDefault();
    });
    document.addEventListener('drop', function (e) {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        handleFiles(e.dataTransfer.files);
      } else if (e.dataTransfer && e.dataTransfer.getData) {
        const text = e.dataTransfer.getData('text');
        if (text && /^(https?:|data:)/.test(text)) {
          $('#urlInput').value = text;
          $('#urlRow').classList.remove('hidden');
          handleUrl();
        }
      }
    });

    // Paste gambar atau URL (CTRL + V).
    document.addEventListener('paste', function (e) {
      const items = e.clipboardData && e.clipboardData.items;
      if (items && items.length) {
        const imageFiles = [];
        for (let i = 0; i < items.length; i++) {
          if (items[i].type && items[i].type.indexOf('image/') === 0) {
            const f = items[i].getAsFile();
            if (f) imageFiles.push(f);
          }
        }
        if (imageFiles.length) {
          e.preventDefault();
          handleFiles(imageFiles);
          return;
        }
      }
      const text = e.clipboardData && e.clipboardData.getData ? e.clipboardData.getData('text') : '';
      if (text && /^(https?:|data:)/.test(text.trim())) {
        $('#urlInput').value = text.trim();
        $('#urlRow').classList.remove('hidden');
        handleUrl();
      }
    });
  }

  // ---------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------
  async function init() {
    const res = await send({ type: 'VCS_GET_CONFIG' });
    config = res && res.config ? res.config : storage.cloneConfig({});
    mediaIndex = res && res.mediaIndex ? res.mediaIndex : [];

    renderer = new Renderer({
      canvas: $('#previewCanvas'),
      width: config.canvas.width,
      height: config.canvas.height,
      fps: config.fps,
      transform: config.transform,
      motion: config.motion
    });
    renderer.onError = function (msg) {
      showToast(msg, 'error');
    };
    renderer.start();

    bindEvents();
    await refresh(true);
    updateEmptyState();

    // Sinkronisasi real-time lintas mode (popup <-> studio).
    storage.onChanged(function () {
      refresh(false);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
