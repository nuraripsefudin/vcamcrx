/*
 * media-manager.js
 * ---------------------------------------------------------------
 * Penyimpanan file media (gambar/video) memakai IndexedDB agar mampu
 * menangani file besar (video beberapa ratus MB) tanpa membebani
 * chrome.storage.
 *
 * Dipakai oleh:
 *  - background.js  -> hanya getFile/putFile/deleteFile/clearAll
 *  - popup.js       -> semua fungsi (termasuk thumbnail)
 *  - studio.js      -> semua fungsi (termasuk thumbnail)
 *
 * CATATAN: fungsi yang butuh DOM (createThumbnail, addMediaFromFile,
 * addMediaFromUrl) HANYA boleh dipanggil dari halaman extension
 * (popup/studio). Service worker tidak punya DOM.
 */

(function initMediaManager(root) {
  'use strict';

  const VCS = (root.VCS = root.VCS || {});

  const DB_NAME = 'vcs-media-db';
  const DB_VERSION = 1;
  const STORE_FILES = 'files';

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_FILES)) {
          db.createObjectStore(STORE_FILES, { keyPath: 'id' });
        }
      };
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        reject(req.error || new Error('Gagal membuka IndexedDB'));
      };
    });
    return dbPromise;
  }

  function tx(store, mode, fn) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        const transaction = db.transaction(store, mode);
        const objectStore = transaction.objectStore(store);
        try {
          fn(objectStore);
        } catch (err) {
          reject(err);
          return;
        }
        transaction.oncomplete = function () {
          resolve(true);
        };
        transaction.onerror = function () {
          reject(transaction.error || new Error('Transaksi IndexedDB gagal'));
        };
        transaction.onabort = function () {
          reject(transaction.error || new Error('Transaksi IndexedDB dibatalkan'));
        };
      });
    });
  }

  // Simpan file { id, blob, mimeType }
  function putFile(id, blob, mimeType) {
    const record = { id: id, blob: blob, mimeType: mimeType || blob.type || '', savedAt: Date.now() };
    return tx(STORE_FILES, 'readwrite', function (os) {
      return os.put(record);
    });
  }

  function getFile(id) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        const transaction = db.transaction(STORE_FILES, 'readonly');
        const os = transaction.objectStore(STORE_FILES);
        const req = os.get(id);
        req.onsuccess = function () {
          resolve(req.result || null);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    });
  }

  function deleteFile(id) {
    return tx(STORE_FILES, 'readwrite', function (os) {
      return os.delete(id);
    });
  }

  function clearAll() {
    return tx(STORE_FILES, 'readwrite', function (os) {
      return os.clear();
    });
  }

  function estimateUsage() {
    if (!navigator.storage || !navigator.storage.estimate) return Promise.resolve(null);
    return navigator.storage.estimate().then(function (est) {
      return { usage: est.usage || 0, quota: est.quota || 0 };
    });
  }

  // ----- Deteksi jenis media ---------------------------------------
  const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'];
  const VIDEO_EXT = ['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv'];

  function extOf(name) {
    const m = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  }

  function kindOf(mimeType, name) {
    if (mimeType && mimeType.indexOf('image/') === 0) return 'image';
    if (mimeType && mimeType.indexOf('video/') === 0) return 'video';
    const ext = extOf(name);
    if (IMAGE_EXT.indexOf(ext) !== -1) return 'image';
    if (VIDEO_EXT.indexOf(ext) !== -1) return 'video';
    return 'unknown';
  }

  function isSupportedType(mimeType, name) {
    const kind = kindOf(mimeType, name);
    return kind === 'image' || kind === 'video';
  }

  // ----- Thumbnail --------------------------------------------------
  function loadImageElement(url) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = function () {
        resolve(img);
      };
      img.onerror = function () {
        reject(new Error('Gambar tidak dapat dimuat'));
      };
      img.src = url;
    });
  }

  function loadVideoElement(url) {
    return new Promise(function (resolve, reject) {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.crossOrigin = 'anonymous';
      let settled = false;
      const done = function () {
        if (settled) return;
        settled = true;
        resolve(video);
      };
      video.onloadeddata = function () {
        // Ambil frame sedikit setelah awal agar bukan layar hitam.
        try {
          video.currentTime = Math.min(0.1, (video.duration || 1) / 2);
        } catch (e) {
          done();
        }
      };
      video.onseeked = done;
      video.onloadedmetadata = function () {
        if (!video.videoWidth) {
          // Coba ambil langsung bila metadata tidak punya dimensi.
        }
      };
      video.onerror = function () {
        if (settled) return;
        settled = true;
        reject(new Error('Video tidak dapat dimuat atau formatnya tidak didukung'));
      };
      video.src = url;
      // Timeout pengaman.
      setTimeout(function () {
        if (!settled && video.videoWidth) done();
      }, 4000);
    });
  }

  async function createThumbnail(blob, kind, maxSize) {
    maxSize = maxSize || 320;
    const url = URL.createObjectURL(blob);
    try {
      let source = null;
      let sw = 0;
      let sh = 0;
      if (kind === 'video') {
        const video = await loadVideoElement(url);
        source = video;
        sw = video.videoWidth;
        sh = video.videoHeight;
      } else {
        const img = await loadImageElement(url);
        source = img;
        sw = img.naturalWidth;
        sh = img.naturalHeight;
      }
      if (!sw || !sh) {
        return { dataURL: null, width: 0, height: 0 };
      }
      const scale = Math.min(1, maxSize / Math.max(sw, sh));
      const tw = Math.max(1, Math.round(sw * scale));
      const th = Math.max(1, Math.round(sh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(source, 0, 0, tw, th);
      const dataURL = canvas.toDataURL('image/jpeg', 0.82);
      return { dataURL: dataURL, width: sw, height: sh };
    } catch (err) {
      return { dataURL: null, width: 0, height: 0, error: err.message };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // ----- Menambah media --------------------------------------------
  function newId() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  async function buildMetadata(blob, kind, name, source, mimeType) {
    const thumb = await createThumbnail(blob, kind);
    return {
      id: newId(),
      name: name || ('media-' + Date.now()),
      kind: kind,
      mimeType: mimeType || blob.type || '',
      size: blob.size,
      width: thumb.width || 0,
      height: thumb.height || 0,
      thumbnail: thumb.dataURL || null,
      source: source, // file | url | clipboard | dataurl
      createdAt: Date.now()
    };
  }

  async function addMediaFromFile(file) {
    const kind = kindOf(file.type, file.name);
    if (kind === 'unknown') {
      throw new Error('Format tidak didukung: ' + (file.name || file.type || 'tidak diketahui'));
    }
    const meta = await buildMetadata(file, kind, file.name, 'file', file.type);
    await putFile(meta.id, file, file.type);
    return meta;
  }

  async function addMediaFromFiles(files) {
    const results = [];
    const list = Array.prototype.slice.call(files || []);
    for (let i = 0; i < list.length; i++) {
      try {
        results.push(await addMediaFromFile(list[i]));
      } catch (err) {
        results.push({ error: err.message, name: list[i] && list[i].name });
      }
    }
    return results;
  }

  function validateUrl(url) {
    if (!url || typeof url !== 'string') {
      throw new Error('URL kosong');
    }
    const trimmed = url.trim();
    if (trimmed.indexOf('data:') === 0) return trimmed;
    if (trimmed.indexOf('blob:') === 0) return trimmed;
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (e) {
      throw new Error('URL tidak valid');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Hanya URL http/https/data yang didukung');
    }
    return trimmed;
  }

  async function fetchUrlAsBlob(url) {
    // fetch memerlukan server mendukung CORS. Jika gagal, kita beri pesan jelas.
    let res;
    try {
      res = await fetch(url, { mode: 'cors', credentials: 'omit' });
    } catch (err) {
      throw new Error(
        'CORS error: server tidak mengizinkan akses lintas-origin. ' +
          'Unduh file lalu unggah secara manual, atau gunakan sumber yang mengizinkan CORS.'
      );
    }
    if (!res.ok) {
      throw new Error('Gagal memuat URL (HTTP ' + res.status + ')');
    }
    const blob = await res.blob();
    if (!blob || blob.size === 0) {
      throw new Error('Media kosong atau tidak dapat dibaca');
    }
    return blob;
  }

  async function addMediaFromUrl(url) {
    const valid = validateUrl(url);
    const blob = await fetchUrlAsBlob(valid);
    const kind = kindOf(blob.type, valid);
    if (kind === 'unknown') {
      throw new Error('Format media pada URL tidak dikenali. Coba unggah file secara manual.');
    }
    const name = decodeURIComponent((valid.split('/').pop() || 'remote').split('?')[0]) || 'remote-media';
    const meta = await buildMetadata(blob, kind, name, 'url', blob.type);
    meta.remoteUrl = valid;
    await putFile(meta.id, blob, blob.type);
    return meta;
  }

  async function addMediaFromDataUrl(dataUrl) {
    if (!dataUrl || dataUrl.indexOf('data:') !== 0) {
      throw new Error('Data URL tidak valid');
    }
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const kind = kindOf(blob.type, '');
    if (kind === 'unknown') {
      throw new Error('Data URL tidak berisi gambar/video yang didukung');
    }
    const meta = await buildMetadata(blob, kind, 'data-url-' + Date.now(), 'dataurl', blob.type);
    await putFile(meta.id, blob, blob.type);
    return meta;
  }

  // ----- IndexedDB helper untuk streaming ke content script ---------
  // Mengubah Blob menjadi Uint8Array (dipakai di service worker).
  function blobToUint8Array(blob) {
    return blob.arrayBuffer().then(function (buf) {
      return new Uint8Array(buf);
    });
  }

  VCS.media = {
    openDB: openDB,
    putFile: putFile,
    getFile: getFile,
    deleteFile: deleteFile,
    clearAll: clearAll,
    estimateUsage: estimateUsage,
    kindOf: kindOf,
    extOf: extOf,
    isSupportedType: isSupportedType,
    createThumbnail: createThumbnail,
    validateUrl: validateUrl,
    addMediaFromFile: addMediaFromFile,
    addMediaFromFiles: addMediaFromFiles,
    addMediaFromUrl: addMediaFromUrl,
    addMediaFromDataUrl: addMediaFromDataUrl,
    blobToUint8Array: blobToUint8Array
  };
})(typeof self !== 'undefined' ? self : this);
