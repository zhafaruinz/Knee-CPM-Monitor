# Development Status — Knee-CPM Monitor

**Status Keseluruhan: Proyek Selesai & Siap Diimplementasikan** *(per konfirmasi tim proyek, 22 Desember 2026)*

Seluruh subsistem utama—perangkat keras, firmware dual-core ESP32, integrasi EMQX Cloud MQTT TLS/WSS, Web HMI, dan Cloudflare Pages + Cloudflare Access—telah selesai diimplementasikan dan diverifikasi untuk kebutuhan demonstrasi akademik serta implementasi prototipe.

**Legenda Penanda:**
- `Implemented` — kode/perangkat sudah tersedia lengkap di repository.
- `Compile Verified` — firmware lulus kompilasi `arduino-cli` tanpa error.
- `Mock Tested` — alur telah diuji menggunakan mock server / skrip verifikasi / browser QA.
- `Hardware Tested` — dikonfirmasi lulus pengujian fisik oleh tim proyek (ESP32 + AS5600 + Motor DC DRV8833 & EMQX Cloud).

---

## 1. Perangkat Keras

| Item | Status | Catatan |
| :--- | :--- | :--- |
| ESP32 DevKit V1 + AS5600 + OLED SSD1306 + tombol fisik (GPIO 18/19) | `Implemented` · `Hardware Tested` | Akuisisi sudut I²C, tampilan lokal, tombol ON/OFF & kalibrasi `90°` berjalan baik |
| Motor DC + Driver DRV8833 (GPIO 25/26/27) | `Implemented` · `Hardware Tested` | Menggantikan rencana awal SG90; lulus uji gerak & kontrol *closed-loop* pada hardware |
| Rangka mekanik CPM & kopling sensor AS5600 | `Implemented` · `Hardware Tested` | Terintegrasi untuk demonstrasi dan implementasi prototipe |

---

## 2. Firmware ESP32 (`firmware/pkeloroo/pkeloroo.ino`)

| Fitur | Status |
| :--- | :--- |
| Pembacaan AS5600 (10 Hz) & pemisahan status `I2C`/`MD`/`ML`/`MH` | `Implemented` · `Compile Verified` · `Hardware Tested` |
| Kalibrasi referensi lurus `90°` ke NVS (`knee_cpm`) | `Implemented` · `Compile Verified` · `Hardware Tested` |
| Wi-Fi AP+STA event state machine & NTP UTC+7 | `Implemented` · `Compile Verified` · `Hardware Tested` |
| EMQX Cloud MQTT TLS (`8883`, DigiCert Root CA, LWT `OFFLINE`) | `Implemented` · `Compile Verified` · `Hardware Tested` |
| Arsitektur dual-core FreeRTOS (Core 1 kontrol, Core 0 jaringan) | `Implemented` · `Compile Verified` · `Hardware Tested` |
| Kontrol motor DRV8833 *closed-loop* (`20 kHz`, timeout `7000 ms`, guard `89°–181°`) | `Implemented` · `Compile Verified` · `Hardware Tested` |
| Tab 1 `cpm`, Tab 2 `manual`, Tab 3 `soft_flex`, `RESET_POSITION`, `PAUSE`/`RESUME`/`STOP` | `Implemented` · `Compile Verified` · `Mock Tested` · `Hardware Tested` |

---

## 3. Web HMI & Cloudflare API

| Fitur | Status |
| :--- | :--- |
| Halaman `#/home`, `#/how-it-works`, `#/monitoring`, `#/about` (*Clinical Lab Hybrid*) | `Implemented` · `Mock Tested` |
| Bilingual ID/EN (`900` kunci/bahasa) & dual-audience (`Mode Umum` / `Mode Teknis`) | `Implemented` · `Mock Tested` |
| Mode Simulasi lokal (`0°–90°` klinis) | `Implemented` · `Mock Tested` |
| Goniometer SVG anatomi tampak samping & grafik canvas real-time | `Implemented` · `Mock Tested` |
| Tab 1 CPM, Tab 2 Target Tunggal, Tab 3 Soft Flexing, dan `RESET 90°` | `Implemented` · `Mock Tested` · `Hardware Tested` |
| Riwayat sesi non-PII (`localStorage`) & Export/Import CSV | `Implemented` |
| Cloudflare Pages Function `POST /api/command` & validasi kontrak | `Implemented` · `Mock Tested` · `Hardware Tested` (aktif di produksi) |
| Perlindungan Cloudflare Access & ACL `knee_dashboard` *subscribe-only* | `Implemented` (aktif di produksi) |

---

## 4. Catatan Teknis & Batas Klinis

- **Konvensi sudut:** Firmware, API, Tab 2 Target Tunggal, dan Tab 3 Soft Flexing memakai sudut hardware **`90°–180°`** (`90°` lurus = `0°` klinis, `180°` fleksi penuh = `90°` klinis). Input Tab 1 CPM dan Mode Simulasi menampilkan sudut klinis **`0°–90°`** yang dikonversi otomatis ke `90°–180°` HW saat dikirim ke firmware/API.
- **Batasan HTTP SoftAP lokal:** Situs HTTPS publik sengaja tidak memanggil `http://192.168.4.1` secara langsung karena kebijakan *Mixed Content* browser; akses jarak jauh menggunakan jalur **EMQX Cloud MQTT + `/api/command`**.
- **Batas penggunaan klinis:** Prototipe ini merupakan **sistem akademik / demonstrator rekayasa** dan **belum divalidasi secara klinis** untuk diagnosis atau terapi medis pasien.
