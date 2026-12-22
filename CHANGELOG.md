# Changelog — Knee-CPM Monitor

Catatan perubahan penting proyek berdasarkan kondisi aktual repository. Format mengikuti prinsip *Keep a Changelog* secara ringkas tanpa mengklaim tanggal rilis publik yang belum terjadi.

## Status Rilis — Proyek Selesai & Dipublikasikan ke GitHub

### Changed
- **Export CSV diperluas menjadi `16` kolom** pada `js/app.js` (menambahkan `hw_angle_deg`, `target_angle_deg`, `therapy_mode`, `therapy_status`, `direction`, `completed_cycles`, `completed_steps`, `motor_state`, `speed_pct`, `magnet_status`) serta memperbaiki `monitoring_status` pada jalur EMQX MQTT (`"ON"`/`"OFF"`); impor CSV tetap kompatibel mundur dengan format 6 kolom lama.
- Ditambahkan `.cfignore` agar unggahan Cloudflare Pages tidak menyertakan `.git/`, AI skills, firmware, docs, poster, atau file rahasia lokal.
- Seluruh dokumentasi GitHub (`README.md`, `docs/*`, `poster/README.md`) dan teks status pada Web HMI (`js/i18n.js`, `index.html`) diperbarui untuk mencerminkan status proyek yang sudah selesai, terintegrasi, dan dikonfirmasi lulus uji hardware/cloud oleh tim proyek (dengan tetap mempertahankan disclaimer akademik non-klinis).

### Added
- Dokumentasi teknis lengkap di direktori `docs/`:
  - `PROJECT_OVERVIEW.md`, `SYSTEM_ARCHITECTURE.md`, `HARDWARE.md`, `FIRMWARE.md`, `WEB_HMI.md`, `COMMUNICATION_PROTOCOL.md`, `INSTALLATION.md`, `TESTING.md`, `DEVELOPMENT_STATUS.md`, `TEAM.md`.
- `CHANGELOG.md`.
- Aturan `.gitignore` diperluas untuk mengecualikan seluruh folder/file AI agent skills internal (`.agents/`, `.agent/`, `.claude/`, `.gemini/`, `.antigravity/`, `.impeccable/`, `.taste-skill/`, `skills/`, `SKILL.md`, `skills-lock.json`, `PRODUCT.md`), artefak kerja sementara, kunci privat, backup arsip, serta file rahasia lokal.

### Changed
- `README.md` ditulis ulang sebagai halaman utama repository GitHub yang komprehensif dan berbasis source code aktual.
- Folder `poster/` diganti menjadi `Poster akademik ROGO.pdf` dan `Poster akademik ROGO.png` (file poster lama dan `poster/assets/` dihapus), serta `poster/README.md`, `README.md`, dan `docs/HARDWARE.md` disesuaikan.

### Verified
- Tidak ada perubahan pada firmware, kontrak MQTT/API, maupun kode aplikasi selama tahap persiapan repository.

---

## Pembaruan Fitur Utama Sebelumnya (Tercatat pada Source Code Saat Ini)

### Added — Tab 3 Soft Flexing & Reset Posisi Lurus `90°`
- Firmware (`firmware/pkeloroo/pkeloroo.ino`): `THERAPY_MODE_SOFT_FLEX`, `PHASE_SOFT_MOVE`, `PHASE_SOFT_DWELL`, `PHASE_RESET_HOME`, `CMD_START_SOFT_FLEX`, dan `CMD_RESET_POSITION`.
- Cloudflare API (`functions/api/command.js`): dukungan `mode: "soft_flex"` dan perintah `RESET_POSITION`.
- Web HMI (`index.html`, `css/style.css`, `js/app.js`, `js/i18n.js`): Tab 3 **Soft Flexing** (`180° → 90°` dan `90° → 180°`, pratinjau urutan tahap) dan tombol **`RESET 90°`** terpisah dari tombol **`CLEAR GRAFIK`**.
- **Status:** `Implemented`, `Compile Verified` (staged `arduino-cli`), `Mock Tested` (`127.0.0.1:4191`, Desktop `1440×900` & Mobile `390×844`), `Hardware Tested` (konfirmasi tim proyek per 22 Desember 2026).

### Added — Mode Terapi CPM Otomatis, Kontrol Kecepatan, Timer & Riwayat Sesi
- Firmware dual-core FreeRTOS (`Core 1` kontrol motor & sensor, `Core 0` Wi-Fi/NTP/MQTT TLS) agar *handshake* atau publish TLS tidak memblokir respons `STOP` dan kendali motor.
- Mode **Siklus CPM Otomatis** (`cpm`), **Target Tunggal** (`manual`), `PAUSE`/`RESUME`/`STOP`, timer sesi, jeda fleksi/ekstensi, kontrol PWM DRV8833 (`60%–100%`, 20 kHz), dan riwayat sesi non-PII di `localStorage`.
- Visualisasi anatomi kaki tampak samping (SVG vector) tersinkronisasi dengan sudut `90°–180°` hardware / `0°–90°` klinis.

### Changed — Wi-Fi STA Retry State Machine & Evaluasi Status Magnet AS5600
- Penanganan event Wi-Fi (`STA_CONNECTED`, `STA_GOT_IP`, `STA_DISCONNECTED` dengan *disconnect reason code*) untuk mencegah tabrakan `WiFi.reconnect()` saat STA masih dalam proses koneksi.
- Pemisahan status komunikasi I²C (`sensorConnected`), deteksi magnet (`MD`), peringatan medan lemah (`ML`), dan *safety stop* medan terlalu kuat (`MH`).

### Changed — Migrasi Aktuator ke Motor DC + DRV8833 & Referensi Kalibrasi `90°` NVS
- Menggantikan rencana awal servo SG90 dengan **Motor DC + driver DRV8833** (GPIO 25/26/27).
- Kalibrasi posisi lutut lurus ditetapkan pada **`90°` hardware** (`0°` klinis) dengan rentang operasional **`90°–180°`** dan penyimpanan referensi `zero_raw` di NVS ESP32.
- Web HMI diperbarui dengan identitas visual *Clinical Lab Hybrid* (halaman publik terang, workbench *Monitoring* gelap).

### Initial Baseline — Cloudflare Pages & EMQX Cloud Preparation
- Integrasi `MQTT.js` over WSS (`SUBSCRIBE`-only akun `knee_dashboard`), endpoint server-side `POST /api/command`, `wrangler.toml`, `.dev.vars.example`, template `js/mqtt-config.example.js`, `firmware/pkeloroo/secrets.example.h`, dan `Deploy-Knee-CPM.bat`.
