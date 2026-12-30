// Suara notifikasi kasir: bel pesanan baru, cekring pembayaran, dan suara
// status dimasak/siap/selesai. Memutar file pilihan Pak Chandra
// (bel.mp3, cekring.mp3, dimasak.mp3, siap.mp3, selesai.mp3), same-origin
// di root yang sama dengan kasir.html. Deteksi dipisah murni agar bisa diuji.

// ---------- deteksi kejadian (murni, tanpa browser) ----------
// Pelacak mengingat pesanan yang sudah terlihat di sesi ini beserta status
// lunas dan status dapur terakhirnya, supaya: antrian lama saat
// login/refresh tidak bunyi, pesanan baru bunyi bel sekali, lunas bunyi
// cekring sekali, dan perubahan status ke dimasak/siap/selesai bunyi
// sekali per perubahan (ditekan di perangkat ini atau perangkat lain,
// keduanya terlihat lewat polling/refresh yang sama).
const STATUS_BUNYI = ["dimasak", "siap", "selesai"];

export function buatPelacakSuara() {
  return { pertama: true, terlihat: new Map() }; // id -> { paid, status }
}

// Periksa daftar pesanan hasil polling. Mengembalikan
// { bel, cekring, dimasak, siap, selesai } (boolean, sekali per jenis
// walau beberapa pesanan berubah bersamaan):
// bel = ada pesanan yang belum pernah terlihat; cekring = ada pesanan yang
// baru berubah jadi lunas (termasuk pesanan baru yang langsung lunas);
// dimasak/siap/selesai = ada pesanan lama yang statusnya baru berubah ke
// status itu. Pesanan yang baru pertama terlihat tidak membunyikan suara
// status (bel saja), agar antrian lama tidak berisik.
// Pelacak selalu diperbarui walau suara mati, agar menyalakan saklar lagi
// tidak membunyikan kejadian lama.
export function periksaPesananSuara(pelacak, orders, suaraNyala = true) {
  const hasil = { bel: false, cekring: false, dimasak: false, siap: false, selesai: false };
  for (const o of orders || []) {
    if (!o || o.id == null) continue;
    const lunas = !!o.paid;
    const status = o.status || "";
    const lama = pelacak.terlihat.get(o.id);
    if (!lama) {
      if (!pelacak.pertama) {
        hasil.bel = true;
        if (lunas) hasil.cekring = true;
      }
    } else {
      if (lunas && !lama.paid) hasil.cekring = true;
      if (status !== lama.status && STATUS_BUNYI.includes(status)) hasil[status] = true;
    }
    pelacak.terlihat.set(o.id, { paid: lunas, status });
  }
  pelacak.pertama = false;
  if (!suaraNyala) return { bel: false, cekring: false, dimasak: false, siap: false, selesai: false };
  return hasil;
}

// ---------- pemutaran file suara (browser) ----------
const FILE_SUARA = {
  bel: "bel.mp3",
  cekring: "cekring.mp3",
  dimasak: "dimasak.mp3",
  siap: "siap.mp3",
  selesai: "selesai.mp3",
};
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

// Preload semua file supaya bunyi tidak telat saat kejadian. Aman dipanggil
// berulang dan sebelum login; gagal muat ditelan diam-diam.
export function preloadSuara() {
  try {
    for (const nama of Object.keys(FILE_SUARA)) elemen(nama).load();
  } catch { /* suara hanya pelengkap */ }
}

// Panggil dari interaksi pengguna (klik/ketuk, termasuk klik Masuk) agar
// pemutaran ter-unlock dari kebijakan autoplay browser/PWA: semua elemen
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

// Mulai/sedang dimasak: mangkuk sekali "ting", pendek dan elegan.
export function bunyiDimasak() { putar("dimasak"); }

// Siap diantar: ding logam dua kali.
export function bunyiSiap() { putar("siap"); }

// Selesai/diantar: harpa lembut pendek.
export function bunyiSelesai() { putar("selesai"); }
