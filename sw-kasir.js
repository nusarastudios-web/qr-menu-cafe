// Service worker Layar Kasir: syarat Chrome agar bisa diinstal sebagai aplikasi.
// SENGAJA tanpa cache — semua permintaan selalu ke jaringan, supaya tablet kasir
// tidak pernah memakai versi lama (penyebab login gagal 13 Des 2026).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  e.respondWith(fetch(e.request));
});
