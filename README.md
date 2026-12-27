# Knee-CPM Monitor

**Sistem Pemantauan & Kendali Terapi Sudut Gerak Sendi Lutut (Academic Prototype)**

Proyek akademik **PKE-2 · Kelompok 3 · Program Studi Teknik Elektro, Universitas Sebelas Maret (UNS)**.

> **Peringatan Akademik & Keselamatan:** Prototipe ini dikembangkan untuk demonstrasi dan pengujian akademik. Sistem **belum divalidasi secara klinis** dan **tidak dimaksudkan sebagai perangkat diagnosis atau terapi medis pasien**. Tombol **STOP** di antarmuka web bukan merupakan *emergency stop* fisik.

---

## Ringkasan Proyek

**Knee-CPM Monitor** memantau sudut rotasi sendi lutut menggunakan sensor magnetik **AS5600** (12-bit, I²C) pada **ESP32 DevKit V1**, menyimpan referensi kalibrasi lurus (`90°` hardware / `0°` klinis) di **NVS**, serta menggerakkan aktuator **Motor DC dengan driver DRV8833** secara *closed-loop*.

Antarmuka **Web HMI** menyediakan mode **Simulasi Lokal**, **Mode Perangkat via EMQX Cloud MQTT** (WSS port `8084` *subscribe-only* + endpoint server-side `POST /api/command`), dan **Mode Perangkat Lokal via HTTP SoftAP** (`http://192.168.4.1`).

---

## Fitur Utama

| Fitur | Cakupan | Status |
| :--- | :--- | :--- |
| Pembacaan sudut AS5600 + deteksi `MD`/`ML`/`MH` | Firmware ESP32 (I²C `0x36`, 10 Hz) | `Implemented` · `Hardware Tested` |
| Kalibrasi referensi lurus `90°` ke NVS | Tombol GPIO 19 & `POST /calibrate` | `Implemented` · `Compile Verified` · `Hardware Tested` |
| Kontrol motor DC DRV8833 (*closed-loop*) | GPIO 25/26/27, PWM 20 kHz, timeout 7000 ms | `Implemented` · `Compile Verified` · `Hardware Tested` |
| Mode Terapi Tab 1 — **Siklus CPM Otomatis** (`cpm`) | Bolak-balik min–maks ROM, siklus `1–500`, jeda, timer | `Implemented` · `Compile Verified` · `Mock Tested` · `Hardware Tested` |
| Mode Terapi Tab 2 — **Target Tunggal** (`manual`) | Gerak satu target `90°–180°` HW | `Implemented` · `Compile Verified` · `Mock Tested` · `Hardware Tested` |
| Mode Terapi Tab 3 — **Soft Flexing** (`soft_flex`) | Gerak satu arah bertahap (`180°→90°` / `90°→180°`) | `Implemented` · `Compile Verified` · `Mock Tested` · `Hardware Tested` |
| **Reset Posisi Lurus** (`RESET_POSITION`) | Kembali ke `90°` HW tanpa hapus kalibrasi NVS/riwayat | `Implemented` · `Compile Verified` · `Mock Tested` · `Hardware Tested` |
| **Dual-Core FreeRTOS** (Core 1 kontrol, Core 0 jaringan) | Mencegah I/O TLS/MQTT memblokir kontrol motor | `Implemented` · `Compile Verified` · `Hardware Tested` |
| **EMQX Cloud MQTT TLS + Cloudflare API Bridge** | ESP32 TLS `8883`, browser WSS `8084`, `POST /api/command` (Cloudflare Access) | `Implemented` · `Compile Verified` · `Hardware Tested` |
| **Web HMI Bilingual (ID/EN) & Dual-Audience** | Umum/Teknis, goniometer SVG anatomi, grafik, riwayat sesi | `Implemented` · `Mock Tested` |
| **Export/Import CSV Data Perangkat** | Hanya mengarsipkan data perangkat keras aktual | `Implemented` |
| **Poster Akademik (ROGO)** | File PDF & PNG poster (`poster/`) | `Implemented` |

---

## Dokumentasi Prototipe & Poster Akademik

### Foto Realisasi Prototipe

