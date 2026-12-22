# Hardware Documentation — Knee-CPM Monitor

Dokumentasi ini disusun berdasarkan definisi pin, alamat I²C, dan parameter perangkat keras aktual pada [`firmware/pkeloroo/pkeloroo.ino`](../firmware/pkeloroo/pkeloroo.ino).

---

## Daftar Komponen

| Komponen | Fungsi | Antarmuka / Alamat | Status Integrasi |
| :--- | :--- | :--- | :--- |
| **ESP32 DevKit V1** | Mikrokontroler dual-core (kontrol motor, sensor, Wi-Fi/MQTT, SoftAP) | FQBN `esp32:esp32:esp32doit-devkit-v1` | `Implemented` · `Hardware Tested` (bench awal) |
| **AS5600** | Sensor sudut magnetik 12-bit (`4096` counts/rev) | I²C `0x36` (`400 kHz`, timeout `20 ms`) | `Implemented` · `Hardware Tested` (bench awal) |
| **OLED SSD1306 (128×64)** | Display status lokal (sudut, MQTT, magnet, monitoring) | I²C `0x3C` (non-fatal jika tidak terpasang) | `Implemented` · `Hardware Tested` (bench awal) |
| **Push Button ON/OFF** | Toggle monitoring lokal & penghentian aman motor tanpa MQTT | Digital `INPUT_PULLUP` | `Implemented` |
| **Push Button Calibrate** | Set referensi lurus `90°` ke NVS | Digital `INPUT_PULLUP` | `Implemented` |
| **Driver Motor DRV8833** | Driver H-bridge dual-channel untuk Motor DC | PWM LEDC `20 kHz`, 8-bit (`IN1`, `IN2`, `SLEEP`) | `Implemented` · `Compile Verified` · `Not Yet Validated` (fisik terbaru) |
| **Motor DC** | Aktuator gerak mekanisme CPM (menggantikan rencana awal SG90) | Terhubung ke output DRV8833 | `Not Yet Validated` (karakterisasi mekanik & suplai motor) |

> **Catatan spesifikasi:** Tidak ada spesifikasi tegangan suplai motor, rasio gearbox, atau torsi yang dicantumkan di sini karena tidak didefinisikan dalam source code — lengkapi setelah karakterisasi fisik. Diagram wiring tahap pemantauan awal juga ditampilkan pada [`poster/Poster akademik ROGO.png`](../poster/Poster%20akademik%20ROGO.png).

---

## Pin Mapping (ESP32 DevKit V1)

| Konstanta Firmware | GPIO ESP32 | Terhubung Ke | Konfigurasi |
| :--- | :---: | :--- | :--- |
| `SDA_PIN` | `21` | AS5600 `SDA` & OLED SSD1306 `SDA` | I²C Data (`400 kHz`) |
| `SCL_PIN` | `22` | AS5600 `SCL` & OLED SSD1306 `SCL` | I²C Clock (`400 kHz`) |
| `BUTTON_ONOFF` | `18` | Push Button ON/OFF (ke GND) | `INPUT_PULLUP` (aktif LOW) |
| `BUTTON_CAL` | `19` | Push Button Kalibrasi `90°` (ke GND) | `INPUT_PULLUP` (aktif LOW) |
| `MOTOR_IN1` | `25` | DRV8833 `IN1` | PWM LEDC 20 kHz, 8-bit |
| `MOTOR_IN2` | `26` | DRV8833 `IN2` | PWM LEDC 20 kHz, 8-bit |
| `MOTOR_SLEEP` | `27` | DRV8833 `nSLEEP` | Output digital (`LOW` = sleep/safe saat boot/stop) |

---

## Diagram Wiring Logis

```mermaid
flowchart LR
  subgraph ESP["ESP32 DevKit V1"]
    G21["GPIO 21 (SDA)"]
    G22["GPIO 22 (SCL)"]
    G18["GPIO 18 (INPUT_PULLUP)"]
    G19["GPIO 19 (INPUT_PULLUP)"]
    G25["GPIO 25 (PWM IN1)"]
    G26["GPIO 26 (PWM IN2)"]
    G27["GPIO 27 (nSLEEP)"]
  end

  subgraph I2C["Bus I2C (400 kHz)"]
    AS["AS5600 (0x36)"]
    OL["OLED SSD1306 (0x3C)"]
  end

  subgraph CTRL["Tombol Fisik"]
    B1["ON/OFF / Stop Lokal"]
    B2["Kalibrasi 90° Lurus"]
  end

  subgraph ACT["Aktuator"]
    DR["DRV8833 Motor Driver"]
    MD["Motor DC"]
  end

  G21 --- AS
  G22 --- AS
  G21 --- OL
  G22 --- OL
  G18 --- B1 --- GND1["GND"]
  G19 --- B2 --- GND2["GND"]
  G25 --> DR
  G26 --> DR
  G27 --> DR
  DR --> MD
```

---

## Register & Bit Status AS5600 yang Digunakan

Berdasarkan datasheet AS5600 dan konstanta pada `pkeloroo.ino`:

| Konstanta | Alamat / Mask | Keterangan |
| :--- | :---: | :--- |
| `AS5600_ADDR` | `0x36` | Alamat I²C 7-bit AS5600 |
| `STATUS_REG` | `0x0B` | Register status magnet |
| `RAW_ANGLE_REG` | `0x0C` | Register sudut mentah 12-bit (`0–4095`) |
| `MAGNET_DETECTED_MASK` (`MD`) | `0x20` | Bit 5: magnet terdeteksi |
| `MAGNET_TOO_WEAK_MASK` (`ML`) | `0x10` | Bit 4: AGC gain maksimum (peringatan kualitas, **tidak** otomatis memblokir jika `MD=1` dan `RAW_ANGLE` valid) |
| `MAGNET_TOO_STRONG_MASK` (`MH`) | `0x08` | Bit 3: AGC gain minimum (saturasi — memicu **safety stop**) |

---

## Hal yang Masih Memerlukan Validasi Fisik

1. **Arah putaran sensor (`ANGLE_DIRECTION = 1`):** Harus diuji pada engsel fisik agar gerakan fleksi (`90° → 180°`) menaikkan pembacaan sudut.
2. **Arah gerak motor (`INCREASE_USES_REVERSE = true`):** Harus diverifikasi dengan polaritas kabel Motor DC aktual tanpa beban terlebih dahulu.
3. **Rentang duty cycle PWM minimum (`60%–100%`):** Nilai `MOTOR_SPEED_MIN_PCT = 60` perlu diverifikasi apakah cukup untuk mengatasi gesekan awal (*stiction*) mekanisme fisik.
4. **Catu daya motor & ground bersama:** Pastikan suplai eksternal Motor DC DRV8833 terisolasi/stabil terhadap brownout ESP32.
5. **Pemasangan magnet diametral AS5600:** Pastikan jarak celah udara optimal agar tidak memicu `MH=1` atau terlalu sering `ML=1`.
