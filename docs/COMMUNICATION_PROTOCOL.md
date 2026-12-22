# Communication Protocol — Knee-CPM Monitor

Dokumen ini menjelaskan kontrak komunikasi aktual antara **ESP32 (`pkeloroo.ino`)**, **EMQX Cloud Serverless**, **Cloudflare Pages Function (`functions/api/command.js`)**, dan **Web HMI (`js/app.js`)**.

---

## Diagram Alur Komunikasi MQTT & HTTP API

```mermaid
sequenceDiagram
  autonumber
  participant HMI as Web HMI (Browser)
  participant CF as Cloudflare Function (/api/command)
  participant EMQX as EMQX Cloud (REST / TLS / WSS)
  participant ESP as ESP32 DevKit V1

  Note over ESP,EMQX: Koneksi awal (setelah Wi-Fi STA + NTP sinkron)
  ESP->>EMQX: CONNECT TLS :8883 (LWT retained OFFLINE -> knee-cpm/status)
  ESP->>EMQX: SUBSCRIBE knee-cpm/command (QoS 1)
  ESP->>EMQX: PUBLISH knee-cpm/status (retained=true)
  HMI->>EMQX: CONNECT WSS :8084/mqtt (knee_dashboard, SUBSCRIBE-only)
  HMI->>EMQX: SUBSCRIBE telemetry, status, ack

  Note over ESP,HMI: Telemetri berkala saat monitoring aktif & sudut valid
  ESP->>EMQX: PUBLISH knee-cpm/telemetry (4 Hz, retained=false)
  EMQX->>HMI: Forward telemetry JSON

  Note over HMI,ESP: Pengiriman perintah terproteksi Cloudflare Access
  HMI->>CF: POST /api/command (JSON command)
  CF->>CF: Validasi mode & batas parameter
  CF->>EMQX: POST /publish (Basic Auth, QoS 1, retain=false)
  EMQX->>ESP: Deliver knee-cpm/command
  ESP->>ESP: Parse JSON -> Antre ke Core 1 -> Safety Guard Check
  ESP->>EMQX: PUBLISH knee-cpm/ack (accepted / rejected / error)
  EMQX->>HMI: Forward ACK JSON
  ESP->>EMQX: PUBLISH knee-cpm/status (retained=true, jika state berubah)
```

---

## 1. Topik MQTT & Hak Akses (ACL)

Broker host: `y0a61260.ala.asia-southeast1.emqxsl.com` (`TLS 8883` untuk ESP32, `WSS 8084/mqtt` untuk browser).

| Topik | Arah | Retained | QoS | Keterangan |
| :--- | :--- | :---: | :---: | :--- |
| `knee-cpm/telemetry` | ESP32 → Broker → HMI | `false` | `0` | Sudut aktual & progres terapi (~4 Hz saat `monitoring=true` & sudut valid) |
| `knee-cpm/status` | ESP32 → Broker → HMI | `true` | `0` / LWT `1` | Status perangkat, sensor, magnet, motor, terapi, serta LWT `OFFLINE` |
| `knee-cpm/command` | Cloudflare Function → Broker → ESP32 | `false` | `1` | Perintah kendali motor & terapi (JSON) |
| `knee-cpm/ack` | ESP32 → Broker → HMI | `false` | `0` | Konfirmasi `accepted`, `rejected`, atau `error` dari ESP32 |

### Kebijakan ACL EMQX Cloud
- **`knee_dashboard` (Browser WSS):** **ALLOW SUBSCRIBE** pada `knee-cpm/telemetry`, `knee-cpm/status`, `knee-cpm/ack`. **DENY PUBLISH** ke `knee-cpm/command`.
- **`knee_esp32` (ESP32 TLS):** **ALLOW PUBLISH** `telemetry`/`status`/`ack`, **ALLOW SUBSCRIBE** `command`.
- **API Key (`EMQX_APP_ID` / `EMQX_APP_SECRET`):** Hanya berada pada environment *server-side* Cloudflare Pages (`functions/api/command.js`).

---

## 2. Kontrak Perintah (`POST /api/command`, `knee-cpm/command`, `POST /command`)

Seluruh nilai sudut pada payload API dan firmware menggunakan **sudut hardware `90°–180°`** (`90°` lurus, `180°` fleksi penuh).

### Perintah Kontrol Sederhana
```json
{ "command": "PAUSE" }
{ "command": "RESUME" }
{ "command": "STOP" }
{ "command": "RESET_POSITION" }
```

