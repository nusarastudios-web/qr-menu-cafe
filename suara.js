// Suara notifikasi kasir: bel "ceting" pesanan baru + cekring pembayaran.
// Memutar file bel.mp3 (pesanan baru) dan cekring.mp3 (pembayaran lunas)
// pilihan Pak Chandra, same-origin di root yang sama dengan kasir.html.
// Deteksi dipisah murni agar bisa diuji.

// ---------- deteksi kejadian (murni, tanpa browser) ----------
// Pelacak mengingat pesanan yang sudah terlihat di sesi ini dan status
// lunas terakhirnya, supaya: antrian lama saat login/refresh tidak bunyi,
// pesanan baru bunyi bel sekali, dan lunas bunyi cekring sekali saja.
export function buatPelacakSuara() {
  return { pertama: true, terlihat: new Map() }; // id -> paid (boolean)
}

// Periksa daftar pesanan hasil polling. Mengembalikan { bel, cekring }:
// bel = ada pesanan yang belum pernah terlihat; cekring = ada pesanan yang
// baru berubah jadi lunas (termasuk pesanan baru yang langsung lunas).
// Pelacak selalu diperbarui walau suara mati, agar menyalakan saklar lagi
// tidak membunyikan kejadian lama.
export function periksaPesananSuara(pelacak, orders, suaraNyala = true) {
  const hasil = { bel: false, cekring: false };
  for (const o of orders || []) {
    if (!o || o.id == null) continue;
    const lunas = !!o.paid;
    if (!pelacak.terlihat.has(o.id)) {
      if (!pelacak.pertama) {
        hasil.bel = true;
        if (lunas) hasil.cekring = true;
      }
    } else if (lunas && !pelacak.terlihat.get(o.id)) {
      hasil.cekring = true;
    }
    pelacak.terlihat.set(o.id, lunas);
  }
  pelacak.pertama = false;
  if (!suaraNyala) return { bel: false, cekring: false };
  return hasil;
}

// ---------- pemutaran file suara (browser) ----------
const FILE_SUARA = { bel: "bel.mp3", cekring: "cekring.mp3" };
const elemenSuara = {};
let suaraTerUnlock = false;

function elemen(nama) {
  if (!elemenSuara[nama]) {
    const el = new Audio(FILE_SUARA[nama]);
    el.preload = "auto";
    el.volume = 1;
    elemenSuara[nama] = el;
  }
  return elemenSuara[nama];
}

// Preload kedua file supaya bunyi tidak telat saat kejadian. Aman dipanggil
// berulang dan sebelum login; gagal muat ditelan diam-diam.
export function preloadSuara() {
  try {
    for (const nama of Object.keys(FILE_SUARA)) elemen(nama).load();
  } catch { /* suara hanya pelengkap */ }
}

// Panggil dari interaksi pengguna (klik/ketuk, termasuk klik Masuk) agar
// pemutaran ter-unlock dari kebijakan autoplay browser/PWA: kedua elemen
// diputar bisu sesaat lalu dihentikan. Aman dipanggil berulang.
export function siapkanSuara() {
  preloadSuara();
  if (suaraTerUnlock) return;
  suaraTerUnlock = true;
  try {
    for (const nama of Object.keys(FILE_SUARA)) {
      const el = elemen(nama);
      el.muted = true;
      const p = el.play();
      const selesai = () => { try { el.pause(); el.currentTime = 0; el.muted = false; } catch {} };
      if (p && p.then) p.then(selesai).catch(() => { el.muted = false; });
      else selesai();
    }
  } catch { /* suara hanya pelengkap */ }
}

function putar(nama) {
  try {
    const el = elemen(nama);
    el.muted = false;
    el.currentTime = 0;
    const p = el.play();
    if (p && p.catch) p.catch(() => { /* belum ter-unlock / gagal muat: diam */ });
  } catch { /* bunyi hanya pelengkap, jangan ganggu kasir */ }
}

// Bel pesanan baru: satu denting bel meja, sekali bunyi saja.
export function bunyiBel() { putar("bel"); }

// Cekring pembayaran: cha-ching kasir seperti uang masuk.
export function bunyiCekring() { putar("cekring"); }
