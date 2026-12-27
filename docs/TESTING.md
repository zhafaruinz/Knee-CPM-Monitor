# Testing & Verification — Knee-CPM Monitor

Dokumen ini merangkum hasil verifikasi perangkat lunak, simulasi/mock, kompilasi firmware, serta konfirmasi pengujian perangkat keras dan lingkungan produksi.

---

## Ringkasan Status Pengujian

| Kategori Uji | Metode / Alat | Status | Hasil Aktual |
| :--- | :--- | :--- | :--- |
| Kompilasi firmware terbaru (`pkeloroo.ino`) | `arduino-cli compile --fqbn esp32:esp32:esp32doit-devkit-v1 --warnings all` (salinan staged dengan template `secrets.example.h`) | `Compile Verified` | Exit code `0` · Flash `1139353 bytes (86%)` dari `1310720` · RAM global `50652 bytes (15%)` |
| Validasi sintaks JS/API | `node --check functions/api/command.js js/i18n.js js/app.js` | `Implemented` · `Mock Tested` | Exit code `0` |
| Validasi kontrak API, Soft Flexing, i18n & ukuran payload MQTT | `verify_cpm.mjs` (skrip QA lokal) | `Mock Tested` | `apiContractChecks: 22`, `softFlexSeqChecks: 4`, `idKeysCount: 900`, `enKeysCount: 900`, `missingHtmlKeys: 0`, `worstStatusBytes: 727` (`< 1024`), `ALL_PASSED` |
| Endpoint lokal HTTP AP & penolakan safety fault | Mock server Python (`127.0.0.1:4191`) | `Mock Tested` | `START` (`soft_flex`, `manual`), `PAUSE`, `RESUME`, `STOP`, `RESET_POSITION` kembali ke `90°`; simulasi fault menghasilkan `409 rejected` |
| Browser QA Desktop (`1440×900`) & Mobile (`390×844`) | Browser terotomasi terhadap mock server `127.0.0.1:4191` | `Mock Tested` | Lulus Tab 1 (`cpm`), Tab 2 (`manual`), Tab 3 (`soft_flex` arah A & B + validasi error), `RESET 90°`, `0` console error, `0` horizontal overflow pada `390×844` |
| Uji fisik ESP32 + AS5600 + Motor DC DRV8833 (semua mode) | Rekaman telemetri langsung EMQX MQTT format CSV 16 kolom (22 Desember 2026) | `Hardware Tested` | Lulus 10/10 siklus CPM (`10,70 ± 0,11 s/siklus`), uji motor tanpa beban (283 sampel), Soft Flexing dua arah (416 sampel), dan proteksi `FAULT_STOP` `181°` / timeout `7000 ms` |
| Integrasi live EMQX Cloud MQTT TLS/WSS di hardware | Konfirmasi pengujian tim proyek (22 Desember 2026) | `Hardware Tested` | Koneksi TLS `8883` & WSS `8084` terverifikasi pada hardware |
| Produksi Cloudflare Pages + Cloudflare Access (`/api/command`) | Konfirmasi tim proyek (22 Desember 2026) | `Hardware Tested` | Aktif di produksi dengan proteksi Cloudflare Access |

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

## Hasil Pengujian Perangkat Keras Berbasis Rekaman CSV

Seluruh rekaman mentah hasil pengujian perangkat keras (diekspor langsung dari Web HMI via EMQX Cloud MQTT dalam format CSV 16 kolom) beserta grafik analisisnya tersimpan di [`docs/testing-data/`](testing-data/).

| Skenario Uji | File CSV | Sampel / Durasi | Rentang HW (`°`) | Temuan Utama |
| :--- | :--- | :---: | :---: | :--- |
| **1. Uji Akurasi Sudut (Busur Manual)** | Pengukuran manual | — | `90°–180°` | Ketidakpastian pembacaan terhadap busur referensi `~0,7°` |
| **2. Uji Motor Tanpa Beban (Target Tunggal + Reset)** | [`uji-motor-tanpa-beban.csv`](testing-data/uji-motor-tanpa-beban.csv) | `283` baris (`69,22 s`) | `90°–176,10°` | Target `120°`, `150°`, dan Reset `90°` tercapai presisi (`galat ≤ 0,88°`); menuju `180°` berhenti di `176,10°` karena timeout `7000 ms` akibat batas torsi motor TT pada `3,7 V` |
| **3. Uji Soft Flexing Dua Arah (Langkah 15°, Jeda 2 s)** | [`uji-soft-flexing.csv`](testing-data/uji-soft-flexing.csv) | `416` baris (`101,37 s`) | `90°–176,30°` | Tahap `105° → 165°` & kembali ke `90°` tepat pada setiap langkah; `180°` berhenti di `176,30°` (timeout `7000 ms`); proteksi `FAULT_STOP` aktif saat *overshoot* melewati `181°` |
| **4. Uji Berulang CPM 10 Siklus (`90°–150°` HW)** | [`uji-berulang-cpm-10siklus.csv`](testing-data/uji-berulang-cpm-10siklus.csv) | `577` baris (`113,33 s`) | `90°–150°` (`0°–60°` klinis) | `10/10` siklus selesai stabil: durasi `10,70 ± 0,11 s/siklus`, lembah ekstensi `90,16 ± 0,08°`, puncak fleksi `151,85 ± 1,30°` |

### Grafik Hasil Pengujian

![Uji Motor Tanpa Beban](testing-data/fig_uji_motor_tanpa_beban.png)

![Uji Soft Flexing Dua Arah](testing-data/fig_uji_soft_flexing.png)

![Uji Berulang CPM 10 Siklus](testing-data/fig_uji_cpm_10siklus.png)

---

## Catatan Pengujian & Batas Klinis

- Rekaman kuantitatif CSV 16 kolom beserta grafik hasil uji tersedia lengkap di [`docs/testing-data/`](testing-data/).
- Pengujian ini bersifat verifikasi teknis/akademik dan **bukan uji klinis pada pasien**.
