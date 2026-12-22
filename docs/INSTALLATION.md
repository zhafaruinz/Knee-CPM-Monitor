# Installation & Setup Guide — Knee-CPM Monitor

Panduan persiapan environment lokal, konfigurasi kredensial, kompilasi firmware ESP32, serta menjalankan Web HMI dan Cloudflare Pages Functions.

---

## Prasyarat

### Untuk Firmware ESP32
- **Arduino IDE 2.x** atau **`arduino-cli`**
- Board package: **`esp32:esp32`** (target FQBN: `esp32:esp32:esp32doit-devkit-v1`)
- Library Arduino yang di-*include* di `firmware/pkeloroo/pkeloroo.ino`:
  - `Adafruit GFX Library` (`Adafruit_GFX.h`)
  - `Adafruit SSD1306` (`Adafruit_SSD1306.h`)
  - `PubSubClient` (`PubSubClient.h`)
  - `ArduinoJson` (`ArduinoJson.h`)
  - Library bawaan ESP32 core: `Wire`, `WiFi`, `WiFiClientSecure`, `WebServer`, `Preferences`, `time`, FreeRTOS

### Untuk Web HMI & Cloudflare Pages
- **Node.js & npm** (untuk `npx wrangler pages dev .` dan syntax check `node --check`)
- Browser modern (Chrome, Edge, atau Firefox)
- Koneksi internet bila memuat `MQTT.js` CDN (`unpkg.com/mqtt@5.16.1`), font Google Fonts, atau EMQX Cloud WSS.

---

## 1. Konfigurasi Firmware ESP32

1. Salin template kredensial lokal:
   ```powershell
   Copy-Item "firmware\pkeloroo\secrets.example.h" "firmware\pkeloroo\secrets.h"
   ```
2. Buka `firmware/pkeloroo/secrets.h` dan isi:
   - `WIFI_STA_SSID` & `WIFI_STA_PASSWORD` — jaringan Wi-Fi/hotspot dengan akses internet menuju EMQX Cloud.
   - `WIFI_AP_SSID` & `WIFI_AP_PASSWORD` — SoftAP lokal (WPA2 minimal 8 karakter, atau `""` untuk open AP).
   - `EMQX_USERNAME` & `EMQX_PASSWORD` — akun MQTT ESP32 (contoh: `knee_esp32`).
3. Pastikan file `firmware/pkeloroo/secrets.h` **tetap berada di `.gitignore`**.

### Verifikasi Kompilasi Firmware (Tanpa Flash)
```powershell
arduino-cli compile --fqbn esp32:esp32:esp32doit-devkit-v1 "firmware\pkeloroo" --warnings all
```
*(Gunakan tombol Upload pada Arduino IDE atau `arduino-cli upload` hanya ketika perangkat keras sudah siap diuji dengan pengawasan langsung.)*

---

## 2. Konfigurasi EMQX Cloud Serverless

1. Buat dua akun autentikasi MQTT:
   - **`knee_esp32`** — untuk perangkat ESP32: izin `PUBLISH` pada `knee-cpm/telemetry`, `knee-cpm/status`, `knee-cpm/ack` dan `SUBSCRIBE` pada `knee-cpm/command`.
   - **`knee_dashboard`** — untuk Web HMI browser: **SUBSCRIBE-only** pada `knee-cpm/telemetry`, `knee-cpm/status`, `knee-cpm/ack` (**DENY PUBLISH** ke `knee-cpm/command`).
2. Buat **API Key** (`App ID` dan `App Secret`) di EMQX Cloud Serverless untuk `POST /api/command`.
3. Periksa kesesuaian `MQTT_BROKER_HOST` di `firmware/pkeloroo/pkeloroo.ino` serta `host` di `js/mqtt-config.example.js` apabila menggunakan deployment broker baru.

---

## 3. Konfigurasi Web HMI & Wrangler Lokal

1. Salin template konfigurasi MQTT viewer:
   ```powershell
   Copy-Item "js\mqtt-config.example.js" "js\mqtt-config.local.js"
   ```
   Isi nilai `password` khusus untuk akun **SUBSCRIBE-only `knee_dashboard`**. Jangan pernah memasukkan `EMQX_APP_SECRET` ke file ini.

2. Salin template secret server-side untuk pengujian lokal Wrangler:
   ```powershell
   Copy-Item ".dev.vars.example" ".dev.vars"
   ```
   Isi:
   - `EMQX_API_BASE` — contoh: `https://<deployment-id>.emqxsl.com:8443/api/v5`
   - `EMQX_APP_ID`
   - `EMQX_APP_SECRET`

3. Jalankan server pengembangan lokal (static HMI + `/api/command`):
   ```bash
   npx wrangler pages dev .
   ```

4. Untuk membuka Mode Simulasi atau menguji HTTP SoftAP lokal (`http://192.168.4.1`) tanpa Wrangler:
   ```bash
   python -m http.server 8000
   ```
   Lalu buka `http://localhost:8000/#/monitoring`.

---

## 4. Deployment Cloudflare Pages (Manual — Jangan Lakukan Sebelum Audit & Cloudflare Access Aktif)

1. Pada **Cloudflare Pages → Settings → Environment Variables**, simpan sebagai **Encrypted Secrets**:
   - `EMQX_API_BASE`
   - `EMQX_APP_ID`
   - `EMQX_APP_SECRET`
2. **Wajib aktifkan Cloudflare Access (Zero Trust)** pada seluruh aplikasi (`/*`) termasuk `/api/command` agar perintah gerak motor hanya bisa dikirim pengguna terautentikasi.
3. Skrip bantu Windows [`Deploy-Knee-CPM.bat`](../Deploy-Knee-CPM.bat) tersedia untuk deployment manual menggunakan `npx wrangler pages deploy .`:
   - Skrip memindahkan sementara `.dev.vars`, `.env`, `.env.local`, dan `firmware/pkeloroo/secrets.h` ke folder `%TEMP%` selama upload lalu mengembalikannya setelah selesai.
   - Skrip **menyertakan** `js/mqtt-config.local.js` agar *viewer* browser dapat terhubung WSS — oleh karena itu pastikan file tersebut **hanya** berisi kredensial **SUBSCRIBE-only `knee_dashboard`**, dan ingat bahwa nilai client-side tetap dapat dibaca pengguna melalui Developer Tools.
   - **Jangan** mempublikasikan `js/mqtt-config.local.js`, `.dev.vars`, `.env`, atau `secrets.h` ke GitHub.

---

## 5. Urutan Menjalankan dengan Hardware (Ringkas & Aman)

1. Pastikan mekanisme mekanik bebas hambatan dan tombol fisik **GPIO 18** mudah dijangkau.
2. Nyalakan ESP32 dan pantau Serial Monitor (`115200 baud`) untuk memeriksa `AS5600`, `NVS`, `AP IP`, `STA_GOT_IP`, `NTP`, dan `MQTT TLS`.
3. Lakukan uji pembacaan sensor & kalibrasi `90°` terlebih dahulu **tanpa** menyalakan beban motor.
4. Uji polaritas gerak motor (`ANGLE_DIRECTION` & `INCREASE_USES_REVERSE`) secara bertahap dengan pengawasan langsung.
