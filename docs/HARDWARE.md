# Hardware Documentation — Knee-CPM Monitor

Dokumentasi ini disusun berdasarkan definisi pin, alamat I²C, dan parameter perangkat keras aktual pada [`firmware/pkeloroo/pkeloroo.ino`](../firmware/pkeloroo/pkeloroo.ino).

---

## Daftar Komponen

| Komponen | Fungsi | Antarmuka / Alamat | Status Integrasi |
| :--- | :--- | :--- | :--- |
| **ESP32 DevKit V1** | Mikrokontroler dual-core (kontrol motor, sensor, Wi-Fi/MQTT, SoftAP) | FQBN `esp32:esp32:esp32doit-devkit-v1` | `Implemented` · `Hardware Tested` |
| **AS5600** | Sensor sudut magnetik 12-bit (`4096` counts/rev) | I²C `0x36` (`400 kHz`, timeout `20 ms`) | `Implemented` · `Hardware Tested` |
| **OLED SSD1306 (128×64)** | Display status lokal (sudut, MQTT, magnet, monitoring) | I²C `0x3C` (non-fatal jika tidak terpasang) | `Implemented` · `Hardware Tested` |
| **Push Button ON/OFF** | Toggle monitoring lokal & penghentian aman motor tanpa MQTT | Digital `INPUT_PULLUP` | `Implemented` · `Hardware Tested` |
| **Push Button Calibrate** | Set referensi lurus `90°` ke NVS | Digital `INPUT_PULLUP` | `Implemented` · `Hardware Tested` |
| **Driver Motor DRV8833** | Driver H-bridge dual-channel untuk Motor DC | PWM LEDC `20 kHz`, 8-bit (`IN1`, `IN2`, `SLEEP`) | `Implemented` · `Compile Verified` · `Hardware Tested` |
| **Motor DC Gearhead TT** | Aktuator gerak mekanisme *lead-screw* CPM (3–6 VDC, rasio 1:48, 200 RPM @ 6 V, torsi 0,15–0,60 N·m) | Terhubung ke output DRV8833 ([Datasheet PDF](Hardware/datasheet_motor_tt_adafruit_3777.pdf)) | `Implemented` · `Hardware Tested` |
| **Baterai Li-ion Samsung `EB-BG530CBE`** | Catu daya khusus driver motor DRV8833 (3,7 V nominal / 4,2 V penuh, 2000 mAh) | Langsung ke pin `VCC` & `GND` DRV8833 (common GND dengan ESP32) | `Implemented` · `Hardware Tested` |
| **Catu Daya USB Type-C 5 V** | Catu daya terpisah mikrokontroler ESP32 DevKit V1 | Port USB Type-C ESP32 (mencegah reset/brownout saat motor start) | `Implemented` · `Hardware Tested` |

---

## Skematik Rangkaian Lengkap & Pengukuran Dimensi Prototipe

### Skematik Rangkaian (ESP32, AS5600, OLED, DRV8833, Motor DC & Catu Daya Terpisah)

![Skematik Rangkaian Lengkap Knee-CPM Monitor](Documentation/skematik_rangkaian_cirkit.jpg)

### Pengukuran Dimensi Fisik Prototipe (mm)

![Pengukuran Dimensi Perakitan Fisik Prototipe](Documentation/pengukuran_dimensi_prototipe.jpg)

- **Panjang lengan atas (paha):** `220 mm` · **Tinggi dudukan kiri:** `105 mm` · **Tinggi tengah pipa atas:** `150 mm`
- **Tinggi sumbu engsel / sensor AS5600:** `130 mm`
- **Jarak pangkal kiri ke awal rumah aktuator:** `270 mm` · **Panjang ruang langkah aktuator:** `150 mm` · **Panjang total rumah aktuator + motor:** `170 mm`
- **Alas papan triplek:** `400 × 600 × 5 mm`

### Desain CAD Komponen Cetak 3D & Konsep Pengembangan

- **CAD Prototipe (Fusion 360 & STL):** [`docs/Design/`](Design/) — dimensi *hinge joint* ([`Dimension_ hinge joint.png`](Design/Dimension_%20hinge%20joint.png)) dan aktuator *lead-screw* ([`dimension_actuator.png`](Design/dimension_actuator.png)).
- **Model CAD Konseptual Full-Scale (AI-Generated Conceptual CAD):** Visualisasi pengembangan jangka panjang ([gambar panel](Design/conceptual-full-scale/konsep_cad_ai_full_scale.png) · [file STL](Design/conceptual-full-scale/knee_rehabilitation_system.main_design.stl)) — bersifat ilustrasi ide pengembangan, bukan prototipe fisik.

---

## Bill of Materials (BOM)

File spreadsheet asli tersedia di [`docs/Hardware/BOM.ods`](Hardware/BOM.ods).

| No. | Komponen | Spesifikasi Singkat | Jumlah | Estimasi Biaya (Rp) |
| :-: | :--- | :--- | :-: | --: |
| 1 | ESP32 DevKit V1 | Dual-core 240 MHz, Wi-Fi, 30-pin | 1 | 65.000 |
| 2 | Sensor Sudut AS5600 | Magnetik 12-bit + magnet diametral | 1 | 35.000 |
| 3 | OLED SSD1306 0,96" | 128×64, antarmuka I²C (`0x3C`) | 1 | 28.000 |
| 4 | Driver Motor DRV8833 | Dual H-bridge, PWM 20 kHz | 1 | 18.000 |
| 5 | Motor DC Gearhead TT | 3–6 VDC, rasio 1:48, 200 RPM | 1 | 15.000 |
| 6 | Baterai Li-ion Samsung | `EB-BG530CBE`, 3,7 V / 4,2 V, 2000 mAh | 1 | 25.000 |
| 7 | Komponen Cetak 3D (PLA) | Engsel lutut + aktuator *lead-screw* | 1 set | 20.000 |
| 8 | Pipa PVC & Papan Triplek | Rangka lengan + alas 400×600×5 mm | 1 set | 15.000 |
| 9 | Perfboard, Tombol & Kabel | 2× *push button*, kabel *jumper*, header | 1 set | 8.500 |
| | **Total Biaya Terdaftar** | | | **229.500** |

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

## Catatan Kalibrasi & Perawatan Hardware

1. **Arah putaran sensor (`ANGLE_DIRECTION = 1`):** Pastikan saat perakitan ulang engsel, gerakan fleksi (`90° → 180°`) tetap menaikkan pembacaan sudut.
2. **Arah gerak motor (`INCREASE_USES_REVERSE = true`):** Pertahankan polaritas kabel Motor DC agar konsisten dengan pembacaan sensor AS5600.
3. **Rentang duty cycle PWM (`60%–100%`):** Default aman `100%`; sesuaikan bila beban mekanik berubah.
4. **Catu daya motor & ground bersama:** Gunakan suplai eksternal Motor DC DRV8833 yang stabil dan ground bersama dengan ESP32 untuk mencegah *brownout*.
5. **Pemasangan magnet diametral AS5600:** Pastikan jarak celah udara optimal agar tidak memicu `MH=1` atau terlalu sering `ML=1`.
