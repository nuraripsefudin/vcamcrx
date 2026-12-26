/*
 * storage.js
 * ---------------------------------------------------------------
 * Lapisan penyimpanan KONFIGURASI (bukan file media).
 * File media besar disimpan di IndexedDB (lihat media-manager.js).
 * Modul ini dipakai oleh: background.js, popup.js, studio.js
 *
 * Semua konfigurasi disimpan pada satu kunci chrome.storage.local
 * ("vcs_config") agar mudah disinkronkan lewat chrome.storage.onChanged.
 * File ini TIDAK menggunakan chrome.* apa pun selain chrome.storage,
 * sehingga aman dimuat di halaman extension.
 */

(function initStorage(root) {
  'use strict';

  const VCS = (root.VCS = root.VCS || {});

  // Kunci penyimpanan di chrome.storage.local
  const KEY_CONFIG = 'vcs_config';
  const KEY_MEDIA_INDEX = 'vcs_media_index';

  // ----- Nilai default seluruh konfigurasi --------------------------
  const DEFAULT_CONFIG = {
    // Virtual Camera on/off (default mati agar tidak mengganggu).
    enabled: false,
    // Id media yang sedang aktif (null = belum ada).
    selectedMediaId: null,
    // Ukuran canvas / output stream.
    canvas: { width: 1280, height: 720 },
    // Frame rate output.
    fps: 30,
    // Transformasi visual media di dalam canvas.
    transform: {
      x: 0, // offset horizontal dari tengah canvas (px)
      y: 0, // offset vertikal dari tengah canvas (px)
      width: 0, // lebar gambar (0 = dihitung otomatis dari fit)
      height: 0, // tinggi gambar (0 = dihitung otomatis dari fit)
      rotation: 0, // derajat
      scaleX: 1,
      scaleY: 1,
      flipH: false,
      flipV: false,
      // contain | cover | fill | custom
      fit: 'contain',
      lockAspect: true
    },
    // Motion Simulation.
    motion: {
      enabled: false,
      speed: 30, // 0-100
      intensity: 30, // 0-100
      zoom: 25, // 0-100 (kekuatan zoom halus)
      sway: 30, // 0-100 (kekuatan geser)
      style: 'natural' // natural | gentle | handheld | cinematic
    },
    // Quick Access floating button.
    quickButton: {
      enabled: false,
      visible: true,
      position: 'br', // tl | tr | bl | br
      x: null, // posisi bebas X (px dari kiri), null = pakai preset
      y: null // posisi bebas Y (px dari atas)
    },
    // Preferensi antarmuka.
    prefs: {
      theme: 'dark',
      lastView: 'dashboard'
    }
  };

  // ----- Utilitas ---------------------------------------------------
  function isPlainObject(value) {
    return Object.prototype.toString.call(value) === '[object Object]';
  }

  // deepMerge: object digabung, array & primitif diganti.
  function deepMerge(target, source) {
    const out = isPlainObject(target) ? Object.assign({}, target) : {};
    if (!isPlainObject(source)) return out;
    Object.keys(source).forEach(function (key) {
      const sv = source[key];
      if (isPlainObject(sv)) {
        out[key] = deepMerge(isPlainObject(out[key]) ? out[key] : {}, sv);
      } else if (Array.isArray(sv)) {
        out[key] = sv.slice();
      } else {
        out[key] = sv;
      }
    });
    return out;
  }

  function cloneConfig(config) {
    return deepMerge(DEFAULT_CONFIG, config || {});
  }

  // ----- API konfigurasi -------------------------------------------
  async function getConfig() {
    const stored = await chrome.storage.local.get(KEY_CONFIG);
    return cloneConfig(stored[KEY_CONFIG]);
  }

  async function setConfig(config) {
    const merged = cloneConfig(config);
    const payload = {};
    payload[KEY_CONFIG] = merged;
    await chrome.storage.local.set(payload);
    return merged;
  }

  // updateConfig menerima "patch" (boleh nested) dan menggabungkannya.
  async function updateConfig(patch) {
    const current = await getConfig();
    const merged = deepMerge(current, patch);
    return setConfig(merged);
  }

  // ----- Index media (metadata saja, isi file di IndexedDB) ---------
  async function getMediaIndex() {
    const stored = await chrome.storage.local.get(KEY_MEDIA_INDEX);
    const list = stored[KEY_MEDIA_INDEX];
    return Array.isArray(list) ? list : [];
  }

  async function setMediaIndex(list) {
    const safe = Array.isArray(list) ? list : [];
    const payload = {};
    payload[KEY_MEDIA_INDEX] = safe;
    await chrome.storage.local.set(payload);
    return safe;
  }

  // ----- Listener perubahan ----------------------------------------
  // cb(config, mediaIndex)
  function onChanged(cb) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      const configChanged = Object.prototype.hasOwnProperty.call(changes, KEY_CONFIG);
      const mediaChanged = Object.prototype.hasOwnProperty.call(changes, KEY_MEDIA_INDEX);
      if (!configChanged && !mediaChanged) return;
      cb({
        config: configChanged ? cloneConfig(changes[KEY_CONFIG].newValue) : null,
        mediaIndex: mediaChanged ? changes[KEY_MEDIA_INDEX].newValue || [] : null,
        configChanged: configChanged,
        mediaChanged: mediaChanged
      });
    });
  }

  // ----- Konstanta pilihan UI --------------------------------------
  const PRESET_SIZES = [
    { label: '320 x 240', width: 320, height: 240 },
    { label: '640 x 480', width: 640, height: 480 },
    { label: '1280 x 720 (HD)', width: 1280, height: 720 },
    { label: '1920 x 1080 (Full HD)', width: 1920, height: 1080 }
  ];

  const FPS_OPTIONS = [15, 24, 30, 60];

  const MOTION_STYLES = [
    { value: 'natural', label: 'Natural' },
    { value: 'gentle', label: 'Gentle' },
    { value: 'handheld', label: 'Handheld' },
    { value: 'cinematic', label: 'Cinematic' }
  ];

  VCS.storage = {
    KEY_CONFIG: KEY_CONFIG,
    KEY_MEDIA_INDEX: KEY_MEDIA_INDEX,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    PRESET_SIZES: PRESET_SIZES,
    FPS_OPTIONS: FPS_OPTIONS,
    MOTION_STYLES: MOTION_STYLES,
    deepMerge: deepMerge,
    cloneConfig: cloneConfig,
    getConfig: getConfig,
    setConfig: setConfig,
    updateConfig: updateConfig,
    getMediaIndex: getMediaIndex,
    setMediaIndex: setMediaIndex,
    onChanged: onChanged
  };
})(typeof self !== 'undefined' ? self : this);