| Prototipe Keseluruhan | Engsel Lutut & Sensor AS5600 |
| :---: | :---: |
| ![Prototipe Keseluruhan](docs/Documentation/Foto%20alat%20keseluruhan.jpeg) | ![Engsel Lutut & AS5600](docs/Documentation/foto%20mekanik_%20hinge%20joint.jpeg) |
| **Aktuator Lead-Screw & Motor TT** | **Rangkaian Perfboard & Baterai** |
| ![Aktuator Lead-Screw](docs/Documentation/foto%20mekanik_aktuator.jpeg) | ![Rangkaian Elektronik](docs/Documentation/foto%20rangkaian.jpeg) |

- **Skematik lengkap & pengukuran dimensi (mm):** [`docs/HARDWARE.md`](docs/HARDWARE.md)
- **File CAD Fusion 360, STL prototipe & konsep pengembangan full-scale:** [`docs/Design/`](docs/Design/)
- **Data pengujian CSV (3 skenario) & grafik hasil uji:** [`docs/testing-data/`](docs/testing-data/) · Ringkasan di [`docs/TESTING.md`](docs/TESTING.md)
- **Laporan Final Proyek (DOCX):** [`docs/Kelompok 3 - Laporan Final PKE 2.docx`](docs/Kelompok%203%20-%20Laporan%20Final%20PKE%202.docx)

### Poster Akademik (ROGO)

Poster akademik proyek (**ROGO — Rekam Observasi Gerak Online**) tersedia dalam format [PDF](poster/Poster%20akademik%20ROGO.pdf) dan PNG:

![Poster Akademik ROGO — Knee-CPM Monitor](poster/Poster%20akademik%20ROGO.png)

> **Catatan:** Poster grafis di atas menampilkan diagram ringkas subsistem pemantauan (**ESP32 DevKit V1 + AS5600 + OLED SSD1306**), sedangkan implementasi akhir pada repository ini telah mencakup kontrol motor DC **DRV8833**, seluruh mode terapi (`cpm`, `manual`, `soft_flex`, `RESET_POSITION`), integrasi MQTT TLS, dan deployment Cloudflare Pages.

---

## Arsitektur Sistem

```mermaid
flowchart LR
  subgraph HW["Perangkat Keras (ESP32 DevKit V1)"]
    AS5600["AS5600 Encoder (I2C 0x36)"] --> ESP["ESP32 Dual-Core FreeRTOS"]
    BTN["Tombol GPIO 18 (ON/OFF) & GPIO 19 (Cal 90°)"] --> ESP
    ESP --> OLED["OLED SSD1306 (I2C 0x3C)"]
    ESP --> DRV["Driver DRV8833 (GPIO 25/26/27)"]
    DRV --> MOTOR["Motor DC"]
  end

  subgraph CLOUD["Jalur Cloud (Remote HTTPS)"]
    EMQX["EMQX Cloud Serverless (TLS 8883 / WSS 8084)"]
    CF["Cloudflare Pages Function (POST /api/command)"]
  end

  subgraph HMI["Web HMI (Browser)"]
    WEB["HTML/CSS/JS SPA (ID/EN)"]
  end

  ESP -- "MQTT TLS 8883 (telemetry, status, ack)" --> EMQX
  EMQX -- "MQTT TLS 8883 (command)" --> ESP
  EMQX -- "WSS 8084 SUBSCRIBE-only (knee_dashboard)" --> WEB
  WEB -- "POST /api/command (Cloudflare Access)" --> CF
  CF -- "REST API /publish (Basic Auth)" --> EMQX
  ESP <-. "HTTP SoftAP Lokal (192.168.4.1)" .-> WEB
```

Detail lengkap lihat [`docs/SYSTEM_ARCHITECTURE.md`](docs/SYSTEM_ARCHITECTURE.md) dan [`docs/COMMUNICATION_PROTOCOL.md`](docs/COMMUNICATION_PROTOCOL.md).

---

## Hardware & Technology Stack

- **Mikrokontroler:** ESP32 DevKit V1 (`esp32:esp32:esp32doit-devkit-v1`)
- **Sensor Sudut:** AS5600 Magnetic Encoder 12-bit (`I2C 0x36`, GPIO 21/22, 400 kHz)
- **Aktuator:** Motor DC dengan driver DRV8833 (`IN1` GPIO 25, `IN2` GPIO 26, `SLEEP` GPIO 27, PWM 20 kHz)
- **Display & Input Lokal:** OLED SSD1306 128×64 (`I2C 0x3C`), tombol ON/OFF (GPIO 18), tombol kalibrasi `90°` (GPIO 19)
- **Firmware:** Arduino C++ (`Wire`, `WiFi`, `WiFiClientSecure`, `WebServer`, `Preferences`, `PubSubClient`, `ArduinoJson`, `Adafruit_GFX`, `Adafruit_SSD1306`, FreeRTOS)
- **Cloud & API:** EMQX Cloud Serverless (MQTT TLS 8883, WSS 8084, REST API v5), Cloudflare Pages & Pages Functions (`functions/api/command.js`)
- **Web HMI:** HTML5, CSS3, Vanilla JavaScript, `MQTT.js` v5.16.1 (CDN), Archivo / IBM Plex Sans / IBM Plex Mono

