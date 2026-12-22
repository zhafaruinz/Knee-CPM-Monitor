# Web HMI Documentation — Knee-CPM Monitor

Aplikasi **Web HMI** dibangun sebagai *Single Page Application (SPA)* statis menggunakan HTML5, CSS3, dan Vanilla JavaScript tanpa proses *build* framework.

File utama:
- [`index.html`](../index.html) — Struktur halaman, navigasi, goniometer SVG anatomi, panel kontrol, dan tabel riwayat.
- [`css/style.css`](../css/style.css) — Sistem desain **Clinical Lab Hybrid** (halaman publik terang, workbench *Monitoring* gelap).
- [`js/app.js`](../js/app.js) — Routing, state terapi, Mode Simulasi, integrasi MQTT WSS & HTTP lokal, validasi, riwayat sesi, dan export/import CSV.
- [`js/i18n.js`](../js/i18n.js) — Kamus bilingual Indonesia (`id`, default) dan Inggris (`en`), masing-masing `900` kunci.
- [`js/mqtt-config.example.js`](../js/mqtt-config.example.js) — Template konfigurasi WSS viewer.

---

## Struktur Halaman (Hash Routing)

| Route | Halaman | Karakter Visual | Fungsi Utama |
| :--- | :--- | :--- | :--- |
| `#/home` | **Beranda** | *Light Clinical* | Ringkasan proyek, snapshot status sistem, fakta utama, dan tautan cepat |
| `#/how-it-works` | **Cara Kerja** | *Light Clinical* | Alur sistem, diagram wiring, pemisahan jalur cloud MQTT & HTTP lokal, FAQ |
| `#/monitoring` | **Pemantauan** | *Dark Workbench* | Goniometer SVG anatomi, grafik real-time, panel kontrol, riwayat sesi, CSV |
| `#/about` | **Tentang Proyek** | *Light Clinical* | Status pengembangan jujur, batasan klinis, referensi PTJ 2026, anggota kelompok |

### Selector Persisten pada Header
- **Audiens:** `Mode Umum` (*public*) vs `Mode Teknis` (*technical*), disimpan di `localStorage` (`knee_cpm_audience`).
- **Bahasa:** `ID` (Indonesia, default) vs `EN` (English), disimpan di `localStorage` (`knee_cpm_lang`).
- Mendukung query parameter pada hash route, contoh: `#/monitoring?audience=technical&lang=en`.

---

## Mode Operasi di Halaman Pemantauan (`#/monitoring`)

### 1. Mode Simulasi (Lokal Browser)
- Menghasilkan kurva gerak kinematika lokal pada rentang **`0°–90°`** klinis (tidak memerlukan ESP32 maupun broker MQTT).
- Kecepatan siklus: **Lambat (12s)**, **Normal (8s)**, **Cepat (5s)**.
- Selalu diberi label jelas sebagai **`DATA SIMULASI`** dan **tidak** disimpan ke arsip CSV perangkat keras.

### 2. Mode Perangkat (`Hardware Mode`)
Menyediakan dua pilihan *transport*:
- **EMQX Cloud (MQTT WSS):** Terhubung ke `wss://...:8084/mqtt` (*subscribe-only* menggunakan `js/mqtt-config.local.js`) dan mengirim perintah kendali melalui `POST /api/command`.
- **ESP32 Lokal (HTTP AP):** Polling `GET /data` setiap `500 ms` (timeout `3000 ms`) ke `http://192.168.4.1` (atau URL lokal yang dimasukkan saat pengujian bench HTTP). *Catatan: akses HTTP lokal diblokir browser pada halaman HTTPS karena kebijakan Mixed Content.*

#### Tiga Tab Mode Terapi Aktuator (`#hwModeSwitch`)
| Tab | ID / Mode | Input pada HMI | Validasi Utama |
| :--- | :--- | :--- | :--- |
| **Tab 1 — Siklus CPM Otomatis** | `cpm` | `Min Fleksi` (`0–89°` klinis), `Maks Fleksi` (`1–90°` klinis), `Target Siklus` (`1–500`), `Timer` (`0–60` mnt), `Jeda Fleksi` (`0–30s`), `Jeda Ekstensi` (`0–30s`), `Kecepatan PWM` (`60–100%`) | `min < max`; dikonversi otomatis ke `90°–180°` HW saat dikirim ke firmware/API |
| **Tab 2 — Target Tunggal** | `manual` | `Target Sudut Motor` (`90°–180°` HW, slider + input angka + badge klinis), `Kecepatan PWM` (`60–100%`) | Bilangan bulat `90–180` |
| **Tab 3 — Soft Flexing** | `soft_flex` | Pilihan arah (`180°→90°` / `90°→180°`), `Sudut Awal` (`90–180°`), `Sudut Akhir` (`90–180°`), `Step Angle` (`1–90°`), `Pause Tiap Tahap` (`0–60s`), `Kecepatan PWM` (`60–100%`), pratinjau urutan tahap (`#hwSoftSequencePreview`) | `start_angle != end_angle`, bilangan bulat `90–180` |

#### Tombol Kontrol Aktuator (`#actuatorControlsBar`)
- **`START`** — Memulai sesi sesuai tab mode aktif.
- **`PAUSE` / `RESUME`** — Menjeda/melanjutkan sesi sambil mempertahankan progres siklus atau tahap.
- **`STOP`** — Menghentikan motor & membatalkan sesi *(bukan emergency stop fisik)*.
- **`RESET 90°`** (`#resetPositionBtn`, khusus Mode Perangkat) — Mengirim `RESET_POSITION` untuk mengembalikan mekanisme ke `90°` HW (`0°` klinis) **tanpa** menghapus kalibrasi NVS dan **tanpa** menghapus riwayat sesi.
- **`RESET` / `CLEAR GRAFIK`** (`#resetBtn`) — Pada Mode Simulasi mereset sesi simulasi; pada Mode Perangkat hanya membersihkan grafik lokal.

---

## Visualisasi, Riwayat Sesi & CSV

- **Goniometer SVG Anatomi (`#kneeSvg`):** Visualisasi kaki tampak samping berbasis vektor kode (tanpa gambar raster AI), mengikuti sudut `90°–180°` hardware / `0°–90°` klinis secara konsisten (`90°` HW = lurus, `180°` HW = menekuk `90°`).
- **Grafik Time-Series Canvas:** Jendela waktu `30 detik` (`CHART_WINDOW_MS = 30000`) dengan laju sampel `100 ms`.
- **Riwayat Sesi (`#sessionHistoryBody`):** Disimpan di `localStorage` (`knee_cpm_session_history`, maks. `40` entri) tanpa data pribadi pasien (mencatat sumber, rentang ROM, progres siklus/tahap, durasi, dan status akhir).
- **Export / Import CSV:** Arsip memori hanya merekam data dari **Mode Perangkat** (maks. `10000` baris) dengan skema `16` kolom (`timestamp`, `angle_deg`, `hw_angle_deg`, `target_angle_deg`, `therapy_mode`, `therapy_status`, `direction`, `completed_cycles`, `completed_steps`, `motor_state`, `speed_pct`, `magnet_status`, `monitoring_status`, `sensor_status`, `device_status`, `data_source`). Impor CSV bersifat *backward-compatible* (membaca kolom `timestamp` dan `angle_deg`/`angle`) dengan batas maks. `5 MB` / `25000` baris untuk tinjauan *read-only*.
