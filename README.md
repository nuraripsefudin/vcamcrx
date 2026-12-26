# Virtual Camera Studio

Chrome Extension **Manifest V3** yang mengganti input kamera asli (`navigator.mediaDevices.getUserMedia()`) dengan gambar atau video pilihan Anda di hampir semua situs web.

Semua media diproses dan disimpan **100% lokal di browser** — tidak ada file yang dikirim ke server mana pun.

---

## 1. Arsitektur Sistem

```
┌──────────────────────────────────────────────────────────────────┐
│                        HALAMAN WEBSITE (tab)                       │
│                                                                    │
│   MAIN world (konteks halaman)          ISOLATED world (content)   │
│   ┌───────────────────────────┐         ┌────────────────────────┐ │
│   │ injected.js               │         │ content.js             │ │
│   │  - override getUserMedia  │◄═══════►│  - jembatan postMessage│ │
│   │  - renderer.js (canvas)   │  window.│  - Quick Access Button │ │
│   │  - motion.js              │postMsg  │  - toast in-page       │ │
│   └───────────────────────────┘         └───────────┬────────────┘ │
└──────────────────────────────────────────────────────┼─────────────┘
                                                       │ chrome.runtime
                          ┌────────────────────────────▼────────────┐
                          │ background.js (service worker)          │
                          │  - storage.js  (chrome.storage.local)   │
                          │  - media-manager.js (IndexedDB)         │
                          │  - inject, broadcast config, kirim media│
                          └────────────────────────────┬────────────┘
                                                       │
              ┌────────────────────────────────────────┴───────────┐
              │ popup.html  (mode ringkas)   studio.html (Full Studio)│
              │  renderer.js + media-manager.js (pipeline sama)       │
              └──────────────────────────────────────────────────────┘
```

**Kunci desain:** `renderer.js` adalah satu-satunya pipeline rendering. File yang sama dipakai baik di Studio (preview) maupun di `injected.js` (output ke situs), sehingga apa yang Anda lihat di preview = apa yang diterima situs web.

### Alur kerja Virtual Camera Engine

1. Saat halaman dimuat, `background.js` menyuntikkan `content.js` (ISOLATED) dan `motion.js` + `renderer.js` + `injected.js` ke **MAIN** world via `chrome.scripting.executeScript({ world: "MAIN" })`.
2. `injected.js` menyimpan referensi asli `navigator.mediaDevices.getUserMedia` (`__VCS_ORIGINAL_GUM__`) dan menggantinya **satu kali saja** (guard `__vcsPatched`).
3. Panggilan `getUserMedia` dari situs dicegat:
   - **Virtual Camera OFF** → diteruskan ke kamera asli.
   - **Hanya audio** → kamera/mikrofon asli (tidak diubah).
   - **Ada video + media dipilih + ON** → mengembalikan `canvas.captureStream(fps)` dari `renderer.js`. Jika situs juga meminta audio, track audio asli ditambahkan ke stream pengganti.
4. Config & media dikirim via `chrome.runtime` messaging → `content.js` → `postMessage` → `injected.js` → `renderer.js`.

---

## 2. Struktur Folder

```
virtual-camera-studio/
├── manifest.json          # Konfigurasi MV3
├── background.js          # Service worker: injeksi, messaging, storage
├── content.js             # Content script (ISOLATED): jembatan + Quick Button
├── injected.js            # MAIN world: override getUserMedia
├── storage.js             # Modul konfigurasi (chrome.storage.local)
├── media-manager.js       # Modul media + IndexedDB
├── motion.js              # Mesin motion simulation
├── renderer.js            # Pipeline rendering canvas (single source of truth)
├── transform-editor.js    # Editor 8-handle di atas preview
├── theme.css              # Design system bersama
├── popup.html / .css / .js    # MODE 1: Popup ringkas
├── studio.html / .css / .js   # MODE 2: Full Studio (tab)
└── icons/
    ├── icon16.png  icon32.png  icon48.png  icon128.png
```

---

## 3. Instalasi (Load di Chrome Developer Mode)

1. Unduh/salin seluruh folder `virtual-camera-studio` ke komputer Anda.
2. Buka Chrome dan ketik di address bar: `chrome://extensions`
3. Aktifkan **Developer mode** (tombol di kanan atas).
4. Klik **Load unpacked**.
5. Pilih folder `virtual-camera-studio`.
6. Extension akan muncul di toolbar. Klik ikonnya untuk membuka **Popup Mode**.

