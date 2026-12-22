#ifndef KNEE_CPM_SECRETS_H
#define KNEE_CPM_SECRETS_H

// ============================================================================
// TEMPLATE KONFIGURASI KREDENSIAL LOKAL FIRMWARE ESP32 — KNEE-CPM MONITOR
// Salin file ini menjadi "secrets.h" di folder yang sama, lalu isi kredensial
// WiFi router dan akun MQTT ESP32 (knee_esp32). JANGAN unggah secrets.h ke Git.
// ============================================================================

// 1. WiFi Station (Router dengan akses internet menuju EMQX Cloud Serverless)
#define WIFI_STA_SSID     "ISI_NAMA_WIFI_ROUTER"
#define WIFI_STA_PASSWORD "ISI_PASSWORD_WIFI_ROUTER"

// 2. WiFi Access Point Lokal (Fallback WebServer & dashboard lokal ESP32)
// Catatan: WPA2 SoftAP ESP32 membutuhkan password minimal 8 karakter (atau "" untuk open AP).
#define WIFI_AP_SSID      "CPM Monitor"
#define WIFI_AP_PASSWORD  "cpm12345"

// 3. Kredensial Akun MQTT ESP32 pada EMQX Cloud Serverless
#define EMQX_USERNAME     "knee_esp32"
#define EMQX_PASSWORD     "ISI_PASSWORD_MQTT_KNEE_ESP32"

#endif // KNEE_CPM_SECRETS_H
