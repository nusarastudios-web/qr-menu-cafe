# QR Menu Cafe — Pesan & Bayar dari Meja

Produk Nusara Studio: pengunjung cafe duduk → scan QR di meja → menu terbuka
di browser HP (tanpa install) → pilih menu + varian + catatan → bayar QRIS
(foto QRIS permanen milik cafe ditampilkan sistem, pengunjung mengetik nominal
persis sesuai total) atau tunai di kasir → kasir konfirmasi lunas → dapur
masak → pesanan diantar. Multi-cafe: tiap cafe punya menu, meja, foto QRIS,
token kasir, dan omset sendiri.

Layar kasir menampilkan **omset masuk hari ini secara realtime** (batas hari
Asia/Jakarta): total lunas besar di atas, terpisah QRIS vs tunai, jumlah
pesanan lunas, dan rata-rata per pesanan. Hanya pesanan lunas yang dihitung;
angka ter-update otomatis tiap 5 detik dan langsung sesudah konfirmasi lunas.

## Isi folder (layout root, siap repo GitHub)

```
qr-menu-cafe/
├── index.html        ← halaman tamu (menu, keranjang, bayar, status)
├── app.js            ← logika halaman tamu
├── kasir.html        ← layar kasir/dapur + admin + cetak QR meja
├── kasir.js          ← logika kasir (omset realtime, pesanan, menu, pengaturan)
├── qr.js             ← pembuat QR code dibundel sendiri (tanpa CDN)
├── styles.css        ← gaya bersama
├── config.js         ← DIISI saat deploy: alamat Worker (tanpa kunci apa pun)
├── worker.js         ← layanan pesanan (Cloudflare Worker + KV)
├── wrangler.toml     ← nama Worker + binding KV (ID KV diisi saat deploy)
├── package.json
└── tools/
    ├── test-local.mjs   ← uji lokal 62 pemeriksaan (npm test)
    └── dev-server.mjs   ← server uji lokal (npm run dev)
```

Pola deploy sama dengan Monitor Lagu Artis: semua file di root repo GitHub,
Pages output directory `/`, Worker deploy dari repo yang sama
(`npx wrangler deploy`). Jangan upload file satu-satu lewat dashboard Pages
(pelajaran 10 Des 2026: file tersaji tanpa jenis file, halaman tampil teks
mentah) — selalu lewat repo Git tersambung.

## Uji lokal (sudah terverifikasi 12 Des 2026)

```bash
cd qr-menu-cafe
npm test        # 62 pemeriksaan: alur pesan meja 5, omset bertambah sesudah
                # lunas, pisah QRIS/tunai, rata-rata, menu habis ditolak,
                # token salah ditolak, multi-cafe, anti-spam, verifikasi QR
npm run dev     # http://localhost:8788/?cafe=nusara-coffee&meja=5
                # kasir: http://localhost:8788/kasir.html
```

Demo cafe **NUSARA COFFEE** ter-seed otomatis saat pertama kali diakses
(19 menu contoh, 10 meja, 1 menu contoh bertanda habis).
**Token kasir demo: `nusara-demo-2026`** — ganti lewat layar kasir >
Pengaturan > Ganti Token sebelum dipakai cafe sungguhan.
Foto QRIS demo adalah placeholder bertuliskan "CONTOH" (bukan QRIS asli).

## Langkah deploy (Bowo, lewat browser)

1. **Buat namespace KV** di dashboard Cloudflare (Workers & Pages > KV):
   nama bebas, mis. `QR_MENU_KV`. Catat ID-nya.
2. **Isi `wrangler.toml`**: ganti `ISI_ID_KV_DARI_DASHBOARD` dengan ID KV itu.
3. **Buat repo GitHub** (mis. `nusarastudios-web/qr-menu-cafe`), unggah semua
   file folder ini ke root repo.
4. **Pages**: Workers & Pages > Create > Pages > Connect to Git > pilih repo.
   Framework preset **None**, build command kosong, output directory `/`.
   Alamat jadi `https://qr-menu-cafe.pages.dev` (atau nama project pilihan).
5. **Worker**: Workers & Pages > Create > Worker dari repo yang sama
   (root `/`, deploy command `npx wrangler deploy`), pastikan binding
   `QR_KV` menunjuk namespace langkah 1. Alamat jadi
   `https://qr-menu-cafe.<nama-akun>.workers.dev`.
6. **Hubungkan situs ke Worker**: edit `config.js` di repo,
   `apiBase: "https://qr-menu-cafe.<nama-akun>.workers.dev"`, commit —
   Pages deploy ulang otomatis.
