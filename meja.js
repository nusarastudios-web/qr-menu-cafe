// Nomor meja tamu + alamat QR meja. Satu sumber kebenaran untuk app.js & kasir.js.
//
// Bug 30 Des 2026: pesanan trial Pak dari meja 12 tersimpan table=1.
// Jalur yang terbukti bisa menyebabkan itu: parameter "meja" ganda di URL —
// URLSearchParams.get() mengambil yang PERTAMA, jadi "?meja=1&...&meja=12"
// diam-diam terbaca meja 1. Itu bisa lahir dari alamat dasar cetak QR yang
// masih mengandung query lama (mis. tautan tamu meja 1 ditempel sebagai base),
// lalu generator menempelkan "?cafe=...&meja=12" di belakangnya: label kartu
// "MEJA 12" tetapi QR mengkode meja=1 lebih dulu.
//
// Aturan aman: nomor meja harus satu, bulat, dan jelas. Ragu = 0 (tidak bisa
// pesan, tamu diminta scan ulang), TIDAK PERNAH diam-diam jadi meja 1.
export function parseMejaParam(params) {
  const semua = params.getAll("meja");
  if (semua.length === 0) return 0;
  // Parameter ganda yang berbeda = alamat rusak/tercampur, jangan tebak.
  if (new Set(semua).size > 1) return 0;
  const raw = String(semua[0]).trim();
  if (!/^\d+$/.test(raw)) return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : 0;
}

// Alamat dasar cetak QR: buang query/fragment lama supaya tidak ada
// parameter cafe/meja basi yang mendahului yang baru.
export function baseQrBersih(base) {
  return String(base || "").trim().split(/[?#]/)[0];
}

export function urlQrMeja(base, cafeSlug, meja) {
  return `${baseQrBersih(base)}?cafe=${encodeURIComponent(cafeSlug)}&meja=${meja}`;
}
