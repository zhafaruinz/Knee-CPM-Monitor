# Firmware Documentation — ESP32 (`pkeloroo.ino`)

File firmware utama: [`firmware/pkeloroo/pkeloroo.ino`](../firmware/pkeloroo/pkeloroo.ino)  
File sertifikat CA TLS: [`firmware/pkeloroo/emqx_ca.h`](../firmware/pkeloroo/emqx_ca.h)  
Template kredensial: [`firmware/pkeloroo/secrets.example.h`](../firmware/pkeloroo/secrets.example.h)

---

## Konstanta Utama Firmware

| Konstanta | Nilai | Fungsi |
| :--- | :---: | :--- |
| `MIN_ANGLE` / `MAX_ANGLE` | `90.0f` / `180.0f` | Rentang operasional sudut hardware |
| `ANGLE_LIMIT_DEADBAND` | `1.0f` | Batas pengaman luar (`89°–181°`) |
| `ANGLE_DIRECTION` | `1` | Faktor polaritas sudut (`+1` atau `-1` setelah uji fisik) |
| `INCREASE_USES_REVERSE` | `true` | Polaritas DRV8833 saat menambah sudut |
| `MOTOR_TIMEOUT_MS` | `7000UL` | Timeout gerak satu segmen menuju target |
| `MOTOR_TOLERANCE_DEG` | `1.0f` | Toleransi berhenti di target |
| `MOTOR_PWM_FREQ_HZ` / `RES_BITS` | `20000` / `8` | Frekuensi & resolusi PWM LEDC DRV8833 |
| `MOTOR_SPEED_MIN_PCT` / `MAX` | `60` / `100` | Rentang persentase kecepatan motor |
| `CPM_MAX_CYCLES` | `500` | Batas maksimum jumlah siklus mode `cpm` |
| `CPM_MAX_PAUSE_SEC` | `30` | Batas maksimum jeda fleksi/ekstensi `cpm` |
| `CPM_MAX_DURATION_SEC` | `3600` | Batas maksimum timer sesi `cpm` (detik) |
| `SOFT_FLEX_MAX_STEP_DEG` | `90` | Batas langkah sudut `soft_flex` |
| `SOFT_FLEX_MAX_PAUSE_SEC` | `60` | Batas jeda antar tahap `soft_flex` |
| `SENSOR_INTERVAL_MS` | `100` | Perioda baca AS5600 (`10 Hz`) |
| `TELEMETRY_INTERVAL_MS` | `250` | Perioda publish telemetri MQTT (`4 Hz`) |
| `OLED_INTERVAL_MS` | `200` | Perioda pembaruan OLED (`5 Hz`) |
| `MQTT_BUFFER_SIZE` | `1024` | Ukuran maksimum payload JSON MQTT |
| `MQTT_KEEPALIVE_SEC` | `30` | Keepalive MQTT |

---

## Flowchart Kontrol Utama (Core 1 & Core 0)

```mermaid
flowchart TD
  BOOT["Boot / setup()"] --> SAFE["initMotorDriverSafe() — DRV8833 SLEEP LOW"]
  SAFE --> INIT["Serial, I2C (21/22), Buttons (18/19), OLED"]
  INIT --> NVS["loadZeroReferenceFromNvs()"]
  NVS --> NET["setupWiFi() (AP+STA), setupWebServer(), setupMqtt()"]
  NET --> TASK["Buat Antrean & Start mqttNetworkTask (Core 0)"]

  TASK --> LOOP["Core 1: loop() Non-Blocking"]
  LOOP --> WEB["server.handleClient()"]
  WEB --> BTN["Cek Tombol GPIO 18 (ON/OFF) & GPIO 19 (Cal 90°)"]
  BTN --> SENS["updateSensorTask() (~10 Hz)"]
  SENS --> CMD["Proses cmdQueue dari Core 0"]
  CMD --> MOT["updateMotorControlTask()"]
  MOT --> SNAP["syncSharedSnapshot()"]
  SNAP --> DISP["updateOLED() (~5 Hz)"]
  DISP --> LOOP
```

---

## Pembacaan AS5600 & Pemisahan Kualitas Medan Magnet

Pada `updateSensorTask()` dan `isMagnetUsable()`:

- **Gagal I²C (`!sensorConnected`):** Sensor ditandai `I2C ERROR`, sudut tidak valid, motor dihentikan dengan `MOTOR_FAULT_STOP`.
- **Magnet tidak terdeteksi (`MD = 0`):** Sudut tidak valid, motor ditolak/dihentikan.
- **Magnet terlalu kuat (`MH = 1`):** Kondisi saturasi AGC — memicu **safety stop** (`MOTOR_FAULT_STOP`) dan menolak kalibrasi/motor.
- **Magnet terlalu lemah (`ML = 1` dengan `MD = 1` dan `MH = 0`):** Diperlakukan sebagai **peringatan kualitas** (`MAGNET LEMAH`), **bukan** pemutusan sensor, selama `RAW_ANGLE` valid dan terbaca.