7. **(Opsional) Secret `MASTER_TOKEN`** di Worker (Settings > Variables,
   tipe Secret) untuk membuat cafe baru lewat API. Nilai bebas, simpan aman,
   jangan tulis di repo/chat.
8. **Verifikasi live**:
   - Buka `https://qr-menu-cafe.pages.dev/?cafe=nusara-coffee&meja=5` —
     menu NUSARA COFFEE tampil, badge "Meja 5".
   - Buka `https://qr-menu-cafe.pages.dev/kasir.html`, masuk alamat cafe
     `nusara-coffee`, token demo. Panel omset hari ini tampil.
   - Pesan 1 menu dari halaman tamu → muncul di kasir (bunyi) → Konfirmasi
     Lunas → angka omset bertambah sesuai nominal → Mulai Dimasak → status
     di halaman tamu ikut berubah.
   - Tab Cetak QR Meja: QR tiap meja tampil; pindai satu QR dengan kamera HP
     dan pastikan membuka menu meja yang benar.

## Menambah cafe klien baru

Cara A — lewat API (butuh `MASTER_TOKEN` terpasang):

```bash
curl -X POST https://qr-menu-cafe.<nama-akun>.workers.dev/api/admin/create-cafe \
  -H "content-type: application/json" \
  -H "x-master-token: <MASTER_TOKEN>" \
  -d '{"slug":"kedai-senja","name":"Kedai Senja","tables":12,"adminToken":"token-kasir-cafe-ini"}'
```

Cara B — manual lewat dashboard KV: buat kunci `cafe:<slug>`, `menu:<slug>`
(`{"items":[]}`), `orders-index:<slug>` (`[]`) mengikuti bentuk data demo.

Sesudah cafe dibuat: masuk layar kasir dengan alamat cafe + tokennya, isi
menu (tab Menu), pasang foto QRIS (tab Pengaturan), cetak QR meja (tab Cetak
QR Meja), tempel di meja. Alamat tamu: `/?cafe=<slug>&meja=<nomor>`.

## Mengganti foto QRIS

Layar kasir > Pengaturan > Foto QRIS Cafe: unggah foto QRIS permanen cafe
(dari DANA Bisnis / bank — foto diperkecil otomatis) atau tempel tautan
gambar https, lalu Simpan. Langsung tampil ke pengunjung saat memilih bayar
QRIS. QRIS harus terdaftar atas nama cafe itu sendiri supaya uang masuk
langsung ke cafe dan kasir bisa memeriksa mutasinya sendiri.

## Cara kerja pembayaran (v1)

- **QRIS**: sistem menampilkan foto QRIS statis cafe + total persis yang harus
  diketik pengunjung. Pengunjung membayar dari aplikasi bank/dompetnya, lalu
  menekan "Saya Sudah Bayar — Kirim Pesanan". Kasir memeriksa mutasi, menekan
  **Konfirmasi Lunas**, baru dapur memasak (tombol Mulai Dimasak terkunci
  sebelum lunas — anti pesanan prank).
- **Tunai**: pesanan langsung masuk, pengunjung bayar di kasir, kasir
  konfirmasi lunas.
- Harga selalu dihitung ulang di server dari data menu; harga kiriman HP
  tamu tidak dipercaya.

## Batasan v1 (jujur)

- Konfirmasi QRIS masih manual oleh kasir (QRIS statis tidak bisa
  mengaitkan pembayaran ke pesanan otomatis). QRIS dinamis lewat penyedia
  berlisensi (Midtrans dll.) adalah rencana v2.
- Pengunjung yang sudah membayar tapi tidak menekan tombol kirim pesanan
  tidak tercatat sebagai pesanan — teks di halaman pembayaran sudah
  mengingatkan; kasir tetap melihat uang masuk di mutasi.
- Data pesanan disimpan per cafe di KV; layar kasir memperbarui tiap
  5 detik (polling). Untuk cafe sangat ramai (banyak pesanan per menit
  bersamaan) ada risiko kecil dua perubahan bersamaan saling menimpa
  ringkasan daftar — pesanan lengkapnya sendiri tetap tersimpan per pesanan.
  Naik kelas ke Durable Objects/D1 bila volume menuntut (v2).
- Belum ada: cetak struk printer thermal, open bill gabungan per meja
  (tiap pesanan berdiri sendiri), laporan selain omset hari ini, foto menu.
- QR meja maksimal 106 byte alamat (versi QR 6) — cukup untuk alamat
  pages.dev/domain biasa + slug cafe + nomor meja.
- Batas gratis Cloudflare: Workers 100.000 request/hari, KV 100.000 baca +
  1.000 tulis/hari. Satu cafe aktif memakai jauh di bawah itu (polling kasir
  5 detik ≈ 8.600 baca/hari per layar kasir yang menyala 12 jam).
