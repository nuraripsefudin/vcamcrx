/*
 * renderer.js
 * ---------------------------------------------------------------
 * Virtual Camera Renderer — inti dari "pipeline rendering yang sama"
 * yang dipakai oleh:
 *   1. Studio / Popup  -> menggambar LIVE PREVIEW ke canvas di halaman.
 *   2. injected.js     -> menggambar ke canvas yang di-capture menjadi
 *                         MediaStream untuk dikirim ke website.
 *
 * Karena keduanya memakai kelas yang sama, hasil preview di Studio
 * PERSIS sama dengan yang diterima website.
 *
 * Modul ini tidak memakai chrome.* dan bisa jalan di:
 *  - halaman extension (window)
 *  - MAIN world sebuah website (window)
 *  - (opsional) Web Worker, asalkan VCS.motion tersedia.
 */

(function initRenderer(root) {
  'use strict';

  const VCS = (root.VCS = root.VCS || {});

  const DEFAULT_TRANSFORM = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    flipH: false,
    flipV: false,
    fit: 'contain',
    lockAspect: true
  };

  const DEFAULT_MOTION = {
    enabled: false,
    speed: 30,
    intensity: 30,
    zoom: 25,
    sway: 30,
    style: 'natural'
  };

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  class VirtualCameraRenderer {
    constructor(options) {
      options = options || {};
      this.width = options.width || 1280;
      this.height = options.height || 720;
      this.fps = options.fps || 30;

      // Canvas bisa disediakan (dipakai studio agar terlihat di DOM),
      // atau dibuat sendiri (dipakai injected, tidak perlu masuk DOM).
      this.canvas = options.canvas || root.document.createElement('canvas');
      this.canvas.width = this.width;
      this.canvas.height = this.height;
      this.ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true });

      // Media aktif: { kind: 'image'|'video', el, objectUrl }
      this.media = null;
      this.naturalWidth = 0;
      this.naturalHeight = 0;

      this.transform = Object.assign({}, DEFAULT_TRANSFORM, options.transform || null);
      this.motion = Object.assign({}, DEFAULT_MOTION, options.motion || null);

      this.running = false;
      this._rafId = null;
      this._startTime = 0;
      this._lastCapture = 0;
      this._frameInterval = 1000 / this.fps;
      this._needsRedraw = true;

      // Stream capture (dibuat sekali, dipakai selamanya).
      this._stream = null;
      this._sourceTrack = null;

      this.onError = null;
      this.onStateChange = null;

      this._loop = this._loop.bind(this);
    }

    // ---------------------------------------------------------------
    // Pengaturan
    // ---------------------------------------------------------------
    setCanvasSize(width, height) {
      width = Math.max(16, Math.round(width || this.width));
      height = Math.max(16, Math.round(height || this.height));
      if (width === this.width && height === this.height) return;
      this.width = width;
      this.height = height;
      this.canvas.width = width;
      this.canvas.height = height;
      this._needsRedraw = true;
      // Ukuran berubah -> jika fit bukan custom, ukuran gambar ikut menyesuaikan.
      if (this.transform.fit !== 'custom') {
        this._applyFit();
      }
      this._emitState();
    }

    setFps(fps) {
      this.fps = clamp(Number(fps) || 30, 1, 60);
      this._frameInterval = 1000 / this.fps;
    }

    setTransform(patch) {
      this.transform = Object.assign({}, this.transform, patch || null);
      this._needsRedraw = true;
      this._emitState();
    }

    setMotion(patch) {
      this.motion = Object.assign({}, this.motion, patch || null);
      this._needsRedraw = true;
      this._emitState();
    }

    getTransform() {
      return Object.assign({}, this.transform);
    }

    // ---------------------------------------------------------------
    // Memuat media
    // ---------------------------------------------------------------
    _revokeObjectUrl() {
      if (this._objectUrl) {
        try {
          URL.revokeObjectURL(this._objectUrl);
        } catch (e) {
          /* diabaikan */
        }
        this._objectUrl = null;
      }
    }

    async setMediaFromBlob(blob, kind, name) {
      const url = URL.createObjectURL(blob);
      try {
        await this.setMediaFromUrl(url, kind, name || 'media', true);
      } catch (err) {
        this._objectUrl = url; // agar ikut di-revoke
        throw err;
      }
    }

    /**
     * Muat media dari URL (biasanya blob: URL).
     * @param {string} url
     * @param {string} kind 'image' | 'video'
     * @param {string} name
     * @param {boolean} ownedUrl true jika url ini dibuat renderer (perlu revoke)
     */
    setMediaFromUrl(url, kind, name, ownedUrl) {
      const self = this;
      return new Promise(function (resolve, reject) {
        // Bersihkan media sebelumnya.
        self._teardownMedia();
        if (ownedUrl) {
          self._objectUrl = url;
        }
        if (kind === 'video') {
          const video = root.document.createElement('video');
          video.muted = true;
          video.loop = true;
          video.playsInline = true;
          video.autoplay = true;
          video.crossOrigin = 'anonymous';
          video.preload = 'auto';
          let done = false;
          video.addEventListener('loadeddata', function () {
            if (done) return;
            done = true;
            self.naturalWidth = video.videoWidth;
            self.naturalHeight = video.videoHeight;
            self.media = { kind: 'video', el: video, name: name };
            self._applyFit();
            const p = video.play();
            if (p && p.catch) {
              p.catch(function () {
                // Autoplay diblokir: coba lagi saat ada interaksi (best effort).
                try {
                  video.controls = false;
                  video.play().catch(function () {});
                } catch (e) {
                  /* diabaikan */
                }
              });
            }
            self._needsRedraw = true;
            self._emitState();
            resolve(video);
          });
          video.addEventListener('error', function () {
            if (done) return;
            done = true;
            reject(new Error('Video tidak dapat dimuat (format tidak didukung atau data rusak)'));
          });
          video.src = url;
        } else {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = function () {
            self.naturalWidth = img.naturalWidth;
            self.naturalHeight = img.naturalHeight;
            self.media = { kind: 'image', el: img, name: name };
            self._applyFit();
            self._needsRedraw = true;
            self._emitState();
            resolve(img);
          };
          img.onerror = function () {
            reject(new Error('Gambar tidak dapat dimuat'));
          };
          img.src = url;
        }
      });
    }

    _teardownMedia() {
      if (this.media && this.media.el) {
        if (this.media.kind === 'video') {
          try {
            this.media.el.pause();
          } catch (e) {
            /* diabaikan */
          }
          try {
            this.media.el.removeAttribute('src');
            this.media.el.load();
          } catch (e) {
            /* diabaikan */
          }
        } else {
          try {
            this.media.el.src = '';
          } catch (e) {
            /* diabaikan */
          }
        }
      }
      this.media = null;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this._revokeObjectUrl();
    }

    clearMedia() {
      this._teardownMedia();
      this._needsRedraw = true;
      this._emitState();
    }

    // Hitung lebar/tinggi gambar sesuai mode fit.
    _applyFit(resetPosition) {
      const tr = this.transform;
      const nw = this.naturalWidth;
      const nh = this.naturalHeight;
      if (!nw || !nh) return;
      const W = this.width;
      const H = this.height;
      let dw;
      let dh;
      if (tr.fit === 'fill') {
        dw = W;
        dh = H;
      } else if (tr.fit === 'cover' || tr.fit === 'crop') {
        const s = Math.max(W / nw, H / nh);
        dw = nw * s;
        dh = nh * s;
      } else if (tr.fit === 'custom' && tr.width > 0 && tr.height > 0) {
        dw = tr.width;
        dh = tr.height;
      } else {
        // contain (default)
        const s = Math.min(W / nw, H / nh);
        dw = nw * s;
        dh = nh * s;
      }
      tr.width = Math.round(dw);
      tr.height = Math.round(dh);
      if (resetPosition) {
        tr.x = 0;
        tr.y = 0;
      }
      this._needsRedraw = true;
    }

    // Dipakai UI untuk menerapkan mode fit secara eksplisit.
    applyFitMode(mode) {
      this.transform.fit = mode;
      this._applyFit(true);
      this._emitState();
    }

    // Ukuran gambar saat ini (untuk editor transform).
    getDrawnSize() {
      return { width: this.transform.width, height: this.transform.height };
    }

    // ---------------------------------------------------------------
    // Stream
    // ---------------------------------------------------------------
    _ensureStream() {
      if (this._stream) return;
      try {
        // captureStream(0) => frame hanya dikirim saat kita panggil requestFrame().
        // Ini memberi kontrol FPS penuh dan hanya satu stream seumur hidup.
        this._stream = this.canvas.captureStream(0);
        const tracks = this._stream.getVideoTracks();
        this._sourceTrack = tracks[0] || null;
        if (this._sourceTrack && typeof this._sourceTrack.requestFrame !== 'function') {
          // Fallback: beberapa browser tidak mendukung manual frame request.
          this._stream = this.canvas.captureStream(this.fps);
          this._sourceTrack = this._stream.getVideoTracks()[0] || null;
        }
      } catch (err) {
        if (this.onError) {
          this.onError('Canvas gagal membuat stream: ' + err.message);
        }
        throw err;
      }
    }

    /**
     * Mengembalikan MediaStream BARU yang berisi klon track video canvas.
     * Klon dipakai supaya situs yang menghentikan track-nya tidak
     * mematikan stream yang dipakai situs lain.
     */
    getStream() {
      this._ensureStream();
      const out = new MediaStream();
      if (this._sourceTrack) {
        let track = this._sourceTrack;
        try {
          track = this._sourceTrack.clone();
        } catch (e) {
          track = this._sourceTrack;
        }
        out.addTrack(track);
      }
      return out;
    }

    getStreamRaw() {
      this._ensureStream();
      return this._stream;
    }

    // ---------------------------------------------------------------
    // Loop rendering
    // ---------------------------------------------------------------
    start() {
      if (this.running) return;
      this.running = true;
      this._startTime = (root.performance ? root.performance.now() : Date.now());
      this._lastCapture = 0;
      this._ensureStream();
      this._rafId = root.requestAnimationFrame(this._loop);
    }

    stop() {
      this.running = false;
      if (this._rafId != null) {
        root.cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    }

    destroy() {
      this.stop();
      this._teardownMedia();
      if (this._stream) {
        try {
          this._stream.getTracks().forEach(function (t) {
            t.stop();
          });
        } catch (e) {
          /* diabaikan */
        }
        this._stream = null;
        this._sourceTrack = null;
      }
    }

    _loop(now) {
      if (!this.running) return;
      this._rafId = root.requestAnimationFrame(this._loop);

      const t = (now - this._startTime) / 1000;
      const animate = this.motion.enabled || (this.media && this.media.kind === 'video');

      // Gambar hanya bila perlu (animasi aktif / ada perubahan / media video).
      if (animate || this._needsRedraw) {
        this._draw(t);
        this._needsRedraw = false;
      }

      // Kirim frame ke stream sesuai target FPS.
      if (now - this._lastCapture >= this._frameInterval - 1) {
        this._requestFrame();
        this._lastCapture = now;
      }
    }

    _requestFrame() {
      if (this._sourceTrack && typeof this._sourceTrack.requestFrame === 'function') {
        try {
          this._sourceTrack.requestFrame();
        } catch (e) {
          /* diabaikan */
        }
      }
    }

    _draw(t) {
      const ctx = this.ctx;
      const W = this.width;
      const H = this.height;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#05060a';
      ctx.fillRect(0, 0, W, H);

      if (!this.media || !this.naturalWidth || !this.naturalHeight) {
        return;
      }

      const tr = this.transform;
      const m = VCS.motion
        ? VCS.motion.compute(this.motion, t)
        : { dx: 0, dy: 0, zoom: 1, rotation: 0 };

      let dw = tr.width;
      let dh = tr.height;
      if (tr.fit !== 'custom' || !dw || !dh) {
        const nw = this.naturalWidth;
        const nh = this.naturalHeight;
        if (tr.fit === 'fill') {
          dw = W;
          dh = H;
        } else if (tr.fit === 'cover' || tr.fit === 'crop') {
          const s = Math.max(W / nw, H / nh);
          dw = nw * s;
          dh = nh * s;
        } else {
          const s = Math.min(W / nw, H / nh);
          dw = nw * s;
          dh = nh * s;
        }
      }

      const cx = W / 2 + (tr.x || 0) + m.dx * W;
      const cy = H / 2 + (tr.y || 0) + m.dy * H;
      const zoom = m.zoom || 1;
      const rot = ((tr.rotation || 0) + (m.rotation || 0)) * (Math.PI / 180);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.scale((tr.flipH ? -1 : 1) * (tr.scaleX || 1) * zoom, (tr.flipV ? -1 : 1) * (tr.scaleY || 1) * zoom);
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      try {
        ctx.drawImage(this.media.el, -dw / 2, -dh / 2, dw, dh);
      } catch (e) {
        // Bisa terjadi bila video belum siap; lewati frame ini.
      }
      ctx.restore();
    }

    // Ambil snapshot PNG dari frame terakhir (dipakai untuk thumbnail studio).
    snapshot() {
      try {
        return this.canvas.toDataURL('image/png');
      } catch (e) {
        return null;
      }
    }

    _emitState() {
      if (typeof this.onStateChange === 'function') {
        this.onStateChange(this.getState());
      }
    }

    getState() {
      return {
        running: this.running,
        width: this.width,
        height: this.height,
        fps: this.fps,
        hasMedia: !!(this.media && this.naturalWidth),
        mediaKind: this.media ? this.media.kind : null,
        transform: this.getTransform(),
        motion: Object.assign({}, this.motion)
      };
    }
  }

  VCS.VirtualCameraRenderer = VirtualCameraRenderer;
  root.VirtualCameraRenderer = VirtualCameraRenderer;
  root.VCS = VCS;
})(typeof window !== 'undefined' ? window : self);
