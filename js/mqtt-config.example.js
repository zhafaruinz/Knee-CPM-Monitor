/* ==========================================================================
   Template Konfigurasi MQTT Lokal (Tahap 5A - Cloudflare Pages Ready)
   CATATAN KEAMANAN:
   - File ini aman disimpan di Git karena TIDAK berisi password maupun API secret.
   - Akun browser "knee_dashboard" HANYA boleh memiliki hak SUBSCRIBE pada:
     knee-cpm/telemetry, knee-cpm/status, dan knee-cpm/ack.
   - Jangan pernah menaruh EMQX_APP_SECRET di file frontend mana pun.
   - Pengiriman perintah START/STOP diproses server-side oleh Cloudflare Pages
     Function (/api/command).
   Cara pakai lokal:
   1. Salin file ini menjadi: js/mqtt-config.local.js
   2. Isi nilai "password" untuk akun SUBSCRIBE-only knee_dashboard.
   3. Pastikan js/mqtt-config.local.js tetap tercantum di .gitignore.
   ========================================================================== */

window.KNEE_CPM_MQTT_CONFIG = {
  host: "y0a61260.ala.asia-southeast1.emqxsl.com",
  port: 8084,
  path: "/mqtt",
  protocol: "wss",
  username: "knee_dashboard",
  password: "",
  ackTimeoutMs: 10000,
  topics: {
    telemetry: "knee-cpm/telemetry",
    status: "knee-cpm/status",
    ack: "knee-cpm/ack"
  }
};