---

## Struktur Repository

```text
.
├── firmware/pkeloroo/
│   ├── pkeloroo.ino          # Firmware utama ESP32 dual-core (MQTT TLS + SoftAP HTTP)
│   ├── emqx_ca.h             # DigiCert Global Root G2 CA untuk validasi TLS
│   └── secrets.example.h     # Template kredensial Wi-Fi & MQTT (aman untuk Git)
├── functions/api/
│   └── command.js            # Cloudflare Pages Function: POST /api/command
├── js/
│   ├── app.js                # Logika HMI, router, simulasi, MQTT, HTTP lokal, CSV
│   ├── i18n.js               # Kamus bilingual Indonesia/Inggris (900 kunci/bahasa)
│   └── mqtt-config.example.js# Template konfigurasi WSS viewer (aman untuk Git)
├── css/
│   └── style.css             # Sistem desain Clinical Lab Hybrid
├── docs/                     # Dokumentasi teknis lengkap
├── poster/                   # Poster akademik ROGO (PDF & PNG)
├── index.html                # Single Page Application Web HMI
├── wrangler.toml             # Konfigurasi Cloudflare Pages
├── .dev.vars.example         # Template environment secret lokal Wrangler
├── Deploy-Knee-CPM.bat       # Skrip bantu deploy manual Cloudflare Pages (Windows)
├── DESIGN.md                 # Spesifikasi token visual Clinical Lab Hybrid
├── CHANGELOG.md              # Riwayat perubahan proyek
├── .gitignore                # Mengecualikan secrets, file lokal, dan folder AI internal
└── README.md                 # Halaman utama repository
```

---

## Anggota Kelompok

| No. | Nama | NIM | Email |
| :---: | :--- | :--- | :--- |
| 1 | Alymuhammet Hemrayev Hemrayevich | I0724006 | alymuhammethemrayev@student.uns.ac.id |
| 2 | Ananderra Adelaiz Muzhafar | I0724007 | ananderra.faiz76@student.uns.ac.id |
| 3 | Sofian Arif Febriano | I0724070 | sofianaf@student.uns.ac.id |

Detail dan bagian kontribusi (untuk dilengkapi tim) tersedia di [`docs/TEAM.md`](docs/TEAM.md).

---

## Demo Video