> **Catatan:** Setelah mengubah kode, kembali ke `chrome://extensions` dan klik tombol **Reload** (⟳) pada kartu extension.

---

## 4. Cara Penggunaan

### Menambahkan media
- **Upload**: klik area *Dropzone* atau tombol **Upload**, pilih satu/beberapa file gambar/video.
- **Drag & Drop**: seret file langsung ke area aplikasi.
- **Paste (CTRL+V)**: salin gambar dari clipboard lalu tempel di jendela extension.
- **Remote URL**: tempel URL gambar/video pada kolom URL lalu klik **Tambah**.
- **Data URL**: tempel `data:image/...` atau `data:video/...` pada kolom URL.

Format didukung: JPG, JPEG, PNG, WEBP, GIF (gambar); MP4, WEBM, dan format video lain yang didukung Chrome.

### Mengaktifkan Virtual Camera
1. Pilih media aktif di **Media Library**.
2. Nyalakan toggle **Virtual Camera ON** (di popup atau Studio).
3. Atur **Dimensi** (320×240 s/d 1920×1080 atau Custom) dan **FPS** (15/24/30/60).
4. Buka situs yang meminta kamera (mis. situs meeting) dan izinkan akses — situs akan menerima gambar/video Anda.

### Mengedit media (Transform Editor)
Di area preview Studio terdapat bounding box dengan **8 handle**. Seret handle untuk mengubah ukuran (horizontal, vertikal, diagonal), seret bagian tengah untuk memindah posisi, gunakan handle rotasi untuk memutar. Tahan **Shift** untuk menjaga rasio aspek. Tombol **Reset Transform** mengembalikan semua nilai. Panel kanan menyediakan input numerik Position X/Y, Width, Height, Rotation, Scale X/Y, Flip H/V, serta mode Fit/Contain/Fill/Crop.

### Motion Simulator
Nyalakan **Motion Simulation** untuk memberi gerakan halus (sway, zoom in/out, rotasi lembut) sehingga gambar statis terlihat seperti kamera sungguhan. Atur **Speed**, **Intensity**, **Zoom**, **Sway**, dan pilih **Style** (Natural, Gentle, Handheld, Cinematic).

### Quick Access Button
Aktifkan **Quick Access** untuk menampilkan tombol mengambang di situs web. Tombol bersifat draggable, menampilkan status ON/OFF, dan bisa dipakai untuk menyalakan/mematikan Virtual Camera maupun membuka Studio. Atur posisi dari panel Settings.

### Dua mode antarmuka
- **Popup Mode**: ringan, cepat. Toggle ON/OFF, preview, upload, pilih media, motion & quick toggle, tombol **Open Full Studio**.
- **Full Studio**: tab penuh menyerupai aplikasi desktop profesional. Sidebar (Dashboard, Media Library, Virtual Camera, Motion Studio, Settings), workspace dengan live preview + transform editor, panel kanan (dimensi, posisi, rotasi, scale, motion, output), dan bottom bar (media strip + kontrol playback).

Kedua mode membaca/menulis sumber data yang sama (`chrome.storage.local` + IndexedDB) dan **tersinkronisasi real-time** via `chrome.storage.onChanged`.

---

## 5. Panduan Testing

Uji Virtual Camera di situs yang benar-benar memanggil `getUserMedia`. Beberapa opsi:

| Skenario | Cara menguji | Hasil yang diharapkan |
|---|---|---|
| Gambar statis | Buka situs webcam test, aktifkan source gambar | Situs menampilkan gambar, bukan webcam |
| Video | Pilih media video, aktifkan | Situs memutar video (loop, tanpa suara) |
| Ganti source saat berjalan | Ubah media aktif saat stream aktif | Situs berpindah ke media baru tanpa reload |
| ON/OFF | Matikan Virtual Camera, refresh izin kamera | Situs kembali ke kamera asli |
| Audio + video | Situs yang meminta mic + kamera | Video diganti, audio tetap dari mikrofon |
| Banyak tab | Buka 2 tab yang meminta kamera | Kedua tab mendapat stream; stop di satu tab tidak mematikan yang lain |
| Refresh tab | Reload tab situs | Script diinjeksi ulang, config diterapkan otomatis |
| Motion | Nyalakan Motion, atur style | Preview bergerak halus mengikuti style |
| Error URL | Masukkan URL video tanpa CORS | Muncul notifikasi error yang jelas (bukan hanya console) |

