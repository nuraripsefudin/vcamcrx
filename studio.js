/*
 * studio.js — Logika FULL STUDIO MODE.
 *
 * Mengelola: navigasi view, live preview (renderer bersama), transform
 * editor 8-titik, kontrol output, motion, media library, quick button,
 * settings, serta sinkronisasi ke popup & seluruh tab via background.
 */

(function studioApp() {
  'use strict';

  const storage = VCS.storage;
  const media = VCS.media;
  const Renderer = VCS.VirtualCameraRenderer;
  const TransformEditor = VCS.TransformEditor;

  const $ = function (sel) {
    return document.querySelector(sel);
  };
  const $$ = function (sel) {
    return Array.prototype.slice.call(document.querySelectorAll(sel));
  };

  let config = null;
  let mediaIndex = [];
  let renderer = null;
  let editor = null;
  let currentMediaId = null;
  let sortMode = 'newest'; // newest | oldest | name
  let currentView = 'dashboard';

  // ---------------------------------------------------------------
  // Utilitas
  // ---------------------------------------------------------------
  function send(message) {
    return chrome.runtime.sendMessage(message).catch(function (err) {
      return { error: err && err.message ? err.message : String(err) };
    });
  }

  function toast(message, type) {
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
    }, 4400);
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return (i === 0 ? v : v.toFixed(1)) + ' ' + units[i];
  }

  function findMeta(id) {
    for (let i = 0; i < mediaIndex.length; i++) {
      if (mediaIndex[i].id === id) return mediaIndex[i];
    }
    return null;
  }

  // Persist konfigurasi (debounced).
  let persistTimer = null;
  let pendingPatch = {};
  function schedulePersist(patch) {
    pendingPatch = storage.deepMerge(pendingPatch, patch);
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(function () {
      const patchToSend = pendingPatch;
      pendingPatch = {};
      send({ type: 'VCS_SET_CONFIG', patch: patchToSend });
    }, 130);
  }

  function readNumber(el, fallback) {
    const v = parseFloat(el.value);
    return isNaN(v) ? fallback : v;
  }

  function setInputValue(el, value) {
    if (!el) return;
    if (document.activeElement === el) return; // jangan ganggu saat mengetik
    el.value = value;
  }

  // ---------------------------------------------------------------
  // View switching
  // ---------------------------------------------------------------
  const VIEW_NAMES = {
    dashboard: 'Dashboard',
    media: 'Media Library',
    camera: 'Virtual Camera',
    motion: 'Motion Studio',
    settings: 'Settings'
  };

  function setView(name, persist) {
    if (!VIEW_NAMES[name]) name = 'dashboard';
    currentView = name;

    $$('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === name);
    });
    $$('.view').forEach(function (v) {
      v.classList.toggle('active', v.dataset.view === name);
    });
    $('#tbViewName').textContent = VIEW_NAMES[name];

    moveStage(name);

    if (persist) {
      config.prefs.lastView = name;
      schedulePersist({ prefs: { lastView: name } });
    }
  }

  function moveStage(name) {
    const stage = $('#previewStage');
    const slot = document.querySelector('.preview-slot[data-slot="' + name + '"]');
    if (slot) {
      slot.appendChild(stage);
      stage.classList.remove('hidden');
      if (editor) {
        editor.setVisible(!!config.prefs.showHandles && !!renderer.media);
        setTimeout(function () {
          editor.sync();
        }, 30);
      }
    } else {
      stage.classList.add('hidden');
      if (editor) editor.setVisible(false);
    }
  }

  // ---------------------------------------------------------------
  // Sinkronisasi dari storage
  // ---------------------------------------------------------------
  async function refresh(forceMedia) {
    const res = await send({ type: 'VCS_GET_CONFIG' });
    if (!res || !res.config) return;
    config = res.config;
    mediaIndex = res.mediaIndex || [];

    applyToRenderer();
    renderAll();
    await syncMedia(forceMedia);
    updateEditor();
  }

  function applyToRenderer() {
    renderer.setCanvasSize(config.canvas.width, config.canvas.height);
    renderer.setFps(config.fps);
    renderer.setTransform(config.transform);
    renderer.setMotion(config.motion);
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
      toast('Media tidak ditemukan di penyimpanan.', 'error');
      renderer.clearMedia();
      updateEmptyState();
      return;
    }
    const kind = rec.mimeType && rec.mimeType.indexOf('video/') === 0 ? 'video' : 'image';
    const meta = findMeta(id);
    try {
      await renderer.setMediaFromBlob(rec.blob, kind, meta ? meta.name : 'media');
    } catch (err) {
      toast('Gagal memuat media: ' + err.message, 'error');
    }
    updateEmptyState();
  }

  function updateEmptyState() {
    const has = !!(renderer && renderer.media);
    $('#stageEmpty').classList.toggle('hidden', has);
  }

  function updateEditor() {
    if (!editor) return;
    const show = !!config.prefs.showHandles && !!renderer.media;
    editor.setVisible(show);
  }

  // ---------------------------------------------------------------
  // Render seluruh UI dari config
  // ---------------------------------------------------------------
  function renderAll() {
    renderStatus();
    renderStats();
    renderOutputControls();
    renderTransformControls();
    renderMotionControls();
    renderSettings();
    renderMediaGrid();
    renderMediaStrip();
    renderStyleCards();
  }

  function renderStatus() {
    const pill = $('#statusPill');
    pill.classList.toggle('on', !!config.enabled);
    pill.classList.toggle('off', !config.enabled);
    $('#statusText').textContent = config.enabled ? 'ON' : 'OFF';
    $('#masterToggle').checked = !!config.enabled;

    const dot = $('#engineDot');
    const label = $('#engineLabel');
    if (config.enabled && renderer.media) {
      dot.classList.add('on');
      label.textContent = 'Aktif';
    } else if (config.enabled) {
      dot.classList.remove('on');
      label.textContent = 'Aktif (tanpa media)';
    } else {
      dot.classList.remove('on');
      label.textContent = 'Siaga';
    }
  }

  function renderStats() {
    const meta = findMeta(config.selectedMediaId);
    $('#statStatus').textContent = config.enabled ? 'ON' : 'OFF';
    $('#statSource').textContent = meta ? meta.name : '—';
    $('#statResolution').textContent = config.canvas.width + ' × ' + config.canvas.height;
    $('#statFps').textContent = String(config.fps);
    $('#statMotion').textContent = config.motion.enabled ? 'ON · ' + (VCS.motion.STYLE_LABELS[config.motion.style] || config.motion.style) : 'OFF';
    $('#statQuick').textContent = config.quickButton.enabled ? (config.quickButton.visible ? 'ON' : 'ON (tersembunyi)') : 'OFF';
  }

  function renderOutputControls() {
    const preset = $('#outPreset');
    if (!preset.options.length) {
      storage.PRESET_SIZES.forEach(function (p) {
        const o = document.createElement('option');
        o.value = p.width + 'x' + p.height;
        o.textContent = p.label;
        preset.appendChild(o);
      });
      const c = document.createElement('option');
      c.value = 'custom';
      c.textContent = 'Custom';
      preset.appendChild(c);
    }
    const match = storage.PRESET_SIZES.find(function (p) {
      return p.width === config.canvas.width && p.height === config.canvas.height;
    });
    preset.value = match ? match.width + 'x' + match.height : 'custom';

    setInputValue($('#outWidth'), config.canvas.width);
    setInputValue($('#outHeight'), config.canvas.height);

    const fpsSel = $('#outFps');
    if (!fpsSel.options.length) {
      storage.FPS_OPTIONS.forEach(function (f) {
        const o = document.createElement('option');
        o.value = String(f);
        o.textContent = f + ' FPS';
        fpsSel.appendChild(o);
      });
    }
    fpsSel.value = String(config.fps);
  }

  function renderTransformControls() {
    const tr = config.transform;
    setInputValue($('#posX'), Math.round(tr.x));
    setInputValue($('#posY'), Math.round(tr.y));
    setInputValue($('#sizeW'), Math.round(tr.width));
    setInputValue($('#sizeH'), Math.round(tr.height));

    $('#lockAspect').checked = !!tr.lockAspect;

    const sx = $('#scaleX');
    const sy = $('#scaleY');
    if (document.activeElement !== sx) sx.value = tr.scaleX;
    if (document.activeElement !== sy) sy.value = tr.scaleY;
    $('#scaleXVal').textContent = Number(tr.scaleX).toFixed(2);
    $('#scaleYVal').textContent = Number(tr.scaleY).toFixed(2);

    if (document.activeElement !== $('#rotRange')) $('#rotRange').value = tr.rotation;
    $('#rotVal').textContent = Math.round(tr.rotation) + '°';

    $$('#fitSegment button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.fit === tr.fit);
    });
  }

  function renderMotionControls() {
    const m = config.motion;
    $('#motionEnable').checked = !!m.enabled;

    const styleSel = $('#motionStyle');
    if (!styleSel.options.length) {
      storage.MOTION_STYLES.forEach(function (s) {
        const o = document.createElement('option');
        o.value = s.value;
        o.textContent = s.label;
        styleSel.appendChild(o);
      });
    }
    styleSel.value = m.style;

    const set = function (id, valId, value) {
      if (document.activeElement !== $(id)) $(id).value = value;
      $(valId).textContent = value + '%';
    };
    set('#motionSpeed', '#motionSpeedVal', m.speed);
    set('#motionIntensity', '#motionIntensityVal', m.intensity);
    set('#motionZoom', '#motionZoomVal', m.zoom);
    set('#motionSway', '#motionSwayVal', m.sway);
  }

  function renderStyleCards() {
    $$('#styleCards .style-card').forEach(function (c) {
      c.classList.toggle('active', c.dataset.style === config.motion.style);
    });
  }

  function renderSettings() {
    $('#setQuickEnable').checked = !!config.quickButton.enabled;
    $('#setQuickVisible').checked = !!config.quickButton.visible;
    $('#setShowHandles').checked = !!config.prefs.showHandles;
    $('#showHandlesToggle').checked = !!config.prefs.showHandles;
    $('#setDefaultView').value = config.prefs.lastView || 'dashboard';
    $$('#quickPosSegment button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.pos === config.quickButton.position);
    });

    media.estimateUsage().then(function (est) {
      if (est) {
        $('#storageUsage').textContent = formatBytes(est.usage) + ' / ' + formatBytes(est.quota);
      } else {
        $('#storageUsage').textContent = 'tidak tersedia';
      }
    });
  }

  // ---------------------------------------------------------------
  // Media library rendering
  // ---------------------------------------------------------------
  function sortedIndex() {
    const list = mediaIndex.slice();
    if (sortMode === 'newest') list.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    else if (sortMode === 'oldest') list.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    else if (sortMode === 'name') list.sort(function (a, b) { return (a.name || '').localeCompare(b.name || ''); });
    return list;
  }

  function kindLabel(kind) {
    return kind === 'video' ? 'VIDEO' : 'GAMBAR';
  }

  function renderMediaGrid() {
    const grid = $('#mediaGrid');
    grid.innerHTML = '';
    $('#mediaCount').textContent = String(mediaIndex.length);
    $('#mediaEmpty').classList.toggle('hidden', mediaIndex.length > 0);

    sortedIndex().forEach(function (m) {
      const card = document.createElement('div');
      card.className = 'media-card' + (m.id === config.selectedMediaId ? ' active' : '');
      card.dataset.id = m.id;

      const thumb = m.thumbnail
        ? '<img class="media-thumb" src="' + m.thumbnail + '" alt="" />'
        : '<div class="media-thumb-ph">' + (m.kind === 'video' ? '🎬' : '🖼') + '</div>';

      const activeBadge = m.id === config.selectedMediaId ? '<span class="badge-active">AKTIF</span>' : '';
      const kindBadge = '<span class="badge-kind">' + kindLabel(m.kind) + '</span>';

      card.innerHTML =
        thumb +
        activeBadge +
        kindBadge +
        '<div class="media-actions">' +
        '<button class="media-act" data-act="rename" title="Ubah nama">✎</button>' +
        '<button class="media-act" data-act="delete" title="Hapus">🗑</button>' +
        '</div>' +
        '<div class="media-meta">' +
        '<div class="media-name" title="' + escapeHtml(m.name) + '">' + escapeHtml(m.name) + '</div>' +
        '<div class="media-sub"><span>' + kindLabel(m.kind) + '</span><span>' + formatBytes(m.size) + '</span></div>' +
        '</div>';

      card.addEventListener('click', function (e) {
        const act = e.target.closest ? e.target.closest('[data-act]') : null;
        if (act) {
          e.stopPropagation();
          if (act.dataset.act === 'rename') renameMedia(m.id);
          else if (act.dataset.act === 'delete') deleteMedia(m.id);
          return;
        }
        selectMedia(m.id);
      });

      grid.appendChild(card);
    });
  }

  function renderMediaStrip() {
    const strip = $('#mediaStrip');
    strip.innerHTML = '';
    sortedIndex().forEach(function (m) {
      const item = document.createElement('div');
      item.className = 'strip-item' + (m.id === config.selectedMediaId ? ' active' : '');
      item.title = m.name;
      const inner = m.thumbnail
        ? '<img src="' + m.thumbnail + '" alt="" />'
        : '<div class="strip-ph">' + (m.kind === 'video' ? '🎬' : '🖼') + '</div>';
      item.innerHTML = inner + '<div class="strip-name">' + escapeHtml(m.name) + '</div>';
      item.addEventListener('click', function () {
        selectMedia(m.id);
      });
      strip.appendChild(item);
    });

    const meta = findMeta(config.selectedMediaId);
    $('#bbSource').textContent = meta ? meta.name : '—';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------------------------------------------------------------
  // Aksi media
  // ---------------------------------------------------------------
  async function saveIndex(list) {
    mediaIndex = list;
    await storage.setMediaIndex(list);
  }

  async function selectMedia(id) {
    config.selectedMediaId = id;
    schedulePersist({ selectedMediaId: id });
    await syncMedia(true);
    renderMediaGrid();
    renderMediaStrip();
    renderStats();
    renderStatus();
    updateEditor();
  }

  async function addFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    const added = [];
    for (let i = 0; i < files.length; i++) {
      try {
        const meta = await media.addMediaFromFile(files[i]);
        added.push(meta);
      } catch (err) {
        toast(err.message, 'error');
      }
    }
    if (added.length) {
      await saveIndex(mediaIndex.concat(added));
      toast(added.length + ' media berhasil ditambahkan.', 'success');
      await selectMedia(added[0].id);
      renderAll();
    }
  }

  async function addUrl() {
    const input = $('#mediaUrlInput');
    const url = input.value.trim();
    if (!url) return;
    const btn = $('#mediaUrlAdd');
    btn.disabled = true;
    btn.textContent = 'Memuat…';
    try {
      const meta = url.indexOf('data:') === 0 ? await media.addMediaFromDataUrl(url) : await media.addMediaFromUrl(url);
      await saveIndex(mediaIndex.concat([meta]));
      input.value = '';
      toast('Media dari URL berhasil ditambahkan.', 'success');
      await selectMedia(meta.id);
      renderAll();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tambah dari URL';
    }
  }

  async function renameMedia(id) {
    const meta = findMeta(id);
    if (!meta) return;
    const name = window.prompt('Nama baru untuk media:', meta.name);
    if (name == null) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const list = mediaIndex.map(function (m) {
      return m.id === id ? Object.assign({}, m, { name: trimmed }) : m;
    });
    await saveIndex(list);
    renderAll();
  }

  async function deleteMedia(id) {
    const meta = findMeta(id);
    if (!meta) return;
    if (!window.confirm('Hapus media "' + meta.name + '"?')) return;
    await media.deleteFile(id);
    const list = mediaIndex.filter(function (m) {
      return m.id !== id;
    });
    await saveIndex(list);
    if (config.selectedMediaId === id) {
      config.selectedMediaId = null;
      schedulePersist({ selectedMediaId: null });
      await syncMedia(true);
    }
    renderAll();
    toast('Media dihapus.', 'info');
  }

  async function clearAllMedia() {
    if (!window.confirm('Hapus SEMUA media dari library? Tindakan ini tidak dapat dibatalkan.')) return;
    await media.clearAll();
    await saveIndex([]);
    config.selectedMediaId = null;
    schedulePersist({ selectedMediaId: null });
    await syncMedia(true);
    renderAll();
    toast('Semua media dihapus.', 'info');
  }

  // ---------------------------------------------------------------
  // Kontrol transform
  // ---------------------------------------------------------------
  function setTransform(patch) {
    config.transform = Object.assign({}, config.transform, patch);
    renderer.setTransform(config.transform);
    schedulePersist({ transform: config.transform });
    renderTransformControls();
    updateEditor();
  }

  function resetTransform() {
    const fresh = JSON.parse(JSON.stringify(storage.DEFAULT_CONFIG.transform));
    config.transform = fresh;
    renderer.setTransform(fresh);
    if (renderer.naturalWidth) renderer.applyFitMode('contain');
    schedulePersist({ transform: config.transform });
    renderTransformControls();
    updateEditor();
    toast('Transform direset.', 'info');
  }

  function setMotion(patch) {
    config.motion = Object.assign({}, config.motion, patch);
    renderer.setMotion(config.motion);
    schedulePersist({ motion: config.motion });
    renderMotionControls();
    renderStyleCards();
    renderStats();
  }

  function setCanvasSize(w, h) {
    w = Math.max(16, Math.min(4096, Math.round(w)));
    h = Math.max(16, Math.min(4096, Math.round(h)));
    config.canvas = { width: w, height: h };
    renderer.setCanvasSize(w, h);
    schedulePersist({ canvas: config.canvas });
    renderOutputControls();
    renderStats();
    updateEditor();
  }

  function setFps(fps) {
    config.fps = fps;
    renderer.setFps(fps);
    schedulePersist({ fps: fps });
    renderOutputControls();
    renderStats();
  }

  // ---------------------------------------------------------------
  // Event binding
  // ---------------------------------------------------------------
  function bindEvents() {
    // Navigasi
    $$('.nav-item').forEach(function (b) {
      b.addEventListener('click', function () {
        setView(b.dataset.view, true);
      });
    });

    // Master toggle
    $('#masterToggle').addEventListener('change', function (e) {
      send({ type: 'VCS_SET_ENABLED', enabled: e.target.checked }).then(function () {
        refresh(false);
      });
    });

    // Dashboard shortcuts
    $('#dashGoMedia').addEventListener('click', function () { setView('media', true); });
    $('#dashGoMotion').addEventListener('click', function () { setView('motion', true); });
    $('#dashReload').addEventListener('click', function () {
      refresh(true).then(function () { toast('Media dimuat ulang.', 'info'); });
    });

    // Output
    $('#outPreset').addEventListener('change', function (e) {
      const v = e.target.value;
      if (v === 'custom') {
        $('#outWidth').focus();
        return;
      }
      const parts = v.split('x');
      setCanvasSize(parseInt(parts[0], 10), parseInt(parts[1], 10));
    });
    $('#outApply').addEventListener('click', function () {
      setCanvasSize(readNumber($('#outWidth'), config.canvas.width), readNumber($('#outHeight'), config.canvas.height));
      toast('Ukuran output diterapkan.', 'success');
    });
    $('#outFps').addEventListener('change', function (e) {
      setFps(parseInt(e.target.value, 10));
    });

    // Position
    ['posX', 'posY'].forEach(function (id) {
      $('#' + id).addEventListener('input', function () {
        setTransform({ x: readNumber($('#posX'), config.transform.x), y: readNumber($('#posY'), config.transform.y), fit: 'custom' });
      });
    });

    // Size
    ['sizeW', 'sizeH'].forEach(function (id) {
      $('#' + id).addEventListener('input', function () {
        let w = readNumber($('#sizeW'), config.transform.width);
        let h = readNumber($('#sizeH'), config.transform.height);
        const tr = config.transform;
        if (tr.lockAspect && tr.width && tr.height) {
          const aspect = tr.width / tr.height;
          if (id === 'sizeW') h = Math.round(w / aspect);
          else w = Math.round(h * aspect);
        }
        setTransform({ width: Math.round(w), height: Math.round(h), fit: 'custom' });
      });
    });

    $('#lockAspect').addEventListener('change', function (e) {
      setTransform({ lockAspect: e.target.checked });
    });

    $('#scaleX').addEventListener('input', function (e) {
      setTransform({ scaleX: parseFloat(e.target.value) });
    });
    $('#scaleY').addEventListener('input', function (e) {
      setTransform({ scaleY: parseFloat(e.target.value) });
    });

    // Rotation
    $('#rotRange').addEventListener('input', function (e) {
      setTransform({ rotation: parseFloat(e.target.value) });
    });
    $('#rotLeft').addEventListener('click', function () {
      setTransform({ rotation: wrapAngle(config.transform.rotation - 90) });
    });
    $('#rotZero').addEventListener('click', function () {
      setTransform({ rotation: 0 });
    });
    $('#rotRight').addEventListener('click', function () {
      setTransform({ rotation: wrapAngle(config.transform.rotation + 90) });
    });

    // Fit
    $$('#fitSegment button').forEach(function (b) {
      b.addEventListener('click', function () {
        config.transform.fit = b.dataset.fit;
        renderer.applyFitMode(b.dataset.fit);
        config.transform = Object.assign({}, config.transform, renderer.getTransform());
        schedulePersist({ transform: config.transform });
        renderTransformControls();
        updateEditor();
      });
    });

    // Flip
    $('#flipHBtn').addEventListener('click', function () {
      setTransform({ flipH: !config.transform.flipH });
    });
    $('#flipVBtn').addEventListener('click', function () {
      setTransform({ flipV: !config.transform.flipV });
    });

    // Reset
    $('#resetTransformBtn').addEventListener('click', resetTransform);

    // Handles visibility (dua tempat)
    ['#showHandlesToggle', '#setShowHandles'].forEach(function (sel) {
      $(sel).addEventListener('change', function (e) {
        config.prefs.showHandles = e.target.checked;
        schedulePersist({ prefs: { showHandles: e.target.checked } });
        $('#showHandlesToggle').checked = e.target.checked;
        $('#setShowHandles').checked = e.target.checked;
        updateEditor();
      });
    });

    // Motion
    $('#motionEnable').addEventListener('change', function (e) {
      setMotion({ enabled: e.target.checked });
    });
    $('#motionStyle').addEventListener('change', function (e) {
      setMotion({ style: e.target.value });
    });
    $('#motionSpeed').addEventListener('input', function (e) { setMotion({ speed: parseInt(e.target.value, 10) }); });
    $('#motionIntensity').addEventListener('input', function (e) { setMotion({ intensity: parseInt(e.target.value, 10) }); });
    $('#motionZoom').addEventListener('input', function (e) { setMotion({ zoom: parseInt(e.target.value, 10) }); });
    $('#motionSway').addEventListener('input', function (e) { setMotion({ sway: parseInt(e.target.value, 10) }); });

    $$('#styleCards .style-card').forEach(function (c) {
      c.addEventListener('click', function () {
        setMotion({ style: c.dataset.style, enabled: true });
        config.motion.enabled = true;
        $('#motionEnable').checked = true;
        renderer.setMotion(config.motion);
        schedulePersist({ motion: config.motion });
        renderStyleCards();
      });
    });

    // Media library
    $('#mediaUploadBtn').addEventListener('click', function () {
      $('#fileInput').click();
    });
    $('#dropzone').addEventListener('click', function () {
      $('#fileInput').click();
    });
    $('#fileInput').addEventListener('change', function (e) {
      addFiles(e.target.files);
      e.target.value = '';
    });
    $('#mediaUrlAdd').addEventListener('click', addUrl);
    $('#mediaUrlInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') addUrl();
    });
    $('#mediaSortBtn').addEventListener('click', function () {
      sortMode = sortMode === 'newest' ? 'oldest' : sortMode === 'oldest' ? 'name' : 'newest';
      $('#mediaSortBtn').textContent = 'Urutkan: ' + (sortMode === 'newest' ? 'Terbaru' : sortMode === 'oldest' ? 'Terlama' : 'Nama');
      renderMediaGrid();
      renderMediaStrip();
    });
    $('#mediaClearBtn').addEventListener('click', clearAllMedia);

    // Drag & drop pada dropzone
    const dz = $('#dropzone');
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) {
        e.preventDefault();
        dz.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) {
        e.preventDefault();
        dz.classList.remove('dragover');
      });
    });
    dz.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        addFiles(e.dataTransfer.files);
      }
    });

    // Drag & drop di seluruh workspace
    document.addEventListener('dragover', function (e) { e.preventDefault(); });
    document.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        e.preventDefault();
        addFiles(e.dataTransfer.files);
      }
    });

    // Paste
    document.addEventListener('paste', function (e) {
      const items = e.clipboardData && e.clipboardData.items;
      if (items && items.length) {
        const imgs = [];
        for (let i = 0; i < items.length; i++) {
          if (items[i].type && items[i].type.indexOf('image/') === 0) {
            const f = items[i].getAsFile();
            if (f) imgs.push(f);
          }
        }
        if (imgs.length) {
          e.preventDefault();
          addFiles(imgs);
          return;
        }
      }
      const text = e.clipboardData && e.clipboardData.getData ? e.clipboardData.getData('text') : '';
      if (text && /^(https?:|data:)/.test(text.trim())) {
        $('#mediaUrlInput').value = text.trim();
        setView('media', true);
        addUrl();
      }
    });

    // Playback
    $('#playPauseBtn').addEventListener('click', togglePlay);
    $('#restartBtn').addEventListener('click', function () {
      if (renderer.media && renderer.media.kind === 'video' && renderer.media.el) {
        renderer.media.el.currentTime = 0;
        renderer.media.el.play().catch(function () {});
        toast('Video diulang dari awal.', 'info');
      } else {
        toast('Kontrol playback hanya untuk media video.', 'info');
      }
    });

    // Settings
    $('#setQuickEnable').addEventListener('change', function (e) {
      config.quickButton.enabled = e.target.checked;
      schedulePersist({ quickButton: config.quickButton });
      renderStats();
    });
    $('#setQuickVisible').addEventListener('change', function (e) {
      config.quickButton.visible = e.target.checked;
      schedulePersist({ quickButton: config.quickButton });
      renderStats();
    });
    $$('#quickPosSegment button').forEach(function (b) {
      b.addEventListener('click', function () {
        config.quickButton.position = b.dataset.pos;
        config.quickButton.x = null;
        config.quickButton.y = null;
        schedulePersist({ quickButton: config.quickButton });
        renderSettings();
      });
    });
    $('#quickResetPos').addEventListener('click', function () {
      config.quickButton.x = null;
      config.quickButton.y = null;
      schedulePersist({ quickButton: config.quickButton });
      toast('Posisi tombol direset ke preset.', 'info');
      renderSettings();
    });
    $('#setDefaultView').addEventListener('change', function (e) {
      config.prefs.lastView = e.target.value;
      schedulePersist({ prefs: { lastView: e.target.value } });
    });
    $('#reloadBtn').addEventListener('click', function () {
      refresh(true).then(function () { toast('Konfigurasi dimuat ulang.', 'info'); });
    });
    $('#resetConfigBtn').addEventListener('click', async function () {
      if (!window.confirm('Reset seluruh konfigurasi ke default?')) return;
      await storage.setConfig(storage.DEFAULT_CONFIG);
      await refresh(true);
      toast('Konfigurasi direset.', 'success');
    });
    $('#clearAllBtn').addEventListener('click', clearAllMedia);

    // Modal
    $('#helpBtn').addEventListener('click', function () { $('#modalBackdrop').classList.remove('hidden'); });
    $('#aboutMoreBtn').addEventListener('click', function () { $('#modalBackdrop').classList.remove('hidden'); });
    $('#modalClose').addEventListener('click', function () { $('#modalBackdrop').classList.add('hidden'); });
    $('#modalBackdrop').addEventListener('click', function (e) {
      if (e.target === $('#modalBackdrop')) $('#modalBackdrop').classList.add('hidden');
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') $('#modalBackdrop').classList.add('hidden');
    });
  }

  function wrapAngle(a) {
    while (a > 180) a -= 360;
    while (a < -180) a += 360;
    return Math.round(a);
  }

  function togglePlay() {
    if (!renderer.media || renderer.media.kind !== 'video' || !renderer.media.el) {
      toast('Kontrol playback hanya untuk media video.', 'info');
      return;
    }
    const v = renderer.media.el;
    if (v.paused) {
      v.play().catch(function () {});
    } else {
      v.pause();
    }
    updatePlayIcon();
  }

  function updatePlayIcon() {
    const v = renderer.media && renderer.media.kind === 'video' ? renderer.media.el : null;
    const paused = !v || v.paused;
    $('#playPauseBtn').innerHTML = paused
      ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg>'
      : '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"></path></svg>';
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
      toast(msg, 'error');
    };
    renderer.onStateChange = function () {
      if (editor) editor.sync();
      updatePlayIcon();
    };
    renderer.start();

    editor = new TransformEditor({
      container: $('#previewStage'),
      canvas: $('#previewCanvas'),
      renderer: renderer,
      onChange: function () {
        config.transform = Object.assign({}, config.transform, renderer.getTransform());
        schedulePersist({ transform: config.transform });
        renderTransformControls();
      }
    });

    bindEvents();
    renderAll();

    // Tentukan view awal: hash URL > lastView.
    let startView = config.prefs.lastView || 'dashboard';
    const hash = window.location.hash || '';
    const m = /view=([a-z]+)/.exec(hash);
    if (m && VIEW_NAMES[m[1]]) startView = m[1];
    setView(startView, false);

    await syncMedia(true);
    updateEmptyState();
    updatePlayIcon();

    // Sinkronisasi real-time dengan popup & tab lain.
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