- **Link Demo Video (Sederhana):** [Tonton di Google Drive](https://drive.google.com/file/d/11BcHv3IuPfiNs0lKrfMQTgWTdfFQDDzZ/view?usp=drivesdk)

---

## Instalasi & Penggunaan Singkat

1. **Siapkan template kredensial lokal** (file hasil salinan diabaikan oleh `.gitignore`):
   - Salin `firmware/pkeloroo/secrets.example.h` → `firmware/pkeloroo/secrets.h`
   - Salin `js/mqtt-config.example.js` → `js/mqtt-config.local.js`
   - Salin `.dev.vars.example` → `.dev.vars` (untuk pengujian Cloudflare Pages lokal)
2. **Kompilasi firmware** `firmware/pkeloroo/pkeloroo.ino` untuk board **DOIT ESP32 DEVKIT V1** (lihat library di [`docs/INSTALLATION.md`](docs/INSTALLATION.md)).
3. **Jalankan Web HMI lokal**:
   ```bash
   npx wrangler pages dev .
   ```
   atau buka `index.html` melalui server HTTP statis lokal untuk **Mode Simulasi** / **HTTP SoftAP lokal** (`http://192.168.4.1`).

Panduan lengkap instalasi, konfigurasi EMQX Cloud, Cloudflare Access, dan keamanan tersedia di [`docs/INSTALLATION.md`](docs/INSTALLATION.md).

---

## Keamanan Penting

- **Jangan pernah** mengunggah `firmware/pkeloroo/secrets.h`, `js/mqtt-config.local.js`, `.dev.vars`, `.env`, atau private key ke GitHub.
- Kredensial browser pada `js/mqtt-config.local.js` **dapat terlihat di Developer Tools** ketika situs dipublikasikan. Oleh karena itu akun `knee_dashboard` **wajib** dibatasi ACL **SUBSCRIBE-only** (dilarang *publish* ke `knee-cpm/command`).
- Perintah kendali motor (`START`, `PAUSE`, `RESUME`, `STOP`, `RESET_POSITION`) diproses *server-side* melalui `functions/api/command.js` dengan `EMQX_APP_ID` / `EMQX_APP_SECRET` dan **wajib** dilindungi **Cloudflare Access** sebelum dipublikasikan.

---

## Indeks Dokumentasi

- [`docs/Kelompok 3 - Laporan Final PKE 2.docx`](docs/Kelompok%203%20-%20Laporan%20Final%20PKE%202.docx) — Laporan Final PKE-2 Kelompok 3 (format MEV)
- [`docs/PROJECT_OVERVIEW.md`](docs/PROJECT_OVERVIEW.md) — Latar belakang, tujuan, ruang lingkup, dan batasan proyek
- [`docs/SYSTEM_ARCHITECTURE.md`](docs/SYSTEM_ARCHITECTURE.md) — Arsitektur sistem, jalur komunikasi, dan pemisahan core FreeRTOS
- [`docs/HARDWARE.md`](docs/HARDWARE.md) — Daftar komponen, pin mapping, skematik lengkap, dimensi fisik, spesifikasi motor/baterai, dan BOM (`Rp 229.500`)
- [`docs/FIRMWARE.md`](docs/FIRMWARE.md) — Arsitektur firmware ESP32, AS5600, NVS, DRV8833, dan mekanisme keselamatan
- [`docs/WEB_HMI.md`](docs/WEB_HMI.md) — Halaman Web HMI, mode operasi, goniometer, riwayat sesi, dan CSV
- [`docs/COMMUNICATION_PROTOCOL.md`](docs/COMMUNICATION_PROTOCOL.md) — Topik MQTT, skema JSON, ACK, HTTP lokal, dan Cloudflare API
- [`docs/INSTALLATION.md`](docs/INSTALLATION.md) — Panduan persiapan environment, konfigurasi, dan cara menjalankan
- [`docs/TESTING.md`](docs/TESTING.md) — Hasil uji hardware berbasis CSV (`docs/testing-data/`), hasil compile, dan mock QA
- [`docs/DEVELOPMENT_STATUS.md`](docs/DEVELOPMENT_STATUS.md) — Ringkasan status penyelesaian proyek dan batas akademik/klinis
- [`docs/TEAM.md`](docs/TEAM.md) — Informasi anggota kelompok dan template kontribusi
- [`CHANGELOG.md`](CHANGELOG.md) — Catatan perubahan penting proyek

---

## Status Pengembangan & Batas Penggunaan

- **Status proyek — Selesai & Siap Diimplementasikan:** Seluruh subsistem utama (**ESP32 DevKit V1 + AS5600 + DRV8833**, mode **CPM Otomatis**, **Target Tunggal**, **Soft Flexing**, **Reset Posisi `90°`**, integrasi **EMQX Cloud MQTT TLS/WSS**, **Web HMI**, dan **Cloudflare Pages + Cloudflare Access `/api/command`**) telah selesai diimplementasikan (`Implemented`), lulus kompilasi (`Compile Verified`), lulus uji mock (`Mock Tested`), dan telah dikonfirmasi lulus pengujian hardware oleh tim proyek (`Hardware Tested`).
- **Konvensi sudut:** Firmware, API, Target Tunggal, dan Soft Flexing memakai sudut hardware **`90°–180°`** (`90°` lurus = `0°` klinis, `180°` fleksi penuh = `90°` klinis). Input Tab 1 CPM dan Mode Simulasi menampilkan sudut klinis **`0°–90°`** yang dikonversi dengan `hardware_angle = clinical_angle + 90` untuk pengiriman ke firmware/API.
- **Batas klinis:** Prototipe ini merupakan **alat akademik / rekayasa** dan **bukan perangkat medis yang tervalidasi secara klinis** untuk diagnosis atau terapi pasien.
- Rincian lengkap lihat [`docs/DEVELOPMENT_STATUS.md`](docs/DEVELOPMENT_STATUS.md).
