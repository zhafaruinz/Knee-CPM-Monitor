# Testing & Verification — Knee-CPM Monitor

Dokumen ini memisahkan dengan tegas pengujian yang sudah **terverifikasi secara software/mock** dari pengujian yang **belum divalidasi secara fisik**.

---

## Ringkasan Status Pengujian

| Kategori Uji | Metode / Alat | Status | Hasil Aktual |
| :--- | :--- | :--- | :--- |
| Kompilasi firmware terbaru (`pkeloroo.ino`) | `arduino-cli compile --fqbn esp32:esp32:esp32doit-devkit-v1 --warnings all` (salinan staged dengan template `secrets.example.h`) | `Compile Verified` | Exit code `0` · Flash `1139353 bytes (86%)` dari `1310720` · RAM global `50652 bytes (15%)` |
| Validasi sintaks JS/API | `node --check functions/api/command.js js/i18n.js js/app.js` | `Implemented` · `Mock Tested` | Exit code `0` |
| Validasi kontrak API, Soft Flexing, i18n & ukuran payload MQTT | `verify_cpm.mjs` (skrip QA lokal di luar repo) | `Mock Tested` | `apiContractChecks: 22`, `softFlexSeqChecks: 4`, `idKeysCount: 900`, `enKeysCount: 900`, `missingHtmlKeys: 0`, `worstStatusBytes: 727` (`< 1024`), `ALL_PASSED` |
| Endpoint lokal HTTP AP & penolakan safety fault | Mock server Python (`127.0.0.1:4191`) | `Mock Tested` | `START` (`soft_flex`, `manual`), `PAUSE`, `RESUME`, `STOP`, `RESET_POSITION` kembali ke `90°`; simulasi fault menghasilkan `409 rejected` |
| Browser QA Desktop (`1440×900`) & Mobile (`390×844`) | Browser terotomasi terhadap mock server `127.0.0.1:4191` | `Mock Tested` | Lulus Tab 1 (`cpm`), Tab 2 (`manual`), Tab 3 (`soft_flex` arah A & B + validasi error), `RESET 90°`, `0` console error, `0` horizontal overflow pada `390×844` |
| Bench elektronik awal (ESP32 + AS5600 + OLED + tombol) | Pengujian hardware sebelumnya | `Hardware Tested` (sebelum pembaruan DRV8833/CPM/Soft Flex) | Pembacaan sudut dasar & tampilan lokal pernah diuji pada bench awal |
| Uji *end-to-end* firmware terbaru di ESP32 fisik + Motor DC DRV8833 | — | `Not Yet Validated` | Belum dijalankan pada perangkat fisik |
| Uji *round-trip* live EMQX Cloud + Cloudflare Access untuk `cpm`/`soft_flex`/`RESET_POSITION` | — | `Not Yet Validated` | Belum diuji pada deployment produksi |

---

## Detail Skenario Browser QA yang Lulus (Mock `127.0.0.1:4191`)

### 1. Setup Local AP
- Membuka `#/monitoring?audience=technical`, beralih ke **Mode Perangkat → ESP32 Lokal (HTTP AP)** pada `http://127.0.0.1:4191`.
- Status sensor `SENSOR CONNECTED`, status kalibrasi `Tersimpan (NVS 90° Lurus)`.

### 2. Tab 1 — Siklus CPM Otomatis (`cpm`)
- Parameter: `0°–40°` klinis (`90°–130°` HW), `1` siklus, kecepatan `100%`.
- Hasil: mencapai `COMPLETED` (`1 / 1`), tercatat di `#sessionHistoryBody`.

### 3. Tab 2 — Target Tunggal (`manual`) + `RESET 90°`
- Parameter: `150°` HW (`60°` klinis).
- Hasil: sudut mencapai `150.0°` HW (`60.0°` klinis). Setelah klik `#resetPositionBtn`, sudut kembali ke `90.0°` HW (`0.0°` klinis), status `READY`, kalibrasi NVS dan riwayat sesi tetap terjaga.

### 4. Tab 3 — Soft Flexing (`soft_flex`)
- **Validasi parameter:** input identik `120°` & `120°` menampilkan pesan error inline tanpa mengirim `POST /command`.
- **Arah A (`180° → 90°`, step `30°`, pause `1s`):** pratinjau `4` tahap (`180° → 150° → 120° → 90°`), transisi `RUNNING → PAUSED → RUNNING → STOPPED` dan tercatat di riwayat sesi.
- **Arah B (`90° → 180°`, step `45°`, pause `0s`):** pratinjau `3` tahap (`90° → 135° → 180°`), selesai hingga `COMPLETED` (`3 / 3`, `180.0°` HW / `90.0°` klinis), diikuti `RESET 90°` kembali ke `90.0°` HW (`0.0°` klinis).

### 5. Responsivitas Mobile (`390×844`)
- Tidak ditemukan overflow horizontal atau kontrol terpotong pada `#hwModeSwitch`, `#hwSoftFlexFieldsPanel`, dan `#actuatorControlsBar`.

---

## Rencana Pengujian Hardware yang Disarankan (`Not Yet Validated`)

Lakukan berurutan dengan pengawasan langsung:
1. **Sensor & I²C:** Pastikan `STATUS_REG` (`MD`/`ML`/`MH`) dan `RAW_ANGLE` stabil tanpa `I2C ERROR`.
2. **Kalibrasi `90°` NVS:** Tekan GPIO 19 pada posisi lurus `90°`, *reboot* ESP32, pastikan referensi dimuat ulang.
3. **Arah Sudut (`ANGLE_DIRECTION`):** Gerakkan engsel secara manual `90° → 180°`, pastikan pembacaan sudut naik (ubah ke `-1` bila terbalik).
4. **Catu Daya & Polaritas Motor (`DRV8833`):** Uji tanpa beban terlebih dahulu, pastikan `INCREASE_USES_REVERSE` sesuai arah gerak, dan amati apakah PWM `60%` cukup kuat.
5. **Pengaman Fisik & Timeout:** Pastikan tombol GPIO 18 menghentikan motor seketika tanpa bergantung pada MQTT, serta uji timeout `7000 ms` dan *disconnect* broker (LWT `OFFLINE`).
6. **Uji Mode Terapi End-to-End:** Tab 2 (`manual`) → `RESET 90°` → Tab 3 (`soft_flex` dua arah) → Tab 1 (`cpm` 1–2 siklus kecil).
7. **Uji Keamanan Produksi:** Pastikan endpoint `/api/command` menolak akses tanpa login Cloudflare Access dan akun `knee_dashboard` ditolak broker jika mencoba *publish* ke `knee-cpm/command`.