---

## Kalibrasi Referensi `90°` & Penyimpanan NVS

- Fungsi `calibrateAt90()` (dipicu tombol fisik **GPIO 19** atau `POST /calibrate`):
  1. Menghentikan motor dan membatalkan sesi terapi yang sedang berjalan/dijeda.
  2. Memvalidasi komunikasi I²C, status magnet (`isMagnetUsable()`), dan pembacaan `RAW_ANGLE`.
  3. Menetapkan `zeroRawRef = rawSample`, `relativeAngle = 90.0°`, `zeroReferenceValid = true`.
  4. Menyimpan ke namespace NVS **`"knee_cpm"`** dengan kunci:
     - `"zero_valid"` (`bool`)
     - `"zero_raw"` (`int`, `0–4095`)
- Saat boot, `loadZeroReferenceFromNvs()` memuat referensi ini kembali.

---

## State Machine Terapi & Motor

### Enum `TherapyMode`
- `THERAPY_MODE_NONE`
- `THERAPY_MODE_MANUAL` — satu target (`90°–180°`).
- `THERAPY_MODE_CPM` — siklus bolak-balik (`min_angle → max_angle → min_angle`), opsional jeda fleksi/ekstensi & timer sesi.
- `THERAPY_MODE_SOFT_FLEX` — satu arah bertahap (`start_angle → ... → end_angle`) dengan `step_angle` dan `pause_sec`, tahap akhir selalu tepat di `end_angle` tanpa melewati batas.

### Enum `TherapyStatus`
`IDLE`, `READY`, `RUNNING`, `PAUSED`, `COMPLETED`, `STOPPED`, `FAULT`

### Enum `TherapyPhase`
`PHASE_NONE`, `PHASE_MANUAL_TARGET`, `PHASE_INIT_TO_MIN`, `PHASE_FLEXION`, `PHASE_DWELL_FLEXION`, `PHASE_EXTENSION`, `PHASE_DWELL_EXTENSION`, `PHASE_SOFT_MOVE`, `PHASE_SOFT_DWELL`, `PHASE_RESET_HOME`

### Perintah `RESET_POSITION`
- `startResetPositionToStraight()` memvalidasi `canRunMotorSafely()`, lalu menggerakkan mekanisme menuju `90.0°` (`PHASE_RESET_HOME`) berbasis feedback AS5600.
- **Tidak** menghapus kalibrasi `zeroRawRef` di NVS dan **tidak** menghapus `completed_cycles` / riwayat sesi.

---

## Pengaman Keselamatan (`canRunMotorSafely` & Runtime Guards)

Sebelum memulai atau melanjutkan motor, seluruh syarat berikut wajib terpenuhi:

1. `monitoring == true` (monitoring aktif).
2. `sensorConnected == true` (I²C AS5600 normal).
3. `magnetDetected == true` (`MD = 1`).
4. `magnetTooStrong == false` (`MH = 0`).
5. `angleValid && angleInitialized && isfinite(relativeAngle)`.
6. `zeroReferenceValid == true` (sudah dikalibrasi `90°` NVS).
7. Sudut aktual berada di dalam batas keselamatan **`89°–181°`**.

Selama bergerak, motor dihentikan otomatis bila terjadi:
- Penekanan tombol fisik **GPIO 18** (`monitoring = false`).
- Perintah `STOP` atau `PAUSE`.
- Gangguan sensor/magnet (`I2C ERROR`, `MD = 0`, `MH = 1`).
- Sudut melewati `89°–181°`.
- Timeout satu segmen gerak melebihi **`7000 ms`** (`MOTOR_TIMEOUT_MS`).
- Tidak pernah ada gerakan motor otomatis saat boot atau setelah reconnect Wi-Fi/MQTT.

---

## Keamanan TLS & Wi-Fi State Machine

- **TLS Verifikasi Penuh:** `secureClient.setCACert(EMQX_ROOT_CA)` memakai **DigiCert Global Root G2** (`emqx_ca.h`, berlaku hingga 15 Januari 2038) — **tanpa `setInsecure()`**.
- **Sinkronisasi Waktu NTP:** Wajib berhasil (`epoch >= 1700000000`) sebelum mencoba koneksi MQTT TLS.
- **Wi-Fi STA Event Handler (`onWiFiEvent`):** `WiFi.setAutoReconnect(false)` sehingga retry STA hanya terjadi dari state `FAILED`/`IDLE` setelah jeda cooldown `15 s` (timeout koneksi/DHCP `20 s`), mencegah error `sta is connecting`. Kode alasan diskoneksi dicetak ke Serial Monitor.
- **LWT (Last Will and Testament):** Retained payload `OFFLINE` ke `knee-cpm/status` (QoS 1) apabila koneksi ESP32 terputus tidak terduga.
