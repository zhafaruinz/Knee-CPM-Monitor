# System Architecture — Knee-CPM Monitor

Sistem **Knee-CPM Monitor** menggabungkan perangkat keras berbasis **ESP32 DevKit V1** (dual-core FreeRTOS), broker **EMQX Cloud Serverless**, API perantara **Cloudflare Pages Functions**, dan aplikasi **Web HMI** statis (SPA *hash-routed*).

---

## Diagram Arsitektur Sistem

```mermaid
flowchart TB
  subgraph DEVICE["Lapisan Perangkat Keras — ESP32 DevKit V1"]
    direction TB
    subgraph CORE1["Core 1 — Real-Time Control Loop (loop())"]
      S["AS5600 I2C 0x36 (10 Hz)"]
      BTN["Tombol GPIO 18 & GPIO 19"]
      CTRL["State Machine Terapi & Safety Guard"]
      DRV["PWM DRV8833 (GPIO 25/26/27, 20 kHz)"]
      OLED["OLED SSD1306 0x3C (5 Hz)"]
      HTTP["WebServer SoftAP Lokal (port 80)"]
    end
    subgraph CORE0["Core 0 — Network Task (mqttNetworkTask)"]
      WIFI["Wi-Fi AP + STA Event State Machine"]
      NTP["Sinkronisasi NTP (UTC+7)"]
      MQTTC["PubSubClient + WiFiClientSecure (TLS 8883)"]
    end
    NVS[("NVS Preferences (zero_raw, zero_valid)")]
    CORE1 <-->|"FreeRTOS Queues & Snapshot Mutex"| CORE0
    CTRL <--> NVS
  end

  subgraph BROKER["EMQX Cloud Serverless"]
    TLS["Broker TLS :8883"]
    WSS["Broker WSS :8084/mqtt"]
    REST["REST API v5 (/publish)"]
  end

  subgraph EDGE["Cloudflare Pages"]
    STATIC["Static Web HMI (index.html, css/, js/)"]
    FUNC["Pages Function: POST /api/command"]
    ACCESS["Cloudflare Access (Zero Trust)"]
  end

  USER["Browser Pengguna (Desktop / Mobile)"]

  MQTTC <-->|"TCP TLS 8883 (CA: DigiCert Global Root G2)"| TLS
  USER -->|"HTTPS"| ACCESS
  ACCESS --> STATIC
  ACCESS --> FUNC
  FUNC -->|"HTTPS Basic Auth (EMQX_APP_ID/SECRET)"| REST
  REST --> TLS
  WSS -->|"WSS SUBSCRIBE-only (knee_dashboard)"| USER
  HTTP <-. "HTTP 192.168.4.1 (Jaringan AP Lokal saja)" .-> USER
```

---

## Pemisahan Dual-Core FreeRTOS pada ESP32

Berdasarkan [`firmware/pkeloroo/pkeloroo.ino`](../firmware/pkeloroo/pkeloroo.ino), tugas dipisahkan agar operasi jaringan TLS/MQTT tidak memblokir pembacaan sensor, evaluasi batas sudut, atau penghentian motor:

- **Core 1 (`loop()`):**
  1. Menangani HTTP WebServer lokal (`server.handleClient()`).
  2. Membaca tombol fisik `GPIO 18` (monitoring ON/OFF) dan `GPIO 19` (kalibrasi `90°`).
  3. Membaca register AS5600 (`STATUS_REG` & `RAW_ANGLE_REG`) setiap `100 ms` (`10 Hz`).
  4. Mengeksekusi perintah terapi dari `cmdQueue` (dikirim Core 0 atau HTTP lokal).
  5. Menjalankan `updateMotorControlTask()` (safety guard, timer, dwell, PWM DRV8833).
  6. Menyinkronkan `SharedDeviceSnapshot` yang dilindungi mutex/critical section.
  7. Memperbarui layar OLED setiap `200 ms` (`5 Hz`).
- **Core 0 (`mqttNetworkTask`, stack `10240`, prioritas `1`):**
  1. Menjalankan `handleWiFiTask()` (mode `WIFI_AP_STA`, cooldown retry `15 s`, timeout percobaan `20 s`).
  2. Menjalankan `handleNtpTask()` (`pool.ntp.org`, `time.nist.gov`, `time.google.com`) untuk validasi masa berlaku sertifikat TLS.
  3. Menjalankan `handleMqttTaskCore0()` (backoff `3 s`–`30 s`, LWT *retained* pada `knee-cpm/status`, publish telemetri `4 Hz` saat monitoring aktif dan sudut valid, publish ACK segera, dan subscribe `knee-cpm/command` QoS 1).

---

## Dua Jalur Komunikasi

### 1. Jalur Cloud (Remote Monitoring & Control)
- Digunakan oleh website HTTPS publik (Cloudflare Pages).
- **Telemetri/Status/ACK:** ESP32 → EMQX Cloud TLS `:8883` → Browser WSS `:8084/mqtt` menggunakan akun **`knee_dashboard`** yang dibatasi **SUBSCRIBE-only**.
- **Perintah:** Browser → `POST /api/command` (dilindungi **Cloudflare Access**) → EMQX Cloud REST API `/publish` (Basic Auth server-side) → `knee-cpm/command` → ESP32.
- Browser **tidak pernah** memegang `EMQX_APP_SECRET` dan **tidak boleh** *publish* langsung ke broker.

### 2. Jalur Lokal HTTP SoftAP (`192.168.4.1`)
- Aktif secara paralel di ESP32 (`WIFI_AP_STA`), berguna untuk pengujian bench tanpa internet atau fallback saat router STA tidak tersedia.
- Menyediakan dashboard HTML internal tertanam (`GET /`) serta endpoint JSON (`GET /data`, `POST /toggle`, `POST /calibrate`, `POST /command`).
- **Keterbatasan Mixed Content:** Website HTTPS publik **sengaja tidak** mengakses `http://192.168.4.1` secara langsung karena browser memblokir permintaan HTTP tidak terenkripsi dari origin HTTPS. Jalur lokal digunakan melalui halaman Web HMI yang dibuka secara HTTP lokal atau langsung dari dashboard `http://192.168.4.1`.

---

## Arsitektur Web HMI

- **Static SPA** tanpa build step framework: `index.html`, `css/style.css`, `js/i18n.js`, `js/app.js`.
- **Hash routing:** `#/home`, `#/how-it-works`, `#/monitoring`, `#/about`.
- **Audience mode:** `Mode Umum` (*public*) dan `Mode Teknis` (*technical*), disimpan di `localStorage`.
- **Bilingual:** Bahasa Indonesia (`id`, default) dan English (`en`), disimpan di `localStorage`.
- **Penyimpanan lokal:** Riwayat sesi non-PII disimpan di `localStorage` (`knee_cpm_session_history`, maks. `40` entri). Arsip telemetri CSV dikumpulkan di memori hanya saat Mode Perangkat menerima data nyata.
