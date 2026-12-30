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

// Cetak QR 4 per lembar (grid 2x2). Pilihan kertas Pak Chandra 30 Des 2026:
// A4 (default) atau Folio/F4. Ukuran mm; margin cetak aman 10mm.
export const KERTAS_QR = {
  a4: { nama: "A4", lebar: 210, tinggi: 297 },
  folio: { nama: "Folio (F4)", lebar: 215, tinggi: 330 },
};
export function kertasQr(pilihan) {
  return KERTAS_QR[pilihan] || KERTAS_QR.a4;
}
// CSS @page untuk cetak QR, disuntik kasir.js saat tombol cetak ditekan.
// Sengaja TANPA named page (@page qr-a4 + properti page:): dukungan
// Chrome Android/tablet untuk named page tidak andal dan ikut dicurigai
// membuat Simpan PDF menghasilkan file 0 KB (bug Pak Chandra 30 Des 2026).
// @page polos dengan size eksplisit adalah jalur paling standar.
export function cssPageQr(pilihan) {
  const k = kertasQr(pilihan);
  const size = pilihan === "folio" ? `${k.lebar}mm ${k.tinggi}mm` : "A4 portrait";
  return `@page { size: ${size}; margin: 10mm; }`;
}
// Bagi nomor meja 1..jumlahMeja menjadi lembar-lembar berisi maks perLembar kartu.
export function bagiLembarQr(jumlahMeja, perLembar = 4) {
  const lembar = [];
  for (let mulai = 1; mulai <= jumlahMeja; mulai += perLembar) {
    const kartu = [];
    for (let meja = mulai; meja < mulai + perLembar && meja <= jumlahMeja; meja++) kartu.push(meja);
    lembar.push(kartu);
  }
  return lembar;
}
