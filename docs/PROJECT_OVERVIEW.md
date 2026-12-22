# Project Overview — Knee-CPM Monitor

## Latar Belakang

**Continuous Passive Motion (CPM)** adalah mekanisme penggerak pasif untuk membantu menggerakkan sendi lutut secara terkontrol melalui rentang sudut tertentu (*Range of Motion / ROM*). Dalam konteks pembelajaran sistem tertanam (*embedded systems*) dan Instrumentasi Biomedis di Program Studi Teknik Elektro UNS (**Proyek PKE-2 Kelompok 3**), prototipe **Knee-CPM Monitor** dikembangkan untuk mempelajari:

- Akuisisi sudut rotasi tanpa kontak menggunakan sensor magnetik **AS5600**.
- Kalibrasi titik referensi lurus yang persisten di memori non-volatil (**NVS** ESP32).
- Pengendalian posisi *closed-loop* motor DC menggunakan driver **DRV8833** dengan pembatas keselamatan perangkat lunak.
- Arsitektur telemetri & kendali jarak jauh berbasis **MQTT TLS** (EMQX Cloud Serverless) serta **HTTP lokal** (SoftAP ESP32).
- Visualisasi data gerak real-time melalui **Web HMI** bilingual yang dapat digunakan dalam mode simulasi maupun mode perangkat keras.

---

## Tujuan Proyek

1. Membaca sudut gerak sendi lutut secara kontinu (`10 Hz` pada ESP32) dan memantau status kesehatan sensor magnetik (`MD`, `ML`, `MH`).
2. Menyediakan penyimpanan kalibrasi posisi lutut lurus (`90°` hardware / `0°` klinis) di NVS sehingga referensi tidak hilang saat daya dimatikan.
3. Mengimplementasikan kendali posisi motor DC berbasis umpan balik AS5600 dengan tiga mode operasi:
   - **Siklus CPM Otomatis (`cpm`)**
   - **Target Tunggal (`manual`)**
   - **Soft Flexing (`soft_flex`)**
   serta fungsi **Reset Posisi Lurus (`RESET_POSITION`)**.
4. Menyajikan antarmuka web yang ramah untuk pengunjung umum (`Mode Umum`) sekaligus informatif bagi pengembang/penguji (`Mode Teknis`).
5. Memisahkan jalur *monitoring* (browser *subscribe-only*) dan jalur *command* (*server-side* Cloudflare Pages Function dengan perlindungan Cloudflare Access).

---

## Ruang Lingkup & Konvensi Sudut

| Domain | Rentang Nilai | Konversi |
| :--- | :--- | :--- |
| **Hardware / Firmware / API** | `90°` (lutut lurus) – `180°` (fleksi penuh) | `hardware_angle = clinical_angle + 90` |
| **Klinis (HMI Simulasi & Input Tab 1 CPM)** | `0°` (lutut lurus) – `90°` (fleksi penuh) | `clinical_angle = hardware_angle - 90` |
| **Deadband Batas Keselamatan Firmware** | `89°` – `181°` (`ANGLE_LIMIT_DEADBAND = 1.0°`) | Memicu `BATAS SUDUT` / `FAULT_STOP` di luar batas |

> **Catatan Standarisasi:** Saat dokumen ini dibuat, input **Tab 1 (CPM Otomatis)** dan **Mode Simulasi** menampilkan sudut klinis `0°–90°` yang dikonversi otomatis ke `90°–180°` saat dikirim ke API/firmware. Sementara **Tab 2 (Target Tunggal)** dan **Tab 3 (Soft Flexing)** menerima sudut hardware `90°–180°` disertai badge ekuivalen klinis. Seluruh payload API & firmware selalu menggunakan sudut hardware **`90°–180°`**.

---

## Batasan Akademik & Klinis

- Prototipe ini adalah **alat demonstrasi akademik** dan **bukan perangkat medis**.
- Belum dilakukan uji klinis, uji keamanan elektrik pasien, maupun uji beban biomekanis.
- Mengacu pada referensi literatur pedoman klinis tahun 2026 (*Physical Therapy Journal*) yang tercantum di halaman **Tentang Proyek** pada Web HMI (`https://academic.oup.com/ptj/article/106/7/pzag058/8742282`), CPM tidak disarankan untuk penggunaan rutin pasca-artroplasti lutut total primer tanpa komplikasi.
- Proyek ini tidak menggantikan fisioterapis atau pengawasan tenaga medis.
