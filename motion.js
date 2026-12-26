/*
 * motion.js
 * ---------------------------------------------------------------
 * Motion Simulation Engine.
 *
 * Membuat media statis (gambar) terasa "hidup" seperti kamera asli
 * dengan menggerakkan posisi, zoom, dan rotasi secara sangat halus.
 *
 * Modul ini murni matematis (tanpa DOM) sehingga bisa dipakai baik oleh
 * studio (preview) maupun oleh renderer yang diinjeksi ke halaman web.
 *
 * Output berupa nilai NORMALISASI:
 *   dx, dy : pergeseran sebagai fraksi ukuran canvas (-0.05 .. 0.05)
 *   zoom   : faktor pembesaran sekitar 1.0 (mis. 1.01)
 *   rotation: rotasi tambahan dalam derajat (kecil)
 */

(function initMotion(root) {
  'use strict';

  const VCS = (root.VCS = root.VCS || {});

  const TWO_PI = Math.PI * 2;

  // Parameter dasar per gaya gerakan.
  const STYLES = {
    natural: {
      fSway: [0.11, 0.09],
      fZoom: 0.07,
      fRot: 0.05,
      ampSway: 1.0,
      ampZoom: 1.0,
      ampRot: 0.15
    },
    gentle: {
      fSway: [0.06, 0.05],
      fZoom: 0.04,
      fRot: 0.03,
      ampSway: 0.5,
      ampZoom: 0.5,
      ampRot: 0.05
    },
    handheld: {
      fSway: [0.28, 0.22],
      fZoom: 0.18,
      fRot: 0.09,
      ampSway: 1.25,
      ampZoom: 0.8,
      ampRot: 0.4
    },
    cinematic: {
      fSway: [0.03, 0.021],
      fZoom: 0.02,
      fRot: 0.012,
      ampSway: 0.9,
      ampZoom: 1.7,
      ampRot: 0.1
    }
  };

  function clamp01(v) {
    v = Number(v);
    if (isNaN(v)) return 0;
    return Math.min(1, Math.max(0, v / 100));
  }

  /**
   * Hitung gerakan pada waktu t (detik).
   * @param {Object} motion konfigurasi { style, speed, intensity, zoom, sway }
   * @param {number} t waktu (detik)
   * @returns {{dx:number, dy:number, zoom:number, rotation:number}}
   */
  function compute(motion, t) {
    const out = { dx: 0, dy: 0, zoom: 1, rotation: 0 };
    if (!motion || !motion.enabled) return out;

    const style = STYLES[motion.style] || STYLES.natural;
    const speed = clamp01(motion.speed);
    const intensity = clamp01(motion.intensity);
    const zoomPct = clamp01(motion.zoom);
    const swayPct = clamp01(motion.sway);

    // Kecepatan & intensitas memperkuat frekuensi / amplitudo dasar.
    const speedFactor = 0.3 + speed * 1.7;
    const intensityFactor = 0.2 + intensity * 1.8;

    const f1 = style.fSway[0] * speedFactor;
    const f2 = style.fSway[1] * speedFactor;
    const f3 = style.fZoom * speedFactor;
    const f4 = style.fRot * speedFactor;

    const ampX = 0.02 * swayPct * style.ampSway * intensityFactor;
    const ampY = 0.014 * swayPct * style.ampSway * intensityFactor;
    const ampZoom = 0.02 * zoomPct * style.ampZoom * intensityFactor;
    const ampRot = 0.4 * style.ampRot * intensityFactor;

    // Kombinasi dua gelombang agar gerak terasa organik (tidak monoton).
    out.dx =
      Math.sin(TWO_PI * t * f1) * ampX +
      Math.sin(TWO_PI * t * f1 * 2.3 + 0.7) * ampX * 0.3;
    out.dy =
      Math.cos(TWO_PI * t * f2) * ampY +
      Math.cos(TWO_PI * t * f2 * 2.1 + 1.3) * ampY * 0.3;
    out.zoom = 1 + Math.sin(TWO_PI * t * f3) * ampZoom;
    out.rotation = Math.sin(TWO_PI * t * f4) * ampRot;

    return out;
  }

  VCS.motion = {
    STYLES: STYLES,
    compute: compute,
    clamp01: clamp01,
    STYLE_LABELS: {
      natural: 'Natural',
      gentle: 'Gentle',
      handheld: 'Handheld',
      cinematic: 'Cinematic'
    }
  };
})(typeof self !== 'undefined' ? self : this);