### `START` — Tab 1: Siklus CPM Otomatis (`mode: "cpm"`)
```json
{
  "command": "START",
  "mode": "cpm",
  "min_angle": 90,
  "max_angle": 150,
  "cycles": 10,
  "speed_pct": 100,
  "flexion_pause_sec": 0,
  "extension_pause_sec": 0,
  "duration_sec": 0
}
```
Batas validasi: `min_angle` & `max_angle` bulat `90–180` (`min < max`), `cycles` bulat `1–500`, `speed_pct` bulat `60–100` (default `100`), `flexion_pause_sec` & `extension_pause_sec` bulat `0–30` (default `0`), `duration_sec` bulat `0–3600` (default `0`).

### `START` — Tab 2: Target Tunggal (`mode: "manual"`)
```json
{
  "command": "START",
  "mode": "manual",
  "target_angle": 120,
  "speed_pct": 100
}
```
Batas validasi: `target_angle` bulat `90–180`, `speed_pct` bulat `60–100` (default `100`).

### `START` — Tab 3: Soft Flexing (`mode: "soft_flex"`)
```json
{
  "command": "START",
  "mode": "soft_flex",
  "start_angle": 180,
  "end_angle": 90,
  "step_angle": 10,
  "pause_sec": 3,
  "speed_pct": 100
}
```
Batas validasi: `start_angle` & `end_angle` bulat `90–180` (`start_angle != end_angle`), `step_angle` bulat `1–90`, `pause_sec` bulat `0–60` (default `0`), `speed_pct` bulat `60–100` (default `100`).

---

## 3. Payload Respons & Telemetri

### `knee-cpm/ack` (contoh)
```json
{
  "command": "START",
  "status": "accepted",
  "motor_state": "MOVING_REVERSE",
  "therapy_status": "RUNNING",
  "target_angle": 150.0,
  "message": "Sesi terapi CPM otomatis dimulai"
}
```

### `knee-cpm/telemetry` (contoh)
```json
{
  "angle": 124.5,
  "angle_valid": true,
  "calibrated": true,
  "monitoring": true,
  "motor_state": "MOVING_REVERSE",
  "target_angle": 150.0,
  "device_status": "NORMAL",
  "sensor_status": "CONNECTED",
  "magnet_status": "OK",
  "magnet_too_weak": false,
  "duration": 18,
  "therapy_mode": "cpm",
  "therapy_status": "RUNNING",
  "direction": "FLEXION",
  "min_angle": 90,
  "max_angle": 150,
  "completed_cycles": 1,
  "target_cycles": 10,
  "start_angle": 90,
  "end_angle": 180,
  "step_angle": 10,
  "pause_sec": 0,
  "completed_steps": 0,
  "total_steps": 0,
  "speed_pct": 100,
  "elapsed_sec": 12,
  "remaining_sec": 0
}
```

### `knee-cpm/status` (retained)
Berisi seluruh metadata status perangkat di atas ditambah `sensor_connected`, `magnet_detected`, `magnet_too_weak`, `magnet_too_strong`, `flexion_pause_sec`, `extension_pause_sec`, dan `message`. Saat koneksi terputus tak terduga, broker mempublikasikan payload **LWT** dengan `device_status: "OFFLINE"`, `motor_state: "OFFLINE"`, dan `therapy_status: "OFFLINE"`.

---

## 4. Endpoint Cloudflare Pages Function (`functions/api/command.js`)

- **Method:** `POST` saja (method lain → HTTP `405`).
- **Timeout upstream EMQX REST API:** `8000 ms` (timeout → HTTP `504`).
- **Error validasi:** HTTP `400` dengan `{ "ok": false, "error": "..." }`.
- **Sukses publish:** HTTP `200` dengan `{ "ok": true, "topic": "knee-cpm/command", "command": "...", "message": "..." }`.
- *Catatan:* Respons HTTP `200` hanya menandakan broker menerima *publish*; status `ACCEPTED` di Web HMI menunggu konfirmasi aktual dari ESP32 melalui topik `knee-cpm/ack`.

---

## 5. Endpoint HTTP SoftAP Lokal ESP32 (`http://192.168.4.1`)

| Endpoint | Method | Fungsi |
| :--- | :---: | :--- |
| `/` | `GET` | Dashboard HTML lokal tertanam di ESP32 |
| `/data` | `GET` | Snapshot JSON sensor, sudut, motor, terapi, `mqtt_connected`, `sta_connected` |
| `/toggle` | `POST` | Toggle status `monitoring` (mematikan monitoring sekaligus menghentikan motor) |
| `/calibrate` | `POST` | Kalibrasi referensi lurus `90°` ke NVS (`success`, `ref_angle`, `zero_raw`) |
| `/command` | `POST` | Eksekusi JSON perintah yang sama dengan `knee-cpm/command` (`200` accepted / `400` invalid / `409` rejected safety) |
