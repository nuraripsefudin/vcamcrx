/*
 * background.js
 * ---------------------------------------------------------------
 * Service worker (Manifest V3). Ini adalah "otak" extension:
 *   - Menyimpan & menjaga konfigurasi default.
 *   - Meng-inject content.js (ISOLATED) dan injected.js (MAIN)
 *     ke setiap tab memakai chrome.scripting.executeScript.
 *   - Menyiarkan perubahan konfigurasi ke seluruh tab.
 *   - Mengirim bytes media (chunked base64) ke content script.
 *   - Menangani aksi dari popup/studio/tombol quick access.
 */

importScripts('storage.js', 'media-manager.js');

const MEDIA_CHUNK_SIZE = 512 * 1024; // 512 KB per pesan (sebelum base64)

// ----------------------------------------------------------------
// Inisialisasi
// ----------------------------------------------------------------
async function ensureDefaults() {
  const stored = await chrome.storage.local.get([
    VCS.storage.KEY_CONFIG,
    VCS.storage.KEY_MEDIA_INDEX
  ]);
  const patch = {};
  if (!stored[VCS.storage.KEY_CONFIG]) {
    patch[VCS.storage.KEY_CONFIG] = VCS.storage.DEFAULT_CONFIG;
  }
  if (!stored[VCS.storage.KEY_MEDIA_INDEX]) {
    patch[VCS.storage.KEY_MEDIA_INDEX] = [];
  }
  if (Object.keys(patch).length) {
    await chrome.storage.local.set(patch);
  }
}

chrome.runtime.onInstalled.addListener(function () {
  ensureDefaults().then(function () {
    return refreshBadge();
  });
});

chrome.runtime.onStartup.addListener(function () {
  ensureDefaults().then(function () {
    return refreshBadge();
  });
});

ensureDefaults();

// ----------------------------------------------------------------
// Injeksi script ke tab
// ----------------------------------------------------------------
const lastInject = {}; // tabId -> timestamp (anti injeksi beruntun)

function isInjectableUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

async function injectMainWorld(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId, allFrames: false },
      files: ['motion.js', 'renderer.js', 'injected.js'],
      world: 'MAIN'
    });
    return true;
  } catch (err) {
    // Halaman terbatas (chrome://, web store, PDF viewer, dsb).
    return false;
  }
}

async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId, allFrames: false },
      files: ['content.js'],
      world: 'ISOLATED'
    });
    return true;
  } catch (err) {
    return false;
  }
}

async function injectInto(tabId, force) {
  const now = Date.now();
  if (!force && lastInject[tabId] && now - lastInject[tabId] < 800) {
    return;
  }
  lastInject[tabId] = now;
  const okContent = await injectContentScript(tabId);
  if (okContent) {
    await injectMainWorld(tabId);
  }
}

// ----------------------------------------------------------------
// Siarkan konfigurasi ke seluruh tab
// ----------------------------------------------------------------
async function broadcastConfig() {
  const config = await VCS.storage.getConfig();
  const mediaIndex = await VCS.storage.getMediaIndex();
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (e) {
    tabs = [];
  }
  for (const tab of tabs) {
    if (!tab.id || !isInjectableUrl(tab.url)) continue;
    try {
      await chrome.tabs.sendMessage(tab.id, {
        type: 'VCS_CONFIG_UPDATE',
        config: config,
        mediaIndex: mediaIndex
      });
    } catch (e) {
      /* belum ada content script di tab tsb -> abaikan */
    }
  }
  await updateBadge(config);
  return config;
}

// ----------------------------------------------------------------
// Menyimpan media ke content script (chunked base64)
// ----------------------------------------------------------------
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function streamMediaToTab(tabId, mediaId) {
  let record;
  try {
    record = await VCS.media.getFile(mediaId);
  } catch (err) {
    record = null;
  }
  if (!record || !record.blob) {
    try {
      await chrome.tabs.sendMessage(tabId, {
        type: 'VCS_MEDIA_ERROR',
        mediaId: mediaId,
        message: 'Media tidak ditemukan di penyimpanan.'
      });
    } catch (e) {
      /* diabaikan */
    }
    return;
  }

  const blob = record.blob;
  const mimeType = record.mimeType || blob.type || '';
  const kind = mimeType.indexOf('video/') === 0 ? 'video' : 'image';
  // Nama diambil dari index (opsional).
  let name = 'media';
  try {
    const index = await VCS.storage.getMediaIndex();
    const meta = index.find(function (m) {
      return m.id === mediaId;
    });
    if (meta && meta.name) name = meta.name;
  } catch (e) {
    /* diabaikan */
  }

  const total = Math.max(1, Math.ceil(blob.size / MEDIA_CHUNK_SIZE));
  for (let i = 0; i < total; i++) {
    const start = i * MEDIA_CHUNK_SIZE;
    const slice = blob.slice(start, Math.min(blob.size, start + MEDIA_CHUNK_SIZE));
    let buffer;
    try {
      buffer = await slice.arrayBuffer();
    } catch (e) {
      break;
    }
    let data;
    try {
      data = arrayBufferToBase64(buffer);
    } catch (e) {
      data = '';
    }
    try {
      await chrome.tabs.sendMessage(tabId, {
        type: 'VCS_MEDIA_CHUNK',
        mediaId: mediaId,
        index: i,
        total: total,
        data: data,
        mimeType: mimeType,
        kind: kind,
        name: name
      });
    } catch (e) {
      break; // tab berpindah/tertutup
    }
  }
}

