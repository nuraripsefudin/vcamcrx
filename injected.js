/*
 * injected.js
 * ---------------------------------------------------------------
 * Dijalankan di MAIN world halaman website (via chrome.scripting.
 * executeScript world:"MAIN"). Tugasnya:
 *
 *   1. Meng-override navigator.mediaDevices.getUserMedia() dengan aman.
 *   2. Saat Virtual Camera ON  -> mengembalikan MediaStream dari canvas
 *      (gambar/video + transform + motion simulation).
 *   3. Saat Virtual Camera OFF -> meneruskan ke kamera asli apa adanya.
 *
 * File ini TIDAK punya akses ke chrome.* (karena berjalan di konteks
 * halaman). Semua komunikasi lewat window.postMessage dengan content.js.
 */

(function injectedMain() {
  'use strict';

  // ---- Cegah injeksi ganda pada halaman yang sama ----
  if (window.__VCS_INJECTED__) {
    try {
      window.postMessage({ __vcs: true, source: 'inj', type: 'VCS_HELLO' }, '*');
    } catch (e) {
      /* diabaikan */
    }
    return;
  }
  window.__VCS_INJECTED__ = true;

  const Renderer = window.VirtualCameraRenderer;
  if (!Renderer) {
    window.postMessage(
      { __vcs: true, source: 'inj', type: 'VCS_ERROR', message: 'Renderer tidak ditemukan (renderer.js tidak terinjeksi).' },
      '*'
    );
    return;
  }

  // ----------------------------------------------------------------
  // STATE
  // ----------------------------------------------------------------
  const state = {
    configured: false,
    enabled: false,
    config: null,
    loadedMediaId: null,
    mediaReady: false,
    mediaWaiters: []
  };

  const renderer = new Renderer({ width: 1280, height: 720, fps: 30 });
  renderer.onError = function (msg) {
    send({ type: 'VCS_ERROR', message: msg });
  };

  function send(payload) {
    payload.__vcs = true;
    payload.source = 'inj';
    try {
      window.postMessage(payload, '*');
    } catch (e) {
      /* diabaikan */
    }
  }

  function reportState() {
    send({
      type: 'VCS_STATE',
      enabled: state.enabled,
      hasMedia: state.mediaReady,
      mediaKind: renderer.media ? renderer.media.kind : null,
      selectedMediaId: state.config ? state.config.selectedMediaId : null
    });
  }

  // ----------------------------------------------------------------
  // HANDSHAKE: beritahu content.js bahwa kita siap
  // ----------------------------------------------------------------
  let helloCount = 0;
  const helloTimer = setInterval(function () {
    if (state.configured) {
      clearInterval(helloTimer);
      return;
    }
    helloCount++;
    send({ type: 'VCS_HELLO' });
    if (helloCount > 40) {
      clearInterval(helloTimer); // berhenti setelah ~12 detik
    }
  }, 300);
  send({ type: 'VCS_HELLO' });

  // ----------------------------------------------------------------
  // TERIMA PESAN DARI CONTENT SCRIPT
  // ----------------------------------------------------------------
  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__vcs !== true || data.source !== 'cs') return;

    if (data.type === 'VCS_CONFIG') {
      state.configured = true;
      applyConfig(data.config);
    } else if (data.type === 'VCS_MEDIA_READY') {
      handleMediaReady(data);
    } else if (data.type === 'VCS_MEDIA_ERROR') {
      if (data.mediaId === (state.config && state.config.selectedMediaId)) {
        state.mediaReady = false;
        send({ type: 'VCS_ERROR', message: data.message || 'Media gagal dimuat.' });
        resolveMediaWaiters(false);
      }
    } else if (data.type === 'VCS_CLEAR_MEDIA') {
      renderer.clearMedia();
      state.mediaReady = false;
      state.loadedMediaId = null;
      reportState();
    }
  });

  // ----------------------------------------------------------------
  // KONFIGURASI
  // ----------------------------------------------------------------
  function applyConfig(config) {
    if (!config) return;
    const wasEnabled = state.enabled;
    state.enabled = !!config.enabled;
    state.config = config;

    if (config.canvas) {
      renderer.setCanvasSize(config.canvas.width, config.canvas.height);
    }
    renderer.setFps(config.fps || 30);
    if (config.transform) renderer.setTransform(config.transform);
    if (config.motion) renderer.setMotion(config.motion);

    // Pastikan loop jalan bila virtual camera aktif.
    if (state.enabled) {
      renderer.start();
      ensureMedia(config.selectedMediaId);
    } else {
      renderer.stop();
    }

    if (wasEnabled !== state.enabled) {
      reportState();
    }
  }

  function ensureMedia(mediaId) {
    if (!mediaId) {
      renderer.clearMedia();
      state.mediaReady = false;
      state.loadedMediaId = null;
      resolveMediaWaiters(false);
      reportState();
      return;
    }
    if (state.loadedMediaId === mediaId && state.mediaReady) return;
    // Minta content.js mengambil bytes media dari background.
    state.loadedMediaId = mediaId;
    state.mediaReady = false;
    send({ type: 'VCS_REQUEST_MEDIA', mediaId: mediaId });
  }

  function handleMediaReady(data) {
    // Pesan ini boleh datang sebagai ArrayBuffer (hasil reassembly di content.js).
    const buffer = data.buffer;
    if (!buffer) return;
    const blob = new Blob([buffer], { type: data.mimeType || '' });
    renderer
      .setMediaFromBlob(blob, data.kind, data.name)
      .then(function () {
        state.mediaReady = true;
        state.loadedMediaId = data.mediaId;
        if (state.enabled) renderer.start();
        resolveMediaWaiters(true);
        reportState();
        send({ type: 'VCS_MEDIA_LOADED', mediaId: data.mediaId });
      })
      .catch(function (err) {
        state.mediaReady = false;
        send({ type: 'VCS_ERROR', message: 'Gagal memuat media: ' + err.message });
        resolveMediaWaiters(false);
        reportState();
      });
  }

  function resolveMediaWaiters(ok) {
    const waiters = state.mediaWaiters;
    state.mediaWaiters = [];
    waiters.forEach(function (w) {
      w(ok);
    });
  }

  // Tunggu media siap (dipakai getUserMedia agar tidak mengirim frame kosong).
  function waitForMedia(timeoutMs) {
    if (state.mediaReady) return Promise.resolve(true);
    return new Promise(function (resolve) {
      let done = false;
      const timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve(false);
      }, timeoutMs);
      state.mediaWaiters.push(function (ok) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(ok);
      });
    });
  }

  // ----------------------------------------------------------------
  // OVERRIDE getUserMedia
  // ----------------------------------------------------------------
  function patchMediaDevices() {
    // Modern API
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      const md = navigator.mediaDevices;
      if (!md.__vcsPatched) {
        const original = md.getUserMedia.bind(md);
        window.__VCS_ORIGINAL_GUM__ = original;

        md.getUserMedia = async function (constraints) {
          // OFF -> teruskan ke kamera asli.
          if (!state.enabled) {
            return original(constraints);
          }
          const wantsVideo = constraints && constraints.video;
          // Permintaan audio-only -> teruskan ke kamera asli.
          if (!wantsVideo) {
            return original(constraints);
          }
          // ON tapi tidak ada media dipilih -> teruskan ke kamera asli.
          if (!state.config || !state.config.selectedMediaId) {
            return original(constraints);
          }

          // Tunggu media siap (maks 3 detik) sebelum mengembalikan stream.
          await waitForMedia(3000);
          if (!state.mediaReady) {
            if (state.config && state.config.selectedMediaId) {
              send({
                type: 'VCS_ERROR',
                message: 'Media belum siap; sementara memakai kamera asli.'
              });
            }
            return original(constraints);
          }

          try {
            renderer.start();
            const stream = renderer.getStream();
            if (!stream.getVideoTracks().length) {
              return original(constraints);
            }

            // Jika situs juga minta audio, ambil audio asli dan gabungkan.
            if (constraints.audio) {
              try {
                const audioStream = await original({
                  audio: constraints.audio,
                  video: false
                });
                audioStream.getAudioTracks().forEach(function (track) {
                  stream.addTrack(track);
                });
              } catch (audioErr) {
                // Audio gagal (mis. tidak ada mic) -> tetap kembalikan video.
                send({
                  type: 'VCS_ERROR',
                  message: 'Audio asli tidak tersedia: ' + audioErr.message
                });
              }
            }
            return stream;
          } catch (err) {
            send({ type: 'VCS_ERROR', message: 'Gagal menyiapkan virtual camera: ' + err.message });
            return original(constraints);
          }
        };

        md.__vcsPatched = true;
      }
    }

    // Legacy API (webkit / lama) untuk situs jadul.
    ['getUserMedia', 'webkitGetUserMedia', 'mozGetUserMedia'].forEach(function (name) {
      if (!navigator[name] || navigator[name].__vcsPatched) return;
      const originalLegacy = navigator[name].bind(navigator);
      const patched = function (constraints, successCb, errorCb) {
        if (!state.enabled || !constraints || !constraints.video) {
          return originalLegacy(constraints, successCb, errorCb);
        }
        // Konversi ke Promise lalu petakan ke callback.
        navigator.mediaDevices
          .getUserMedia(constraints)
          .then(function (stream) {
            if (successCb) successCb(stream);
          })
          .catch(function (err) {
            if (errorCb) errorCb(err);
            else throw err;
          });
      };
      patched.__vcsPatched = true;
      try {
        navigator[name] = patched;
      } catch (e) {
        /* diabaikan */
      }
    });
  }

  patchMediaDevices();

  // Beri tahu content.js bahwa override sudah terpasang.
  send({ type: 'VCS_PATCHED' });
  reportState();
})();
