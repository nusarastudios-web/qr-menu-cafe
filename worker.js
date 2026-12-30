// QR Menu Cafe — Worker API (Cloudflare Workers + KV)
// Multi-cafe: tiap cafe punya menu, meja, foto QRIS, dan pesanan sendiri.
// Data di KV:
//   cafe:<slug>          -> { slug, name, tables, qrisImage, tokenHash, createdAt }
//   menu:<slug>          -> { items: [...] }
//   order:<slug>:<id>    -> pesanan lengkap
//   orders-index:<slug>  -> ringkasan pesanan (terbaru dulu, maks 300)
//   rekap:<slug>         -> rekap harian permanen { mulaiDari, resetPada, hari: { "YYYY-MM-DD": {...} } }
//   rl:<slug>:<ip>       -> hitungan anti-spam (TTL 60 detik)

const DEMO_SLUG = "jcc-cafe";
const DEMO_TOKEN = "nusara-demo-2026"; // token kasir demo — ganti lewat menu Pengaturan
const INDEX_CAP = 300;
const RATE_LIMIT_PER_MINUTE = 6;
const MAX_ACTIVE_UNPAID_PER_TABLE = 4;

const QRIS_PLACEHOLDER =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="760" viewBox="0 0 640 760">` +
      `<rect width="640" height="760" fill="#ffffff"/>` +
      `<rect x="24" y="24" width="592" height="712" rx="28" fill="none" stroke="#b91c1c" stroke-width="6" stroke-dasharray="18 12"/>` +
      `<text x="320" y="150" font-family="Arial, sans-serif" font-size="54" font-weight="bold" fill="#b91c1c" text-anchor="middle">QRIS</text>` +
      `<text x="320" y="300" font-family="Arial, sans-serif" font-size="92" font-weight="bold" fill="#111827" text-anchor="middle">CONTOH</text>` +
      `<text x="320" y="380" font-family="Arial, sans-serif" font-size="34" fill="#374151" text-anchor="middle">Foto QRIS cafe</text>` +
      `<text x="320" y="430" font-family="Arial, sans-serif" font-size="34" fill="#374151" text-anchor="middle">dipasang di sini</text>` +
      `<text x="320" y="560" font-family="Arial, sans-serif" font-size="30" fill="#6b7280" text-anchor="middle">JCC CAFE</text>` +
      `<text x="320" y="640" font-family="Arial, sans-serif" font-size="24" fill="#9ca3af" text-anchor="middle">Ganti lewat layar kasir: Pengaturan</text>` +
      `</svg>`
  );

function v(name, options) {
  return {
    name,
    options: options.map((o) =>
      Array.isArray(o) ? { label: o[0], delta: o[1] || 0 } : { label: o, delta: 0 }
    ),
  };
}
const SUHU = () => v("Suhu", ["Dingin", "Panas"]);
const GULA = () => v("Level Gula", ["Normal", "Less Sugar", "Tanpa Gula"]);
const UKURAN = () => v("Ukuran", [["Reguler", 0], ["Large", 5000]]);
const PEDAS = () => v("Level Pedas", ["Tidak Pedas", "Sedang", "Pedas", "Sangat Pedas"]);

const SEED_MENU = [
  { id: "kopi-susu-gula-aren", name: "Es Kopi Susu Gula Aren", category: "Kopi", price: 18000, desc: "Espresso, susu segar, gula aren asli.", variants: [GULA(), UKURAN()], available: true },
  { id: "kopi-tubruk", name: "Kopi Tubruk", category: "Kopi", price: 12000, desc: "Kopi robusta diseduh tubruk, pekat dan mantap.", variants: [SUHU(), GULA()], available: true },
  { id: "americano", name: "Americano", category: "Kopi", price: 15000, desc: "Double shot espresso dengan air, bersih tanpa susu.", variants: [SUHU(), UKURAN()], available: true },
  { id: "caffe-latte", name: "Caffe Latte", category: "Kopi", price: 22000, desc: "Espresso dan susu steam lembut.", variants: [SUHU(), GULA(), UKURAN()], available: true },
  { id: "cappuccino", name: "Cappuccino", category: "Kopi", price: 22000, desc: "Espresso, susu, dan busa susu tebal.", variants: [SUHU(), GULA()], available: true },
  { id: "kopi-susu-nusantara", name: "Kopi Susu Nusantara", category: "Kopi", price: 20000, desc: "Racikan khas rumah: kopi, susu, dan rempah ringan.", variants: [SUHU(), GULA(), UKURAN()], available: true },
  { id: "matcha-latte", name: "Matcha Latte", category: "Non-Kopi", price: 22000, desc: "Matcha premium dengan susu segar.", variants: [SUHU(), GULA(), UKURAN()], available: true },
  { id: "red-velvet-latte", name: "Red Velvet Latte", category: "Non-Kopi", price: 22000, desc: "Manis lembut khas red velvet.", variants: [SUHU(), GULA()], available: true },
  { id: "cokelat-klasik", name: "Cokelat Klasik", category: "Non-Kopi", price: 18000, desc: "Cokelat pekat dengan susu.", variants: [SUHU(), GULA(), UKURAN()], available: true },
  { id: "es-teh-manis", name: "Es Teh Manis", category: "Non-Kopi", price: 8000, desc: "Teh melati diseduh segar.", variants: [GULA()], available: true },
  { id: "lemon-tea", name: "Lemon Tea", category: "Non-Kopi", price: 12000, desc: "Teh dengan perasan lemon segar.", variants: [GULA()], available: true },
  { id: "nasi-ayam-geprek", name: "Nasi Ayam Geprek", category: "Makanan", price: 20000, desc: "Ayam crispy digeprek sambal bawang, nasi pulen.", variants: [PEDAS()], available: true },
  { id: "nasi-goreng-spesial", name: "Nasi Goreng Spesial", category: "Makanan", price: 25000, desc: "Nasi goreng ayam, telur, dan kerupuk.", variants: [PEDAS(), v("Telur", ["Telur Dadar", "Telur Mata Sapi"])], available: true },
  { id: "mie-goreng-nusantara", name: "Mie Goreng Nusantara", category: "Makanan", price: 22000, desc: "Mie goreng bumbu rempah, ayam, dan sayuran.", variants: [PEDAS()], available: true },
  { id: "indomie-telur-kornet", name: "Indomie Telur Kornet", category: "Makanan", price: 18000, desc: "Indomie goreng dengan telur dan kornet.", variants: [PEDAS()], available: true },
  { id: "kentang-goreng", name: "Kentang Goreng", category: "Camilan", price: 15000, desc: "Kentang goreng renyah dengan saus sambal.", variants: [], available: true },
  { id: "pisang-goreng-cokelat-keju", name: "Pisang Goreng Cokelat Keju", category: "Camilan", price: 16000, desc: "Pisang goreng tabur cokelat dan keju parut.", variants: [], available: true },
  { id: "roti-bakar-srikaya", name: "Roti Bakar Srikaya", category: "Camilan", price: 15000, desc: "Roti bakar selai srikaya dan mentega.", variants: [], available: true },
  { id: "singkong-keju", name: "Singkong Keju", category: "Camilan", price: 14000, desc: "Singkong goreng merekah dengan keju dan susu kental.", variants: [], available: false },
];

// ---------- util ----------
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type,x-admin-token,x-master-token,x-owner-password",
      "cache-control": "no-store",
    },
  });
}
function err(message, status = 400) {
  return json({ ok: false, error: message }, status);
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function todayWIB(ts = Date.now()) {
  return new Date(ts + 7 * 3600 * 1000).toISOString().slice(0, 10);
}
function newOrderId() {
  const rand = Math.random().toString(36).slice(2, 6);
  return Date.now().toString(36) + "-" + rand;
}
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;

async function kvGet(env, key) {
  const raw = await env.QR_KV.get(key);
  return raw ? JSON.parse(raw) : null;
}
async function kvPut(env, key, value, opts) {
  await env.QR_KV.put(key, JSON.stringify(value), opts);
}

let seedChecked = false;
async function ensureSeed(env) {
  if (seedChecked) return;
  seedChecked = true;
  const existing = await kvGet(env, `cafe:${DEMO_SLUG}`);
  if (!existing) {
    await kvPut(env, `cafe:${DEMO_SLUG}`, {
      slug: DEMO_SLUG,
      name: "JCC CAFE",
      tables: 10,
      qrisImage: QRIS_PLACEHOLDER,
      tokenHash: await sha256Hex(DEMO_TOKEN),
      createdAt: Date.now(),
    });
    await kvPut(env, `menu:${DEMO_SLUG}`, { items: SEED_MENU });
    await kvPut(env, `orders-index:${DEMO_SLUG}`, []);
    await kvPut(env, "cafes-index", [DEMO_SLUG]);
  }
}

async function getCafe(env, slug) {
  if (!slug || !SLUG_RE.test(slug)) return null;
  return kvGet(env, `cafe:${slug}`);
}
async function requireAdmin(env, request, slug) {
  const cafe = await getCafe(env, slug);
  if (!cafe) return { error: err("Cafe tidak ditemukan.", 404) };
  const token = request.headers.get("x-admin-token") || "";
  if (!token || (await sha256Hex(token)) !== cafe.tokenHash) {
    return { error: err("Token kasir salah.", 401) };
  }
  return { cafe };
}
function publicCafe(cafe) {
  return { slug: cafe.slug, name: cafe.name, tables: cafe.tables, qrisImage: cafe.qrisImage };
}
function adminCafe(cafe) {
  return { ...publicCafe(cafe), ownerEmail: cafe.ownerEmail || "", reportDaily: cafe.reportDaily === true, ownerPasswordSet: !!cafe.ownerPasswordHash };
}
async function requireOwner(env, request, cafe) {
  if (!cafe.ownerPasswordHash) return null;
  const pw = request.headers.get("x-owner-password") || "";
  if (!pw || (await sha256Hex("owner:" + cafe.slug + ":" + pw)) !== cafe.ownerPasswordHash) {
    return err("Khusus owner: masukkan password owner.", 403);
  }
  return null;
}
function publicOrder(o) {
  return { ...o, items: (o.items || []).map(({ hpp, ...line }) => line) };
}
function orderSummary(o) {
  return {
    id: o.id, cafe: o.cafe, table: o.table, bungkus: o.bungkus === true, sumber: o.sumber || "qr",
    antrian: o.antrian || null, items: o.items, total: o.total, payMethod: o.payMethod,
    status: o.status, paid: o.paid, guestName: o.guestName || "",
    itemCount: o.items.reduce((s, i) => s + i.qty, 0),
    createdAt: o.createdAt, updatedAt: o.updatedAt,
  };
}
async function getOrder(env, slug, id) {
  const index = (await kvGet(env, `orders-index:${slug}`)) || [];
  return index.find((e) => e.id === id) || null;
}
async function saveOrder(env, slug, order) {
  const index = (await kvGet(env, `orders-index:${slug}`)) || [];
  const at = index.findIndex((e) => e.id === order.id);
  if (at >= 0) index[at] = orderSummary(order);
  else index.unshift(orderSummary(order));
  await kvPut(env, `orders-index:${slug}`, index.slice(0, INDEX_CAP));
}

// ---------- rekap harian permanen (tidak ikut terpotong INDEX_CAP) ----------
// Definisi sama dengan omset hari ini & laporan harian: pesanan batal tidak
// dihitung; omzet/modal/laba hanya dari pesanan lunas, dicatat pada tanggal
// WIB pesanan dibuat. Pencatatan memakai SELISIH kontribusi sebelum->sesudah
// setiap perubahan pesanan, jadi lunas dobel tidak dobel hitung dan batal
// sesudah lunas mengurangi kembali. Pesanan yang dibuat sebelum reset rekap
// (createdAt < mulaiDari) tidak pernah dihitung lagi.
const REKAP_KUNCI = ["pesanan", "lunas", "omzet", "omzetQris", "omzetTunai", "modal", "laba"];
const rekapKosong = () => ({ pesanan: 0, lunas: 0, omzet: 0, omzetQris: 0, omzetTunai: 0, modal: 0, laba: 0 });
function kontribusiRekap(o) {
  const k = rekapKosong();
  if (!o || o.status === "batal") return k;
  k.pesanan = 1;
  if (o.paid) {
    k.lunas = 1;
    k.omzet = o.total || 0;
    if (o.payMethod === "qris") k.omzetQris = k.omzet;
    else k.omzetTunai = k.omzet;
    k.modal = (o.items || []).reduce((s, i) => s + (i.hpp || 0) * i.qty, 0);
    k.laba = k.omzet - k.modal;
  }
  return k;
}
function terapkanDeltaRekap(doc, sebelum, sesudah) {
  const ref = sesudah || sebelum;
  if (!ref || ref.createdAt < (doc.mulaiDari || 0)) return;
  const tanggal = todayWIB(ref.createdAt);
  const hari = doc.hari[tanggal] || (doc.hari[tanggal] = rekapKosong());
  const a = kontribusiRekap(sebelum);
  const b = kontribusiRekap(sesudah);
  for (const kunci of REKAP_KUNCI) hari[kunci] += b[kunci] - a[kunci];
  if (REKAP_KUNCI.every((kunci) => hari[kunci] === 0)) delete doc.hari[tanggal];
}
// Ambil dokumen rekap; bila belum ada, buat dari pesanan yang masih tersimpan
// di orders-index (backfill sekali, sesudah itu dokumen selalu ada sehingga
// tidak pernah dobel). Wajib dipanggil SEBELUM index diubah agar backfill
// membaca keadaan lama, lalu selisih perubahan diterapkan di atasnya.
async function ambilRekap(env, slug) {
  const doc = await kvGet(env, `rekap:${slug}`);
  if (doc) return doc;
  const baru = { mulaiDari: 0, resetPada: null, hari: {} };
  const index = (await kvGet(env, `orders-index:${slug}`)) || [];
  for (const e of index) terapkanDeltaRekap(baru, null, e);
  await kvPut(env, `rekap:${slug}`, baru);
  return baru;
}
async function catatRekap(env, slug, doc, sebelum, sesudah) {
  terapkanDeltaRekap(doc, sebelum, sesudah);
  await kvPut(env, `rekap:${slug}`, doc);
}


// ---------- laporan harian untuk pemilik ----------
function rupiahFmt(n) { return "Rp" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
async function buildLaporan(env, slug) {
  const cafe = await getCafe(env, slug);
  const index = (await kvGet(env, `orders-index:${slug}`)) || [];
  const today = todayWIB();
  const todays = index.filter((e) => todayWIB(e.createdAt) === today);
  const aktif = todays.filter((e) => e.status !== "batal");
  const lunasIdx = aktif.filter((e) => e.paid);
  const omzet = lunasIdx.reduce((s, e) => s + e.total, 0);
  const omzetQris = lunasIdx.filter((e) => e.payMethod === "qris").reduce((s, e) => s + e.total, 0);
  const omzetTunai = omzet - omzetQris;
  let modal = 0, adaModal = false, adaTanpaModal = false;
  const perMenu = new Map();
  for (const e of lunasIdx) {
    const o = e;
    if (!o) continue;
    for (const line of o.items) {
      modal += (line.hpp || 0) * line.qty;
      if (line.hpp > 0) adaModal = true; else adaTanpaModal = true;
      const cur = perMenu.get(line.name) || { qty: 0, nilai: 0 };
      cur.qty += line.qty; cur.nilai += line.price * line.qty;
      perMenu.set(line.name, cur);
    }
  }
  const terlaris = [...perMenu.entries()].sort((a, b) => b[1].qty - a[1].qty).slice(0, 5);
  const laba = omzet - modal;
  const tgl = new Date(today + "T12:00:00+07:00").toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });
  const lines = [
    `LAPORAN HARIAN ${cafe ? cafe.name : slug}`,
    tgl,
    "",
    `Omset penjualan : ${rupiahFmt(omzet)}`,
    `  lewat QRIS    : ${rupiahFmt(omzetQris)}`,
    `  tunai di kasir: ${rupiahFmt(omzetTunai)}`,
    `Pesanan lunas   : ${lunasIdx.length} dari ${aktif.length} pesanan`,
    `Rata-rata/pesanan: ${rupiahFmt(lunasIdx.length ? omzet / lunasIdx.length : 0)}`,
    `Belum lunas     : ${aktif.filter((e) => !e.paid).length} pesanan`,
    `Pesanan batal   : ${todays.length - aktif.length}`,
    "",
    adaModal ? `Modal bahan (HPP): ${rupiahFmt(modal)}` : "Modal bahan (HPP): belum diisi di menu",
    adaModal ? `${laba >= 0 ? "Laba kotor" : "Rugi kotor"}      : ${rupiahFmt(Math.abs(laba))}` : "Laba/rugi: isi modal per menu di dashboard kasir agar terhitung",
    ...(adaModal && adaTanpaModal ? ["Catatan: sebagian menu belum diisi HPP, laba di atas belum dikurangi modal menu tersebut."] : []),
    "",
    "Menu terlaris:",
    ...(terlaris.length ? terlaris.map(([n, d], i) => `${i + 1}. ${n} — ${d.qty}x (${rupiahFmt(d.nilai)})`) : ["(belum ada penjualan lunas)"]),
    "",
    "Dikirim otomatis dari dashboard kasir QR Menu Cafe.",
  ];
  return {
    tanggal: today, omzet, omzetQris, omzetTunai,
    jumlahPesanan: aktif.length, jumlahLunas: lunasIdx.length,
    belumLunas: aktif.filter((e) => !e.paid).length,
    batal: todays.length - aktif.length,
    modal: adaModal ? modal : null, labaKotor: adaModal ? laba : null,
    terlaris: terlaris.map(([name, d]) => ({ name, qty: d.qty, nilai: d.nilai })),
    text: lines.join("\n"),
    subject: `Laporan Harian ${cafe ? cafe.name : slug} — ${tgl} — Omset ${rupiahFmt(omzet)}`,
  };
}
async function kirimEmailLaporan(env, cafe, laporan) {
  const to = cafe.ownerEmail;
  if (!to) return { ok: false, alasan: "Email pemilik belum diisi di Pengaturan." };
  const from = env.REPORT_FROM || "laporan@nusarastudio.id";
  if (env.BREVO_API_KEY) {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ sender: { email: from, name: cafe.name }, to: [{ email: to }], subject: laporan.subject, textContent: laporan.text }),
    });
    return r.ok ? { ok: true } : { ok: false, alasan: `Layanan email menolak (${r.status}).` };
  }
  if (env.RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: `${cafe.name} <${from}>`, to: [to], subject: laporan.subject, text: laporan.text }),
    });
    return r.ok ? { ok: true } : { ok: false, alasan: `Layanan email menolak (${r.status}).` };
  }
  return { ok: false, perluLayananEmail: true, alasan: "Layanan pengirim email belum dipasang di server." };
}

// Buat pesanan tervalidasi dari menu server (harga TIDAK pernah dari klien).
// Dipakai bersama jalur tamu QR dan pesanan manual kasir agar validasi menu
// habis/varian/jumlah persis sama. Mengembalikan { order } atau { error }.
async function buatPesanan(env, cafe, slug, { table, bungkus, payMethod, guestName, lines, sumber }) {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 50) {
    return { error: err("Keranjang kosong atau terlalu banyak.") };
  }
  const menu = (await kvGet(env, `menu:${slug}`)) || { items: [] };
  const byId = new Map(menu.items.map((i) => [i.id, i]));
  const items = [];
  let total = 0;
  for (const line of lines) {
    const item = byId.get(String(line.id || ""));
    if (!item) return { error: err("Ada menu yang tidak dikenal. Muat ulang halaman menu.") };
    if (!item.available) return { error: err(`Menu "${item.name}" sedang habis.`) };
    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) return { error: err("Jumlah pesanan tidak wajar.") };
    const chosen = [];
    let unit = item.price;
    const selections = line.variants && typeof line.variants === "object" ? line.variants : {};
    for (const group of item.variants || []) {
      const label = selections[group.name];
      const opt = group.options.find((o) => o.label === label) || group.options[0];
      if (!opt) continue;
      chosen.push(`${group.name}: ${opt.label}`);
      unit += opt.delta || 0;
    }
    const note = String(line.note || "").slice(0, 200).trim();
    items.push({ id: item.id, name: item.name, price: unit, hpp: item.hpp || 0, qty, variants: chosen, note });
    total += unit * qty;
  }
  const now = Date.now();
  const order = {
    id: newOrderId(), cafe: slug, table: bungkus ? null : table, bungkus: bungkus === true,
    sumber: sumber || "qr", items, total,
    payMethod: payMethod === "tunai" ? "tunai" : "qris",
    status: "menunggu", paid: false,
    guestName: String(guestName || "").slice(0, 60).trim(),
    createdAt: now, updatedAt: now,
  };
  const docRekap = await ambilRekap(env, slug);
  await saveOrder(env, slug, order);
  await catatRekap(env, slug, docRekap, null, order);
  return { order };
}

// ---------- handler ----------
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "OPTIONS") return json({ ok: true });
  await ensureSeed(env);

  try {
    // --- publik: menu cafe ---
    if (path === "/api/menu" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const cafe = await getCafe(env, slug);
      if (!cafe) return err("Cafe tidak ditemukan. Periksa QR di meja Anda.", 404);
      const menu = (await kvGet(env, `menu:${slug}`)) || { items: [] };
      return json({ ok: true, cafe: publicCafe(cafe), items: menu.items.map(({ hpp, ...item }) => item) });
    }

    // --- publik: buat pesanan ---
    if (path === "/api/order" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data pesanan tidak terbaca.");
      const slug = String(body.cafe || "");
      const cafe = await getCafe(env, slug);
      if (!cafe) return err("Cafe tidak ditemukan.", 404);
      const table = Number(body.table);
      if (!Number.isInteger(table) || table < 1 || table > cafe.tables) {
        return err("Nomor meja tidak dikenal. Scan ulang QR di meja Anda.");
      }
      const payMethod = body.payMethod === "tunai" ? "tunai" : "qris";
      const lines = Array.isArray(body.items) ? body.items : [];
      if (lines.length === 0 || lines.length > 50) return err("Keranjang kosong atau terlalu banyak.");

      // anti-spam per IP
      const ip = request.headers.get("cf-connecting-ip") || "lokal";
      const rlKey = `rl:${slug}:${ip}`;
      const rlCount = Number((await env.QR_KV.get(rlKey)) || 0);
      if (rlCount >= RATE_LIMIT_PER_MINUTE) {
        return err("Terlalu banyak pesanan dalam waktu singkat. Tunggu sebentar lalu coba lagi.", 429);
      }

      // batasi pesanan aktif belum lunas per meja (anti-prank)
      const index = (await kvGet(env, `orders-index:${slug}`)) || [];
      const activeUnpaid = index.filter(
        (e) => e.table === table && !e.paid && ["menunggu", "dimasak", "siap"].includes(e.status)
      ).length;
      if (activeUnpaid >= MAX_ACTIVE_UNPAID_PER_TABLE) {
        return err("Meja ini masih punya pesanan yang belum lunas. Selesaikan pembayaran di kasir dulu ya.", 429);
      }

      const hasil = await buatPesanan(env, cafe, slug, {
        table, bungkus: false, payMethod, guestName: body.guestName, lines, sumber: "qr",
      });
      if (hasil.error) return hasil.error;
      const order = hasil.order;
      await env.QR_KV.put(rlKey, String(rlCount + 1), { expirationTtl: 60 });
      return json({ ok: true, order: publicOrder(order) }, 201);
    }

    // --- publik: status pesanan tamu ---
    if (path === "/api/order-status" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const id = url.searchParams.get("id") || "";
      if (!SLUG_RE.test(slug) || !id) return err("Pesanan tidak ditemukan.", 404);
      const order = await getOrder(env, slug, id);
      if (!order) return err("Pesanan tidak ditemukan.", 404);
      // Posisi antrian = urutan di antara pesanan BERJALAN saja (riwayat tidak dihitung).
      const index = (await kvGet(env, `orders-index:${slug}`)) || [];
      const aktif = index
        .filter((e) => ["menunggu", "dimasak", "siap"].includes(e.status))
        .sort((a, b) => a.createdAt - b.createdAt);
      const posisi = aktif.findIndex((e) => e.id === id);
      return json({ ok: true, order: { ...publicOrder(order), posisiAntrian: posisi >= 0 ? posisi + 1 : null } });
    }

    // --- kasir: daftar pesanan (ringkasan) ---
    if (path === "/api/kasir/orders" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const index = (await kvGet(env, `orders-index:${slug}`)) || [];
      const today = todayWIB();
      const visible = index.filter(
        (e) => ["menunggu", "dimasak", "siap"].includes(e.status) || todayWIB(e.createdAt) === today
      );
      return json({ ok: true, orders: visible, cafe: publicCafe(auth.cafe) });
    }

    // --- kasir: detail satu pesanan ---
    if (path === "/api/kasir/order" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const order = await getOrder(env, slug, url.searchParams.get("id") || "");
      if (!order) return err("Pesanan tidak ditemukan.", 404);
      return json({ ok: true, order });
    }

    // --- kasir: aksi pesanan ---
    if (path === "/api/kasir/order-action" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const order = await getOrder(env, slug, body.id || "");
      if (!order) return err("Pesanan tidak ditemukan.", 404);
      const sebelum = { ...order };
      const docRekap = await ambilRekap(env, slug);
      const action = String(body.action || "");
      if (action === "lunas") {
        if (order.status === "batal") return err("Pesanan sudah dibatalkan.", 409);
        order.paid = true;
      } else if (action === "dimasak") {
        if (!order.paid) return err("Pesanan belum lunas — dapur masak sesudah pembayaran terkonfirmasi.", 409);
        if (order.status !== "menunggu") return err("Status pesanan tidak bisa diubah ke dimasak.", 409);
        order.status = "dimasak";
      } else if (action === "siap") {
        if (order.status !== "dimasak") return err("Pesanan belum dimasak.", 409);
        order.status = "siap";
      } else if (action === "selesai") {
        if (order.status !== "siap") return err("Pesanan belum siap diantar.", 409);
        order.status = "selesai";
      } else if (action === "batal") {
        if (order.status === "selesai") return err("Pesanan sudah selesai, tidak bisa dibatalkan.", 409);
        order.status = "batal";
      } else {
        return err("Aksi tidak dikenal.");
      }
      order.updatedAt = Date.now();
      await saveOrder(env, slug, order);
      await catatRekap(env, slug, docRekap, sebelum, order);
      return json({ ok: true, order });
    }

    // --- kasir: pesanan manual (tamu pesan langsung di kasir) ---
    // WAJIB token kasir: tidak ada jalur order baru tanpa token selain tamu QR.
    if (path === "/api/kasir/order-manual" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data pesanan tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const bungkus = body.bungkus === true;
      const table = body.table === undefined || body.table === null ? null : Number(body.table);
      if (bungkus && table !== null) {
        return err("Pilih salah satu: nomor meja atau Bungkus, tidak bisa dua-duanya.");
      }
      if (!bungkus && (!Number.isInteger(table) || table < 1 || table > auth.cafe.tables)) {
        return err("Nomor meja tidak dikenal. Pilih meja yang ada atau Bungkus.");
      }
      const hasil = await buatPesanan(env, auth.cafe, slug, {
        table, bungkus, payMethod: body.payMethod,
        guestName: body.guestName, lines: body.items, sumber: "manual",
      });
      if (hasil.error) return hasil.error;
      return json({ ok: true, order: hasil.order }, 201);
    }

    // --- kasir: bersihkan riwayat lama (sebelum hari ini, selesai/batal saja) ---
    if (path === "/api/kasir/clear-history" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const ownerErr = await requireOwner(env, request, auth.cafe);
      if (ownerErr) return ownerErr;
      if (String(body.confirm || "") !== "HAPUS") return err("Ketik HAPUS untuk memastikan.", 400);
      const index = (await kvGet(env, `orders-index:${slug}`)) || [];
      const hariIni = todayWIB();
      const sisa = index.filter(
        (o) => !(todayWIB(o.createdAt) !== hariIni && (o.status === "selesai" || o.status === "batal"))
      );
      await kvPut(env, `orders-index:${slug}`, sisa);
      return json({ ok: true, dihapus: index.length - sisa.length, tersisa: sisa.length });
    }

    // --- owner: pasang/ganti password owner ---
    if (path === "/api/admin/owner-password" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const pw = String(body.password || "");
      if (pw.length < 4) return err("Password owner minimal 4 karakter.");
      if (auth.cafe.ownerPasswordHash) {
        const cur = String(body.currentPassword || "");
        if ((await sha256Hex("owner:" + slug + ":" + cur)) !== auth.cafe.ownerPasswordHash) {
          return err("Password owner lama salah.", 403);
        }
      }
      auth.cafe.ownerPasswordHash = await sha256Hex("owner:" + slug + ":" + pw);
      await kvPut(env, `cafe:${slug}`, auth.cafe);
      return json({ ok: true, cafe: adminCafe(auth.cafe) });
    }
    if (path === "/api/kasir/verify-owner" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      if (!auth.cafe.ownerPasswordHash) return json({ ok: true, ownerPasswordSet: false });
      const pw = String(body.password || "");
      if ((await sha256Hex("owner:" + slug + ":" + pw)) !== auth.cafe.ownerPasswordHash) {
        return err("Password owner salah.", 403);
      }
      return json({ ok: true, ownerPasswordSet: true });
    }

    // --- owner: reset semua pesanan + omset (data uji coba) ---
    if (path === "/api/kasir/reset-orders" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const ownerErr = await requireOwner(env, request, auth.cafe);
      if (ownerErr) return ownerErr;
      if (String(body.confirm || "") !== "RESET") return err("Ketik RESET untuk memastikan.", 400);
      const index = (await kvGet(env, `orders-index:${slug}`)) || [];
      for (const e of index) await env.QR_KV.delete(`order:${slug}:${e.id}`);
      await kvPut(env, `orders-index:${slug}`, []);
      // Tombol ini menjanjikan "omset kembali Rp0", jadi rekap permanen ikut
      // dimulai dari 0 sejak saat ini juga.
      const sekarang = Date.now();
      await kvPut(env, `rekap:${slug}`, { mulaiDari: sekarang, resetPada: sekarang, hari: {} });
      return json({ ok: true, dihapus: index.length });
    }

    // --- kasir: rekap hari ini ---
    if (path === "/api/kasir/rekap" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const ownerErr = await requireOwner(env, request, auth.cafe);
      if (ownerErr) return ownerErr;
      const index = (await kvGet(env, `orders-index:${slug}`)) || [];
      const today = todayWIB();
      const todays = index.filter((e) => todayWIB(e.createdAt) === today && e.status !== "batal");
      const lunas = todays.filter((e) => e.paid);
      const omzetLunas = lunas.reduce((s, e) => s + e.total, 0);
      return json({
        ok: true,
        tanggal: today,
        jumlahPesanan: todays.length,
        jumlahLunas: lunas.length,
        omzetLunas,
        omzetQris: lunas.filter((e) => e.payMethod === "qris").reduce((s, e) => s + e.total, 0),
        omzetTunai: lunas.filter((e) => e.payMethod === "tunai").reduce((s, e) => s + e.total, 0),
        rataRataPerPesanan: lunas.length ? Math.round(omzetLunas / lunas.length) : 0,
        belumLunas: todays.filter((e) => !e.paid).length,
      });
    }

    // --- owner: rekap harian per tanggal + total satu bulan ---
    if (path === "/api/kasir/rekap-bulanan" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const ownerErr = await requireOwner(env, request, auth.cafe);
      if (ownerErr) return ownerErr;
      const bulan = url.searchParams.get("bulan") || todayWIB().slice(0, 7);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(bulan)) return err("Bulan harus format YYYY-MM.");
      const doc = await ambilRekap(env, slug);
      const hari = Object.keys(doc.hari)
        .filter((tanggal) => tanggal.startsWith(bulan))
        .sort()
        .map((tanggal) => ({ tanggal, ...doc.hari[tanggal] }));
      const total = rekapKosong();
      for (const h of hari) for (const kunci of REKAP_KUNCI) total[kunci] += h[kunci];
      return json({ ok: true, bulan, hari, total, mulaiDari: doc.mulaiDari || 0, resetPada: doc.resetPada || null });
    }

    // --- owner: reset rekap saja (pesanan/antrian/menu tidak disentuh) ---
    if (path === "/api/kasir/reset-rekap" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const ownerErr = await requireOwner(env, request, auth.cafe);
      if (ownerErr) return ownerErr;
      if (String(body.confirm || "") !== "RESET") return err("Ketik RESET untuk memastikan.", 400);
      const sekarang = Date.now();
      await kvPut(env, `rekap:${slug}`, { mulaiDari: sekarang, resetPada: sekarang, hari: {} });
      return json({ ok: true, resetPada: sekarang });
    }


    // --- kasir: laporan harian pemilik ---
    if (path === "/api/kasir/laporan-harian" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const ownerErr = await requireOwner(env, request, auth.cafe);
      if (ownerErr) return ownerErr;
      const laporan = await buildLaporan(env, slug);
      return json({ ok: true, laporan, ownerEmail: auth.cafe.ownerEmail || "", reportDaily: auth.cafe.reportDaily === true });
    }
    if (path === "/api/kasir/kirim-laporan" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const ownerErr = await requireOwner(env, request, auth.cafe);
      if (ownerErr) return ownerErr;
      const laporan = await buildLaporan(env, slug);
      const hasil = await kirimEmailLaporan(env, auth.cafe, laporan);
      return json({ ok: hasil.ok, ...hasil, laporan, ownerEmail: auth.cafe.ownerEmail || "" });
    }

    // --- admin: ambil pengaturan + menu ---
    if (path === "/api/admin/cafe" && request.method === "GET") {
      const slug = url.searchParams.get("cafe") || "";
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const menu = (await kvGet(env, `menu:${slug}`)) || { items: [] };
      return json({ ok: true, cafe: adminCafe(auth.cafe), items: menu.items });
    }

    // --- admin: simpan menu (ganti seluruh daftar) ---
    if (path === "/api/admin/menu" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || !Array.isArray(body.items)) return err("Data menu tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      if (body.items.length > 300) return err("Menu terlalu banyak (maks 300).");
      const seen = new Set();
      const items = [];
      for (const raw of body.items) {
        const name = String(raw.name || "").trim().slice(0, 80);
        const category = String(raw.category || "Menu").trim().slice(0, 40) || "Menu";
        const price = Math.round(Number(raw.price));
        if (!name || !Number.isFinite(price) || price < 0 || price > 100000000) {
          return err(`Menu "${name || "(tanpa nama)"}" tidak lengkap: nama dan harga wajib benar.`);
        }
        let id = String(raw.id || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60);
        if (!id) id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "menu";
        while (seen.has(id)) id = id + "-2";
        seen.add(id);
        const variants = (Array.isArray(raw.variants) ? raw.variants : []).slice(0, 4).map((g) => ({
          name: String(g.name || "").trim().slice(0, 40),
          options: (Array.isArray(g.options) ? g.options : []).slice(0, 12).map((o) => ({
            label: String(o.label || "").trim().slice(0, 40),
            delta: Math.round(Number(o.delta) || 0),
          })).filter((o) => o.label),
        })).filter((g) => g.name && g.options.length > 0);
        const hpp = Math.max(0, Math.round(Number(raw.hpp) || 0));
        items.push({
          id, name, category, price, hpp,
          desc: String(raw.desc || "").trim().slice(0, 200),
          variants, available: raw.available !== false,
        });
      }
      await kvPut(env, `menu:${slug}`, { items });
      return json({ ok: true, items });
    }

    // --- admin: tandai menu habis/tersedia (cepat, dari layar kasir) ---
    if (path === "/api/admin/menu-availability" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const menu = (await kvGet(env, `menu:${slug}`)) || { items: [] };
      const item = menu.items.find((i) => i.id === body.itemId);
      if (!item) return err("Menu tidak ditemukan.", 404);
      item.available = body.available === true;
      await kvPut(env, `menu:${slug}`, menu);
      return json({ ok: true, item });
    }

    // --- admin: simpan pengaturan cafe ---
    if (path === "/api/admin/cafe" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const cafe = auth.cafe;
      if (body.name !== undefined) cafe.name = String(body.name).trim().slice(0, 60) || cafe.name;
      if (body.tables !== undefined) {
        const t = Math.round(Number(body.tables));
        if (!Number.isInteger(t) || t < 1 || t > 500) return err("Jumlah meja harus 1–500.");
        cafe.tables = t;
      }
      if (body.qrisImage !== undefined) {
        const img = String(body.qrisImage);
        if (img.length > 3000000) return err("Foto QRIS terlalu besar. Pakai foto yang lebih kecil.");
        if (img && !img.startsWith("data:image/") && !/^https:\/\//.test(img)) {
          return err("Foto QRIS harus berupa gambar unggahan atau tautan https.");
        }
        cafe.qrisImage = img;
      }
      if (body.ownerEmail !== undefined) {
        const email = String(body.ownerEmail).trim().slice(0, 120);
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("Alamat email pemilik tidak benar.");
        cafe.ownerEmail = email;
      }
      if (body.reportDaily !== undefined) cafe.reportDaily = body.reportDaily === true;
      await kvPut(env, `cafe:${slug}`, cafe);
      return json({ ok: true, cafe: adminCafe(cafe) });
    }

    // --- admin: ganti token kasir ---
    if (path === "/api/admin/change-token" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.cafe || "");
      const auth = await requireAdmin(env, request, slug);
      if (auth.error) return auth.error;
      const newToken = String(body.newToken || "");
      if (newToken.length < 8) return err("Token baru minimal 8 karakter.");
      auth.cafe.tokenHash = await sha256Hex(newToken);
      await kvPut(env, `cafe:${slug}`, auth.cafe);
      return json({ ok: true });
    }

    // --- master: buat cafe baru (butuh secret MASTER_TOKEN) ---
    if (path === "/api/admin/create-cafe" && request.method === "POST") {
      if (!env.MASTER_TOKEN) return err("Pembuatan cafe baru belum diaktifkan di server.", 403);
      if ((request.headers.get("x-master-token") || "") !== env.MASTER_TOKEN) {
        return err("Token master salah.", 401);
      }
      const body = await request.json().catch(() => null);
      if (!body) return err("Data tidak terbaca.");
      const slug = String(body.slug || "").trim().toLowerCase();
      if (!SLUG_RE.test(slug)) return err("Alamat cafe (slug) hanya huruf kecil, angka, dan tanda hubung, 3–40 karakter.");
      if (await getCafe(env, slug)) return err("Alamat cafe itu sudah dipakai.", 409);
      const token = String(body.adminToken || "");
      if (token.length < 8) return err("Token kasir cafe baru minimal 8 karakter.");
      const tables = Math.round(Number(body.tables) || 10);
      if (tables < 1 || tables > 500) return err("Jumlah meja harus 1–500.");
      const cafe = {
        slug,
        name: String(body.name || slug).trim().slice(0, 60),
        tables,
        qrisImage: "",
        tokenHash: await sha256Hex(token),
        createdAt: Date.now(),
      };
      await kvPut(env, `cafe:${slug}`, cafe);
      await kvPut(env, `menu:${slug}`, { items: [] });
      await kvPut(env, `orders-index:${slug}`, []);
      return json({ ok: true, cafe: publicCafe(cafe) }, 201);
    }

    if (path === "/api/health") return json({ ok: true, layanan: "QR Menu Cafe" });
    return err("Alamat tidak dikenal.", 404);
  } catch (e) {
    return err("Terjadi gangguan di server. Coba lagi sebentar.", 500);
  }
}

export default {
  async fetch(request, env) {
    return handle(request, env);
  },
  // Laporan harian otomatis tiap 21:00 WIB (cron 0 14 * * * UTC)
  async scheduled(event, env) {
    await ensureSeed(env);
    const slugs = (await kvGet(env, "cafes-index")) || [DEMO_SLUG];
    for (const slug of slugs) {
      const cafe = await getCafe(env, slug);
      if (!cafe || !cafe.reportDaily || !cafe.ownerEmail) continue;
      const laporan = await buildLaporan(env, slug);
      await kirimEmailLaporan(env, cafe, laporan);
    }
  },
};