// ----------------------------------------------------------------
// Badge aksi
// ----------------------------------------------------------------
async function updateBadge(config) {
  const on = !!(config && config.enabled);
  try {
    await chrome.action.setBadgeText({ text: on ? 'ON' : '' });
    await chrome.action.setBadgeBackgroundColor({ color: on ? '#22c55e' : '#64748b' });
  } catch (e) {
    /* diabaikan */
  }
}

async function refreshBadge() {
  const config = await VCS.storage.getConfig();
  await updateBadge(config);
}

// ----------------------------------------------------------------
// Pesan dari popup / studio / content script
// ----------------------------------------------------------------
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || !message.type) return;

  switch (message.type) {
    case 'VCS_GET_CONFIG':
      Promise.all([VCS.storage.getConfig(), VCS.storage.getMediaIndex()]).then(function (r) {
        sendResponse({ config: r[0], mediaIndex: r[1] });
      });
      return true;

    case 'VCS_SET_CONFIG':
      VCS.storage.updateConfig(message.patch || {}).then(function (config) {
        return broadcastConfig().then(function () {
          sendResponse({ ok: true, config: config });
        });
      });
      return true;

    case 'VCS_TOGGLE_ENABLED':
      toggleEnabled(sender).then(function (config) {
        sendResponse({ ok: true, config: config });
      });
      return true;

    case 'VCS_SET_ENABLED':
      setEnabled(!!message.enabled, sender).then(function (config) {
        sendResponse({ ok: true, config: config });
      });
      return true;

    case 'VCS_SET_QUICK_POS':
      VCS.storage
        .updateConfig({ quickButton: { x: message.x, y: message.y } })
        .then(function () {
          return broadcastConfig();
        })
        .then(function () {
          sendResponse({ ok: true });
        });
      return true;

    case 'VCS_GET_MEDIA': {
      const tabId = sender && sender.tab && sender.tab.id;
      if (tabId == null) {
        sendResponse({ error: 'Permintaan media tanpa konteks tab.' });
        return true;
      }
      streamMediaToTab(tabId, message.mediaId);
      sendResponse({ ok: true });
      return true;
    }

    case 'VCS_CONTENT_READY': {
      const tabId = sender && sender.tab && sender.tab.id;
      // Hanya inject MAIN world (content.js sudah ada).
      if (tabId != null && sender.tab && isInjectableUrl(sender.tab.url)) {
        injectMainWorld(tabId).then(function () {
          Promise.all([VCS.storage.getConfig(), VCS.storage.getMediaIndex()]).then(function (r) {
            sendResponse({ config: r[0], mediaIndex: r[1] });
          });
        });
      } else {
        Promise.all([VCS.storage.getConfig(), VCS.storage.getMediaIndex()]).then(function (r) {
          sendResponse({ config: r[0], mediaIndex: r[1] });
        });
      }
      return true;
    }

    case 'VCS_OPEN_STUDIO':
      chrome.tabs.create({ url: chrome.runtime.getURL('studio.html') }).then(function () {
        sendResponse({ ok: true });
      });
      return true;

    case 'VCS_OPEN_STUDIO_VIEW':
      chrome.tabs
        .create({ url: chrome.runtime.getURL('studio.html') + '#view=' + (message.view || 'dashboard') })
        .then(function () {
          sendResponse({ ok: true });
        });
      return true;

    case 'VCS_GET_ACTIVE_TAB': {
      chrome.tabs
        .query({ active: true, currentWindow: true })
        .then(function (tabs) {
          sendResponse({ tab: tabs && tabs[0] ? { id: tabs[0].id, url: tabs[0].url } : null });
        })
        .catch(function () {
          sendResponse({ tab: null });
        });
      return true;
    }

    default:
      return;
  }
});

async function setEnabled(enabled, sender) {
  await VCS.storage.updateConfig({ enabled: enabled });
  // Pastikan tab aktif sudah ter-inject bila dihidupkan.
  if (enabled) {
    let tabId = sender && sender.tab && sender.tab.id;
    if (tabId == null) {
      try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tabs && tabs[0]) tabId = tabs[0].id;
      } catch (e) {
        /* diabaikan */
      }
    }
    if (tabId != null) {
      await injectInto(tabId, true);
    }
  }
  return broadcastConfig();
}

async function toggleEnabled(sender) {
  const config = await VCS.storage.getConfig();
  return setEnabled(!config.enabled, sender);
}

// ----------------------------------------------------------------
// Perubahan storage -> siarkan ke semua tab
// ----------------------------------------------------------------
VCS.storage.onChanged(function () {
  broadcastConfig();
});

// ----------------------------------------------------------------
// Navigasi tab -> inject ulang
// ----------------------------------------------------------------
chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
  if (changeInfo.status !== 'loading' && changeInfo.status !== 'complete') return;
  if (!isInjectableUrl(tab.url)) return;
  injectInto(tabId, changeInfo.status === 'loading');
});

chrome.tabs.onRemoved.addListener(function (tabId) {
  delete lastInject[tabId];
});
