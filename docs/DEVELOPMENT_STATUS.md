# Development Status — Knee-CPM Monitor

Status pengembangan disajikan secara jujur dengan memisahkan fitur yang sudah selesai secara perangkat lunak, sudah terkompilasi, teruji mock, pernah diuji pada bench awal, dan belum divalidasi secara fisik.

**Legenda Penanda:**
- `Implemented` — kode sudah tersedia di repository.
- `Compile Verified` — firmware lulus kompilasi `arduino-cli` tanpa error.
- `Mock Tested` — alur telah diuji menggunakan mock server / skrip verifikasi / browser QA.
- `Hardware Tested` — pernah diuji pada perangkat keras bench awal.
- `Not Yet Validated` — belum diuji/divalidasi pada perangkat keras terbaru atau lingkungan produksi.

---

## 1. Perangkat Keras & Bench Elektronik

| Item | Status | Catatan |
| :--- | :--- | :--- |
| ESP32 DevKit V1 + AS5600 + OLED SSD1306 + tombol fisik | `Hardware Tested` (bench awal) | Pembacaan sudut dasar & tampilan lokal pernah diuji sebelum integrasi firmware terbaru |
| Motor DC + Driver DRV8833 (GPIO 25/26/27) | `Not Yet Validated` | Menggantikan rencana awal SG90; polaritas arah, suplai daya, dan torsi belum dikarakterisasi fisik |
| Rangka mekanik CPM & kopling sensor AS5600 | `Not Yet Validated` | Belum ada foto prototipe mekanik final maupun data uji beban mekanik |

---

## 2. Firmware ESP32 (`firmware/pkeloroo/pkeloroo.ino`)

| Fitur | Status |
| :--- | :--- |
| Pembacaan AS5600 (10 Hz) & pemisahan status `I2C`/`MD`/`ML`/`MH` | `Implemented` · `Compile Verified` |
| Kalibrasi referensi lurus `90°` ke NVS (`knee_cpm`) | `Implemented` · `Compile Verified` |
| Wi-Fi AP+STA event state machine & NTP UTC+7 | `Implemented` · `Compile Verified` |
| EMQX Cloud MQTT TLS (`8883`, DigiCert Root CA, LWT `OFFLINE`) | `Implemented` · `Compile Verified` · `Not Yet Validated` (E2E terbaru) |
| Arsitektur dual-core FreeRTOS (Core 1 kontrol, Core 0 jaringan) | `Implemented` · `Compile Verified` |
| Kontrol motor DRV8833 *closed-loop* (`20 kHz`, timeout `7000 ms`, guard `89°–181°`) | `Implemented` · `Compile Verified` · `Not Yet Validated` (fisik) |
| Tab 1 `cpm`, Tab 2 `manual`, Tab 3 `soft_flex`, `RESET_POSITION`, `PAUSE`/`RESUME`/`STOP` | `Implemented` · `Compile Verified` · `Not Yet Validated` (fisik) |

---

## 3. Web HMI & Cloudflare API

| Fitur | Status |
| :--- | :--- |
| Halaman `#/home`, `#/how-it-works`, `#/monitoring`, `#/about` (*Clinical Lab Hybrid*) | `Implemented` · `Mock Tested` |
| Bilingual ID/EN (`900` kunci/bahasa) & dual-audience (`Mode Umum` / `Mode Teknis`) | `Implemented` · `Mock Tested` |
| Mode Simulasi lokal (`0°–90°` klinis) | `Implemented` · `Mock Tested` |
| Goniometer SVG anatomi tampak samping & grafik canvas real-time | `Implemented` · `Mock Tested` |
| Tab 1 CPM, Tab 2 Target Tunggal, Tab 3 Soft Flexing, dan `RESET 90°` | `Implemented` · `Mock Tested` |
| Riwayat sesi non-PII (`localStorage`) & Export/Import CSV | `Implemented` |
| Cloudflare Pages Function `POST /api/command` & validasi kontrak | `Implemented` · `Mock Tested` · `Not Yet Validated` (live produksi terbaru) |
| Perlindungan Cloudflare Access & ACL `knee_dashboard` *subscribe-only* | `Not Yet Validated` (konfigurasi produksi perlu diaudit sebelum publikasi) |

---

## 4. Catatan Konsistensi Rentang Sudut & Dokumen Lama

- Saat ini seluruh **firmware, API, Tab 2 Target Tunggal, dan Tab 3 Soft Flexing** menggunakan rentang hardware **`90°–180°`** (`90°` lurus = `0°` klinis, `180°` fleksi penuh = `90°` klinis).
- Input **Tab 1 CPM** dan **Mode Simulasi** masih menampilkan sudut klinis **`0°–90°`** (dikonversi ke `90°–180°` HW saat dikirim ke firmware/API). Penyelarasan global label/input antar seluruh mode bila diinginkan dapat dilakukan pada tahap lanjutan.
- Tidak ada persentase progres proyek yang dicantumkan karena tidak ada metrik pengukuran kuantitatif yang valid.
