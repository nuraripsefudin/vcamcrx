/*
 * transform-editor.js
 * ---------------------------------------------------------------
 * Overlay editor transformasi di atas canvas preview (Full Studio).
 *
 * Menyediakan:
 *   - 8 handle (4 sudut + 4 sisi) untuk resize.
 *   - Drag bagian tengah untuk memindahkan posisi.
 *   - Handle rotasi di atas.
 *   - Tahan Shift atau aktifkan Lock Aspect untuk menjaga rasio.
 *
 * Overlay ini adalah elemen DOM terpisah dari <canvas>, sehingga TIDAK
 * pernah ikut ter-capture ke dalam MediaStream virtual camera.
 */

(function initTransformEditor(root) {
  'use strict';

  const VCS = (root.VCS = root.VCS || {});

  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  class TransformEditor {
    constructor(options) {
      this.container = options.container;
      this.canvas = options.canvas;
      this.renderer = options.renderer;
      this.onChange = options.onChange || function () {};
      this.snapAngle = options.snapAngle || 15;

      this.root = root.document.createElement('div');
      this.root.className = 'vcs-te';
      this.root.style.display = 'none';

      this.box = root.document.createElement('div');
      this.box.className = 'vcs-te-box';
      this.root.appendChild(this.box);

      const self = this;

      // Buat 8 handle.
      HANDLES.forEach(function (h) {
        const el = root.document.createElement('div');
        el.className = 'vcs-te-handle vcs-te-' + h;
        el.dataset.handle = h;
        self.box.appendChild(el);
        el.addEventListener('pointerdown', function (e) {
          self._startResize(e, h);
        });
      });

      // Handle rotasi.
      this.rotateEl = root.document.createElement('div');
      this.rotateEl.className = 'vcs-te-handle vcs-te-rotate';
      this.box.appendChild(this.rotateEl);
      this.rotateEl.addEventListener('pointerdown', function (e) {
        self._startRotate(e);
      });

      // Drag untuk memindahkan.
      this.box.addEventListener('pointerdown', function (e) {
        if (e.target !== self.box) return;
        self._startMove(e);
      });

      this.container.appendChild(this.root);

      this._resizeObserver = null;
      if (root.ResizeObserver) {
        this._resizeObserver = new root.ResizeObserver(function () {
          self.sync();
        });
        this._resizeObserver.observe(this.container);
      }
      root.addEventListener('resize', function () {
        self.sync();
      });
    }

    destroy() {
      if (this._resizeObserver) this._resizeObserver.disconnect();
      if (this.root.parentNode) this.root.parentNode.removeChild(this.root);
    }

    setVisible(v) {
      this.root.style.display = v ? 'block' : 'none';
      if (v) this.sync();
    }

    // Menghitung skala display vs canvas & offset.
    _metrics() {
      const cRect = this.canvas.getBoundingClientRect();
      const pRect = this.container.getBoundingClientRect();
      const scale = cRect.width / this.renderer.width || 1;
      const offsetX = cRect.left - pRect.left;
      const offsetY = cRect.top - pRect.top;
      return { scale: scale, offsetX: offsetX, offsetY: offsetY };
    }

    // Menyinkronkan posisi overlay dengan transform renderer.
    sync() {
      if (!this.renderer || !this.renderer.media) {
        this.root.style.display = 'none';
        return;
      }
      const tr = this.renderer.transform;
      const m = this._metrics();
      const W = this.renderer.width;
      const H = this.renderer.height;

      const dw = tr.width || W;
      const dh = tr.height || H;
      const cx = W / 2 + (tr.x || 0);
      const cy = H / 2 + (tr.y || 0);

      const left = m.offsetX + cx * m.scale;
      const top = m.offsetY + cy * m.scale;
      const w = dw * m.scale;
      const h = dh * m.scale;

      this.root.style.display = 'block';
      this.root.style.left = left + 'px';
      this.root.style.top = top + 'px';
      this.root.style.width = w + 'px';
      this.root.style.height = h + 'px';
      this.root.style.transform = 'translate(-50%, -50%) rotate(' + (tr.rotation || 0) + 'deg)';

      // Sembunyikan handle saat media tidak ada.
      this.root.style.pointerEvents = 'auto';
    }

    _pointerLocal(e, startPoint) {
      // delta di koordinat lokal box (sudah dikompensasi rotasi).
      const m = this._metrics();
      const tr = this.renderer.transform;
      const theta = ((tr.rotation || 0) * Math.PI) / 180;
      const dx = (e.clientX - startPoint.x) / m.scale;
      const dy = (e.clientY - startPoint.y) / m.scale;
      const cos = Math.cos(-theta);
      const sin = Math.sin(-theta);
      return {
        dlx: dx * cos - dy * sin,
        dly: dx * sin + dy * cos
      };
    }

    _startCommon(e) {
      e.preventDefault();
      e.stopPropagation();
      try {
        this.box.setPointerCapture(e.pointerId);
      } catch (err) {
        /* diabaikan */
      }
    }

    _startMove(e) {
      const self = this;
      this._startCommon(e);
      const start = { x: e.clientX, y: e.clientY };
      const tr = this.renderer.transform;
      const startX = tr.x || 0;
      const startY = tr.y || 0;
      const theta = ((tr.rotation || 0) * Math.PI) / 180;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);

      function onMove(ev) {
        const m = self._metrics();
        const dx = (ev.clientX - start.x) / m.scale;
        const dy = (ev.clientY - start.y) / m.scale;
        // Ubah delta layar ke sumbu lokal box.
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        self.renderer.setTransform({ x: Math.round(startX + lx), y: Math.round(startY + ly), fit: 'custom' });
        self.sync();
        self.onChange();
      }
      function onUp() {
        self.box.removeEventListener('pointermove', onMove);
        self.box.removeEventListener('pointerup', onUp);
      }
      this.box.addEventListener('pointermove', onMove);
      this.box.addEventListener('pointerup', onUp);
    }

    _startResize(e, handle) {
      const self = this;
      this._startCommon(e);
      const start = { x: e.clientX, y: e.clientY };
      const tr = this.renderer.transform;
      const W = this.renderer.width;
      const H = this.renderer.height;
      const startW = tr.width || W;
      const startH = tr.height || H;
      const startCx = W / 2 + (tr.x || 0);
      const startCy = H / 2 + (tr.y || 0);
      const theta = ((tr.rotation || 0) * Math.PI) / 180;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const aspect = startW / startH;

      const affectsX = handle.indexOf('e') !== -1 || handle.indexOf('w') !== -1;
      const affectsY = handle.indexOf('n') !== -1 || handle.indexOf('s') !== -1;
      const signX = handle.indexOf('e') !== -1 ? 1 : -1;
      const signY = handle.indexOf('s') !== -1 ? 1 : -1;

      function onMove(ev) {
        const local = self._pointerLocal(ev, start);
        let newW = startW;
        let newH = startH;
        if (affectsX) newW = Math.max(20, startW + signX * local.dlx);
        if (affectsY) newH = Math.max(20, startH + signY * local.dly);

        const lock = tr.lockAspect || ev.shiftKey;
        if (lock) {
          if (affectsX && affectsY) {
            // Gunakan perubahan dominan.
            if (Math.abs(newW / aspect - newH) > Math.abs(newH * aspect - newW)) {
              newH = newW / aspect;
            } else {
              newW = newH * aspect;
            }
          } else if (affectsX) {
            newH = newW / aspect;
          } else {
            newW = newH * aspect;
          }
        }

        // Geser pusat agar sisi berlawanan tetap diam.
        let shiftLocalX = 0;
        let shiftLocalY = 0;
        if (affectsX) shiftLocalX = (newW - startW) / 2;
        if (affectsY) shiftLocalY = (newH - startH) / 2;

        // Pusat bergeser sepanjang sumbu lokal box.
        const shiftCanvasX = shiftLocalX * cos - shiftLocalY * sin;
        const shiftCanvasY = shiftLocalX * sin + shiftLocalY * cos;

        self.renderer.setTransform({
          width: Math.round(newW),
          height: Math.round(newH),
          x: Math.round(startCx + shiftCanvasX - W / 2),
          y: Math.round(startCy + shiftCanvasY - H / 2),
          fit: 'custom'
        });
        self.sync();
        self.onChange();
      }
      function onUp() {
        self.box.removeEventListener('pointermove', onMove);
        self.box.removeEventListener('pointerup', onUp);
      }
      this.box.addEventListener('pointermove', onMove);
      this.box.addEventListener('pointerup', onUp);
    }

    _startRotate(e) {
      const self = this;
      this._startCommon(e);
      const m = this._metrics();
      const tr = this.renderer.transform;
      const W = this.renderer.width;
      const H = this.renderer.height;
      const cx = m.offsetX + (W / 2 + (tr.x || 0)) * m.scale;
      const cy = m.offsetY + (H / 2 + (tr.y || 0)) * m.scale;
      const startAngle = Math.atan2(e.clientY - cy, e.clientX - cx) * (180 / Math.PI);
      const startRot = tr.rotation || 0;

      function onMove(ev) {
        const m2 = self._metrics();
        const cRect = self.canvas.getBoundingClientRect();
        const pRect = self.container.getBoundingClientRect();
        const cx2 = cRect.left - pRect.left + (W / 2 + (self.renderer.transform.x || 0)) * m2.scale;
        const cy2 = cRect.top - pRect.top + (H / 2 + (self.renderer.transform.y || 0)) * m2.scale;
        const angle = Math.atan2(ev.clientY - cy2, ev.clientX - cx2) * (180 / Math.PI);
        let rot = startRot + (angle - startAngle);
        if (ev.shiftKey) rot = Math.round(rot / self.snapAngle) * self.snapAngle;
        self.renderer.setTransform({ rotation: Math.round(rot * 10) / 10 });
        self.sync();
        self.onChange();
      }
      function onUp() {
        self.box.removeEventListener('pointermove', onMove);
        self.box.removeEventListener('pointerup', onUp);
      }
      this.box.addEventListener('pointermove', onMove);
      this.box.addEventListener('pointerup', onUp);
    }
  }

  VCS.TransformEditor = TransformEditor;
})(typeof window !== 'undefined' ? window : self);