**Cara membuat halaman uji lokal (opsional):** buat file `test.html` berisi elemen `<video autoplay playsinline>` dan skrip:
```html
<script>
  navigator.mediaDevices.getUserMedia({ video: true, audio: false })
    .then(s => { document.querySelector('video').srcObject = s; })
    .catch(e => alert('Gagal: ' + e.message));
</script>
```
Buka via `file://` (izin file wajib aktif) atau server lokal, lalu aktifkan Virtual Camera.

---

## 6. Pengaturan & Penyimpanan

| Data | Penyimpanan |
|---|---|
| Konfigurasi (ON/OFF, media aktif, dimensi, FPS, transform, motion, quick button, preferensi) | `chrome.storage.local` (key `vcs_config`) |
| Indeks library (id, nama, tipe, ukuran, urutan) | `chrome.storage.local` (key `vcs_media_index`) |
| File media (blob gambar/video & thumbnail) | **IndexedDB** (`vcs-media-db` → store `files`) |

Data tetap tersimpan setelah popup ditutup maupun browser di-restart.

---

## 7. Keamanan & Performa

- Tidak ada media yang dikirim ke server eksternal; semua diproses lokal.
- Validasi URL (`http/https`, `data:`, `blob:`).
- Tidak menggunakan `eval` atau skrip remote.
- Rendering memakai `requestAnimationFrame` dengan satu loop tunggal (anti duplikasi) dan `_needsRedraw` untuk menghemat CPU.
- Object URL di-`revoke` saat media dibuang.
- Stream dikonfigurasi agar `track.clone()` dipakai per situs, sehingga stop dari satu situs tidak mematikan stream situs lain.

---

## 8. Keterbatasan Teknis (yang tidak bisa diatasi oleh Chrome Extension)

1. **Halaman internal browser** (`chrome://`, `chrome-extension://` milik extension lain, Chrome Web Store) tidak dapat di-inject — ini batasan keamanan Chrome.
2. **Iframe lintas origin** tidak digantikan, karena injeksi hanya dilakukan pada frame utama.
3. **CORS**: URL remote harus mengizinkan akses lintas-origin agar dapat diunduh sebagai Blob. Media lintas-origin tanpa CORS akan "menajiskan" canvas sehingga `captureStream()` gagal.
4. **Situs dengan proteksi ketat** yang memeriksa `deviceId`, memakai WebRTC stats, atau secara aktif mendeteksi manipulasi stream dapat menolak stream pengganti.
5. **Autoplay video** dapat diblokir sebelum ada interaksi pengguna; video dimulai sebagai *muted* agar tetap dapat autoplay.
6. **Tab non-aktif**: `requestAnimationFrame` berhenti saat tab tidak terlihat, sehingga frame dorong berhenti sementara (browser menghemat daya).
7. **Chrome Android standar tidak mendukung extension MV3 penuh.** UI responsif kami dirancang agar *tampilan* nyaman di layar kecil, tetapi menjalankan extension ini di Android tetap bergantung pada browser yang menyediakan API extension lengkap (mis. varian desktop / Chromium dengan dukungan extension). Kami **tidak** mengklaim kompatibilitas Android penuh.
8. **Audio selalu berasal dari mikrofon asli.** Mengganti audio dengan file memerlukan Web Audio API dan sumber audio tambahan; di luar cakupan versi ini.

---

## 9. Pemecahan Masalah (Troubleshooting)

| Masalah | Solusi |
|---|---|
| Situs tetap memakai kamera asli | Pastikan Virtual Camera ON dan media sudah dipilih. Reload tab situs. |
| Preview hitam / output kosong | Sumber remote kemungkinan diblokir CORS. Gunakan upload file lokal. |
| Video tidak terputar otomatis | Klik area halaman sekali (kebijakan autoplay), lalu muat ulang. |
| Extension tidak muncul di situs | Situs mungkin halaman internal browser atau iframe lintas origin (lihat keterbatasan). |
| Perubahan tidak tersinkron | Pastikan popup/studio di-reload; sinkronisasi otomatis via `storage.onChanged`. |

---

Dibuat dengan **HTML, CSS, dan JavaScript Vanilla** — tanpa framework, tanpa dependensi eksternal.
