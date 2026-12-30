// Layar kasir/dapur + admin menu + pengaturan + cetak QR meja.
import { drawQr } from "./qr.js";
import { urlQrMeja, bagiLembarQr, kertasQr, cssPageQr } from "./meja.js";
import { buatXlsx } from "./xlsx.js";
import { buatPelacakSuara, periksaPesananSuara, preloadSuara, siapkanSuara, bunyiBel, bunyiCekring, bunyiDimasak, bunyiSiap, bunyiSelesai } from "./suara.js";

const API = (window.QR_MENU_CONFIG && window.QR_MENU_CONFIG.apiBase) || "";
const $ = (id) => document.getElementById(id);
const rupiah = (n) => "Rp" + Number(n || 0).toLocaleString("id-ID");
const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const params = new URLSearchParams(location.search);

let cafeSlug = "";
let token = "";
let cafeInfo = null;
let menuItems = [];
let orderSummaries = [];
const orderDetails = new Map(); // id -> {updatedAt, order}
let pollTimer = null;
const pelacakSuara = buatPelacakSuara();

async function api(path, options = {}) {
  const method = options.method || "GET";
  let lastErr = null;
  // Coba ulang sekali khusus GET bila jaringan putus sesaat.
  for (let attempt = 0; attempt < (method === "GET" ? 2 : 1); attempt++) {
    try {
      const res = await fetch(API + path, {
        ...options,
        headers: { "content-type": "application/json", "x-admin-token": token,
          ...(sessionStorage.getItem("qrmenu-owner") ? { "x-owner-password": sessionStorage.getItem("qrmenu-owner") } : {}),
          ...(options.headers || {}) },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || "Terjadi gangguan. Coba lagi.");
      return data;
    } catch (err) {
      lastErr = err;
      if (!(err instanceof TypeError)) throw err;
      if (attempt === 0 && method === "GET") await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw new Error("Koneksi ke layanan pesanan gagal. Periksa internet kasir, lalu coba lagi.");
}
// Suara notifikasi: saklar tersimpan di perangkat kasir ini, default nyala.
function suaraNyala() {
  try { return localStorage.getItem("qrmenu-suara") !== "0"; } catch { return true; }
}
// Unlock audio pada interaksi pertama (kebijakan autoplay browser/PWA).
for (const ev of ["pointerdown", "keydown"]) {
  document.addEventListener(ev, () => siapkanSuara(), { passive: true });
}

// ---------- masuk / keluar ----------
async function login(slug, tok) {
  cafeSlug = slug.trim().toLowerCase();
  token = tok.trim();
  const data = await api(`/api/admin/cafe?cafe=${encodeURIComponent(cafeSlug)}`);
  cafeInfo = data.cafe;
  menuItems = data.items;
  localStorage.setItem("qrmenu-kasir", JSON.stringify({ cafe: cafeSlug, token }));
  $("kasir-cafe-name").textContent = cafeInfo.name;
  document.title = `Layar Kasir — ${cafeInfo.name}`;
  document.documentElement.classList.remove("kasir-sesi");
  $("view-login").hidden = true;
  if ($("kasir-loading")) $("kasir-loading").hidden = true;
  $("view-app").hidden = false;
  fillSettings();
  renderAdminMenu();
  renderQrGrid();
  Object.assign(pelacakSuara, buatPelacakSuara());
  preloadSuara(); // muat semua file suara sejak dashboard terbuka
  await refresh();
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, 10000);
}
$("btn-login").onclick = async () => {
  $("login-error").textContent = "";
  const btn = $("btn-login");
  btn.disabled = true;
  btn.textContent = "Memeriksa…";
  try {
    await login($("login-cafe").value, $("login-token").value);
  } catch (e) {
    $("login-error").textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Masuk";
  }
};
for (const id of ["login-cafe", "login-token"]) {
  $(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("btn-login").click();
  });
}

// ---------- layar penuh ----------
function syncFullscreenLabel() {
  $("btn-fullscreen").textContent = document.fullscreenElement ? "⛶ Keluar Layar Penuh" : "⛶ Layar Penuh";
}
$("btn-fullscreen").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (e) { /* sebagian browser menolak; tombol tetap bisa dicoba lagi */ }
  syncFullscreenLabel();
};
document.addEventListener("fullscreenchange", syncFullscreenLabel);
$("btn-logout").onclick = () => {
  if (!confirm("Keluar dari dashboard kasir? Untuk masuk lagi perlu token kasir.")) return;
  localStorage.removeItem("qrmenu-kasir");
  sessionStorage.removeItem("qrmenu-owner");
  clearInterval(pollTimer);
  location.reload();
};

// ---------- tab ----------
async function bukaOwner() {
  if (sessionStorage.getItem("qrmenu-owner")) return true;
  if (cafeInfo && cafeInfo.ownerPasswordSet === false) return true;
  const pw = prompt("Menu khusus owner. Masukkan password owner:");
  if (pw === null) return false;
  try {
    await api("/api/kasir/verify-owner", { method: "POST", body: JSON.stringify({ cafe: cafeSlug, password: pw }) });
    sessionStorage.setItem("qrmenu-owner", pw);
    return true;
  } catch (e) { alert(e.message); return false; }
}
document.querySelectorAll(".tab[data-tab]").forEach((tab) => {
  tab.onclick = async () => {
    if (tab.dataset.tab === "omset" && !(await bukaOwner())) return;
    document.querySelectorAll(".tab[data-tab]").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    for (const name of ["pesanan", "omset", "menu", "pengaturan", "cetak"]) {
      $("tab-" + name).hidden = name !== tab.dataset.tab;
    }
    if (tab.dataset.tab === "cetak") renderQrGrid();
    if (tab.dataset.tab === "omset") { refresh(); loadRekap(); }
  };
});

// ---------- polling pesanan + omset realtime ----------
async function refresh() {
  try {
    const ordersData = await api(`/api/kasir/orders?cafe=${encodeURIComponent(cafeSlug)}`);
    cafeInfo = { ...(cafeInfo || {}), ...ordersData.cafe };
    orderSummaries = ordersData.orders;
    try {
      const rekap = await api(`/api/kasir/rekap?cafe=${encodeURIComponent(cafeSlug)}`);
      renderOmset(rekap);
    } catch {
      if ($("omset-sub")) $("omset-sub").textContent = "Terkunci — khusus owner, masukkan password owner untuk melihat omset.";
      if ($("omset-total")) $("omset-total").textContent = "•••";
    }
    const bunyi = periksaPesananSuara(pelacakSuara, orderSummaries, suaraNyala());
    // Bunyikan berurutan agar tidak saling menimpa bila beberapa kejadian
    // datang dalam satu polling (mis. pesanan baru langsung lunas).
    const antreBunyi = [
      bunyi.bel && bunyiBel,
      bunyi.dimasak && bunyiDimasak,
      bunyi.siap && bunyiSiap,
      bunyi.selesai && bunyiSelesai,
      bunyi.cekring && bunyiCekring,
    ].filter(Boolean);
    antreBunyi.forEach((fn, i) => setTimeout(fn, i * 1100));
    await loadActiveDetails();
    renderOrders();
  } catch {
    /* gangguan sesaat: coba lagi pada polling berikut */
  }
}
function renderOmset(r) {
  const tgl = new Date(r.tanggal + "T00:00:00+07:00").toLocaleDateString("id-ID", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta",
  });
  $("omset-tanggal").textContent = tgl;
  $("omset-total").textContent = rupiah(r.omzetLunas);
  $("omset-qris").textContent = rupiah(r.omzetQris);
  $("omset-tunai").textContent = rupiah(r.omzetTunai);
  $("omset-jumlah").textContent = r.jumlahLunas;
  $("omset-rata").textContent = rupiah(r.rataRataPerPesanan);
  const jam = new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  $("omset-sub").textContent =
    `${r.jumlahPesanan} pesanan hari ini · ${r.belumLunas} belum lunas · diperbarui ${jam} WIB`;
}

// ---------- rekap harian & total bulanan (khusus owner) ----------
let rekapTerakhir = null;
function bulanIniWIB() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
}
async function loadRekap() {
  const input = $("rekap-bulan");
  if (!input) return;
  if (!input.value) input.value = bulanIniWIB();
  try {
    const data = await api(
      `/api/kasir/rekap-bulanan?cafe=${encodeURIComponent(cafeSlug)}&bulan=${encodeURIComponent(input.value)}`
    );
    rekapTerakhir = data;
    renderRekap(data);
  } catch (e) {
    rekapTerakhir = null;
    if ($("rekap-msg")) $("rekap-msg").textContent = e.message;
    if ($("rekap-tabel")) $("rekap-tabel").innerHTML = "";
  }
}
function renderRekap(data) {
  const namaBulan = new Date(data.bulan + "-01T12:00:00+07:00").toLocaleDateString("id-ID", {
    month: "long", year: "numeric", timeZone: "Asia/Jakarta",
  });
  $("rekap-msg").textContent = data.hari.length
    ? `Rekap ${namaBulan}: ${data.hari.length} hari tercatat.`
    : `Belum ada rekap tercatat pada ${namaBulan}.`;
  const selUang = (n) => `<td style="text-align:right">${rupiah(n)}</td>`;
  const baris = data.hari.map((h) => {
    const tgl = new Date(h.tanggal + "T12:00:00+07:00").toLocaleDateString("id-ID", {
      weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Jakarta",
    });
    return `<tr><td>${escHtml(tgl)}</td><td style="text-align:right">${h.pesanan}</td>` +
      `<td style="text-align:right">${h.lunas}</td>${selUang(h.omzet)}${selUang(h.omzetQris)}` +
      `${selUang(h.omzetTunai)}${selUang(h.modal)}${selUang(h.laba)}</tr>`;
  }).join("");
  const t = data.total;
  $("rekap-tabel").innerHTML =
    `<table style="width:100%;border-collapse:collapse;font-size:14px">` +
    `<thead><tr><th style="text-align:left">Tanggal</th><th style="text-align:right">Pesanan</th>` +
    `<th style="text-align:right">Lunas</th><th style="text-align:right">Omzet</th>` +
    `<th style="text-align:right">QRIS</th><th style="text-align:right">Tunai</th>` +
    `<th style="text-align:right">Modal</th><th style="text-align:right">Laba</th></tr></thead>` +
    `<tbody>${baris}` +
    `<tr style="font-weight:bold;border-top:2px solid var(--line)"><td>TOTAL BULAN</td>` +
    `<td style="text-align:right">${t.pesanan}</td><td style="text-align:right">${t.lunas}</td>` +
    `${selUang(t.omzet)}${selUang(t.omzetQris)}${selUang(t.omzetTunai)}${selUang(t.modal)}${selUang(t.laba)}</tr>` +
    `</tbody></table>`;
}
if ($("rekap-bulan")) $("rekap-bulan").addEventListener("change", loadRekap);
if ($("btn-rekap-excel")) $("btn-rekap-excel").onclick = async () => {
  if (!(await bukaOwner())) return;
  if (!rekapTerakhir || rekapTerakhir.bulan !== $("rekap-bulan").value) await loadRekap();
  if (!rekapTerakhir) return;
  const d = rekapTerakhir;
  const baris = [
    ["Tanggal", "Pesanan", "Lunas", "Omzet", "QRIS", "Tunai", "Modal", "Laba"],
    ...d.hari.map((h) => [h.tanggal, h.pesanan, h.lunas, h.omzet, h.omzetQris, h.omzetTunai, h.modal, h.laba]),
    ["TOTAL BULAN", d.total.pesanan, d.total.lunas, d.total.omzet, d.total.omzetQris, d.total.omzetTunai, d.total.modal, d.total.laba],
  ];
  const isi = buatXlsx(baris, { namaSheet: `Rekap ${d.bulan}`, lebarKolom: [14, 10, 10, 14, 14, 14, 14, 14] });
  const url = URL.createObjectURL(new Blob([isi], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `rekap-${cafeSlug}-${d.bulan}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};
if ($("btn-reset-rekap")) $("btn-reset-rekap").onclick = async () => {
  if (!(await bukaOwner())) return;
  if (!confirm("Reset rekap harian & bulanan? Seluruh catatan rekap terhapus dan mulai dari 0 lagi. Pesanan, antrian, dan menu TIDAK ikut terhapus.")) return;
  const ketik = prompt("Ketik RESET untuk memastikan:");
  if (ketik === null) return;
  try {
    await api("/api/kasir/reset-rekap", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, confirm: ketik.trim() }),
    });
    alert("Rekap sudah direset, mulai dari 0 lagi.");
    await loadRekap();
    refresh();
  } catch (e) { alert(e.message); }
};
async function loadActiveDetails() {
  const active = orderSummaries.filter((o) => ["menunggu", "dimasak", "siap"].includes(o.status));
  await Promise.all(
    active.map(async (summary) => {
      const cached = orderDetails.get(summary.id);
      if (cached && cached.updatedAt === summary.updatedAt) return;
      try {
        const data = await api(
          `/api/kasir/order?cafe=${encodeURIComponent(cafeSlug)}&id=${encodeURIComponent(summary.id)}`
        );
        orderDetails.set(summary.id, { updatedAt: summary.updatedAt, order: data.order });
      } catch {
        /* abaikan, dicoba lagi polling berikut */
      }
    })
  );
}

const STATUS_LABEL = {
  menunggu: "Menunggu Konfirmasi",
  dimasak: "Sedang Dimasak",
  siap: "Siap Diantar",
  selesai: "Selesai",
  batal: "Dibatalkan",
};
// Label lokasi pesanan: Bungkus tampil jelas, bukan nomor meja palsu.
function labelLokasi(o) {
  return o.bungkus ? "Bungkus" : `Meja ${o.table}`;
}
function orderCard(summary) {
  const detail = orderDetails.get(summary.id)?.order;
  const card = document.createElement("div");
  card.className = "order-card" + (summary.status === "menunggu" && !summary.paid ? " baru" : "");
  const jam = new Date(summary.createdAt).toLocaleTimeString("id-ID", {
    hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta",
  });
  const head = document.createElement("div");
  head.className = "order-head";
  head.innerHTML = `
    <div>
      <div class="order-meja">${labelLokasi(summary)}${summary.posisiAntrian ? ` · Antrian ${summary.posisiAntrian}` : ""}</div>
      <div class="order-meta">${jam} WIB${summary.guestName ? " · " : ""}<span class="guest"></span> · No. ${summary.id}</div>
    </div>
    <div style="text-align:right">
      <span class="status-pill st-${summary.status}">${STATUS_LABEL[summary.status]}</span>
      <div style="margin-top:6px">
        <span class="pay-pill ${summary.paid ? "lunas" : "belum"}">
          ${summary.payMethod === "qris" ? "QRIS" : "Tunai"} · ${summary.paid ? "LUNAS" : "BELUM LUNAS"}
        </span>
      </div>
    </div>`;
  head.querySelector(".guest").textContent = summary.guestName || "";
  card.appendChild(head);

  if (detail) {
    const ul = document.createElement("ul");
    ul.className = "order-items";
    for (const line of detail.items) {
      const li = document.createElement("li");
      li.textContent = `${line.qty}× ${line.name} — ${rupiah(line.price * line.qty)}`;
      if (line.variants && line.variants.length) {
        const v = document.createElement("div");
        v.className = "var";
        v.textContent = line.variants.join(" · ");
        li.appendChild(v);
      }
      if (line.note) {
        const n = document.createElement("div");
        n.className = "note";
        n.textContent = `Catatan: ${line.note}`;
        li.appendChild(n);
      }
      ul.appendChild(li);
    }
    card.appendChild(ul);
  }

  const foot = document.createElement("div");
  foot.className = "order-foot";
  const total = document.createElement("div");
  total.className = "order-total";
  total.textContent = rupiah(summary.total);
  foot.appendChild(total);

  const actions = document.createElement("div");
  actions.className = "order-actions";
  const addBtn = (label, cls, action, confirmMsg) => {
    const btn = document.createElement("button");
    btn.className = "btn small " + cls;
    btn.textContent = label;
    btn.onclick = async () => {
      if (confirmMsg && !confirm(confirmMsg)) return;
      btn.disabled = true;
      try {
        await api("/api/kasir/order-action", {
          method: "POST",
          body: JSON.stringify({ cafe: cafeSlug, id: summary.id, action }),
        });
        await refresh(); // omset + status langsung ter-update
        if (action === "lunas" && printerSetting().auto) printStruk({ ...summary, paid: true });
      } catch (e) {
        alert(e.message);
        btn.disabled = false;
      }
    };
    actions.appendChild(btn);
    return btn;
  };
  if (summary.status !== "batal" && summary.status !== "selesai") {
    if (!summary.paid) addBtn("Konfirmasi Lunas", "", "lunas");
    if (summary.status === "menunggu") {
      const btn = addBtn("Mulai Dimasak", "warn", "dimasak");
      if (!summary.paid) {
        btn.disabled = true;
        btn.title = "Konfirmasi lunas dulu, baru dapur memasak";
      }
    }
    if (summary.status === "dimasak") addBtn("Siap Diantar", "", "siap");
    if (summary.status === "siap") addBtn("Selesai", "", "selesai");
    addBtn("Batalkan", "danger", "batal", `Batalkan pesanan ${labelLokasi(summary)} (${rupiah(summary.total)})?`);
  }
  if (summary.status !== "batal") {
    const btnCetak = document.createElement("button");
    btnCetak.className = "btn small ghost";
    btnCetak.textContent = "Cetak Struk";
    btnCetak.onclick = () => printStruk(summary);
    actions.appendChild(btnCetak);
  }
  foot.appendChild(actions);
  card.appendChild(foot);
  return card;
}
function renderOrders() {
  // Pesanan berjalan: yang paling dulu masuk di atas (urutan antrian dapur).
  const active = orderSummaries.filter((o) => ["menunggu", "dimasak", "siap"].includes(o.status))
    .sort((a, b) => a.createdAt - b.createdAt);
  const history = orderSummaries.filter((o) => ["selesai", "batal"].includes(o.status))
    .sort((a, b) => b.createdAt - a.createdAt);
  // Nomor antrian = posisi di pesanan berjalan saja; riwayat tidak dihitung.
  active.forEach((o, i) => { o.posisiAntrian = i + 1; });
  history.forEach((o) => { o.posisiAntrian = null; });
  const activeBox = $("orders-active");
  activeBox.innerHTML = active.length ? "" : '<p class="empty">Belum ada pesanan berjalan.</p>';
  active.forEach((o) => activeBox.appendChild(orderCard(o)));
  const histBox = $("orders-history");
  histBox.innerHTML = history.length ? "" : '<p class="empty">Belum ada riwayat hari ini.</p>';
  history.forEach((o) => histBox.appendChild(orderCard(o)));
}

// ---------- cetak struk printer mini ----------
function printerSetting() {
  try { return JSON.parse(localStorage.getItem("qrmenu-printer") || "{}"); } catch { return {}; }
}
// --- printer Bluetooth langsung dari web (Web Bluetooth + ESC/POS) ---
let btPrinter = null; // { device, characteristic }
const BT_SERVICES = [
  0x18f0, 0xffe0, 0xff00,
  "49535343-fe7d-4ae5-8fa9-9fafdf205e455", // ISSC transparent
  "0000ff00-0000-1000-8000-00805f9b34fb",
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
];
async function hubungkanPrinterBluetooth() {
  if (!navigator.bluetooth) {
    alert("Browser ini tidak mendukung Bluetooth web. Pakai Chrome di Android/Windows, atau cetak lewat aplikasi RawBT.");
    return;
  }
  try {
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true, optionalServices: BT_SERVICES,
    });
    const server = await device.gatt.connect();
    let characteristic = null;
    for (const svcId of BT_SERVICES) {
      try {
        const svc = await server.getPrimaryService(svcId);
        const chars = await svc.getCharacteristics();
        characteristic = chars.find((c) => c.properties.write || c.properties.writeWithoutResponse);
        if (characteristic) break;
      } catch { /* coba service berikutnya */ }
    }
    if (!characteristic) {
      alert("Printer " + (device.name || "") + " terhubung tapi jalur cetaknya tidak dikenali browser. Kemungkinan printer ini Bluetooth klasik — pakai aplikasi RawBT untuk mencetak.");
      return;
    }
    btPrinter = { device, characteristic };
    device.addEventListener("gattserverdisconnected", () => { btPrinter = null; updateBtStatus(); });
    updateBtStatus();
    alert("Printer terhubung: " + (device.name || "printer Bluetooth") + ". Tombol Cetak Struk sekarang langsung mencetak ke printer ini.");
  } catch (e) {
    if (e && e.name !== "NotFoundError") alert("Gagal menghubungkan printer: " + e.message);
  }
}
function updateBtStatus() {
  const el = $("printer-bt-status");
  if (el) el.textContent = btPrinter
    ? "Terhubung: " + (btPrinter.device.name || "printer Bluetooth")
    : "Belum ada printer Bluetooth terhubung di perangkat ini.";
}
function escposStruk(o) {
  const lebar = printerSetting().lebar === "80" ? 48 : 32;
  const enc = new TextEncoder();
  const potong = (s) => String(s).slice(0, lebar);
  const kiriKanan = (a, b) => {
    a = String(a); b = String(b);
    const spasi = Math.max(1, lebar - a.length - b.length);
    return (a + " ".repeat(spasi) + b).slice(0, lebar);
  };
  const tgl = new Date(o.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  let t = "";
  t += "\x1b@";                       // init
  t += "\x1ba\x01\x1bE\x01" + potong(cafeInfo ? cafeInfo.name : "CAFE") + "\n\x1bE\x00";
  t += potong((o.posisiAntrian ? "Antrian " + o.posisiAntrian + " - " : "") + "Pesanan " + labelLokasi(o) + (o.guestName ? " - " + o.guestName : "")) + "\n";
  t += potong(tgl + " WIB") + "\n";
  t += "\x1ba\x00" + "-".repeat(lebar) + "\n";
  for (const i of o.items || []) {
    t += kiriKanan(i.qty + "x " + i.name, rupiah(i.price * i.qty)) + "\n";
    if (i.variants && i.variants.length) t += potong("   " + i.variants.join(", ")) + "\n";
    if (i.note) t += potong("   Catatan: " + i.note) + "\n";
  }
  t += "-".repeat(lebar) + "\n";
  t += "\x1bE\x01" + kiriKanan("TOTAL", rupiah(o.total)) + "\n\x1bE\x00";
  t += kiriKanan("Bayar", (o.payMethod === "qris" ? "QRIS" : "Tunai") + (o.paid ? " LUNAS" : "")) + "\n";
  t += "-".repeat(lebar) + "\n\x1ba\x01Terima kasih\n\n\n\n";
  t += "\x1dV\x00";                  // potong kertas (bila ada cutter)
  return enc.encode(t);
}
async function cetakBluetooth(o) {
  const data = escposStruk(o);
  const ch = btPrinter.characteristic;
  for (let i = 0; i < data.length; i += 180) {
    const chunk = data.slice(i, i + 180);
    if (ch.properties.writeWithoutResponse) await ch.writeValueWithoutResponse(chunk);
    else await ch.writeValue(chunk);
  }
}
function printStruk(o) {
  if (btPrinter) {
    cetakBluetooth(o).catch((e) => alert("Gagal mencetak ke printer Bluetooth: " + e.message));
    return;
  }
  const set = printerSetting();
  const lebar = set.lebar === "80" ? "80" : "58";
  const tgl = new Date(o.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const baris = (o.items || []).map((i) =>
    `<div class="s-item"><span>${i.qty}x ${escHtml(i.name)}</span><span>${rupiah(i.price * i.qty)}</span></div>` +
    (i.variants && i.variants.length ? `<div class="s-var">${escHtml(i.variants.join(" \u00b7 "))}</div>` : "") +
    (i.note ? `<div class="s-var">Catatan: ${escHtml(i.note)}</div>` : "")
  ).join("");
  $("struk-print").className = "struk-" + lebar;
  $("struk-print").innerHTML =
    `<div class="s-cafe">${escHtml(cafeInfo ? cafeInfo.name : "CAFE")}</div>` +
    `<div class="s-center">${o.posisiAntrian ? "Antrian " + o.posisiAntrian + " \u00b7 " : ""}Pesanan ${labelLokasi(o)}${o.guestName ? " \u00b7 " + escHtml(o.guestName) : ""}</div>` +
    `<div class="s-center">${tgl} WIB</div>` +
    `<div class="s-line"></div>${baris}<div class="s-line"></div>` +
    `<div class="s-item s-total"><span>TOTAL</span><span>${rupiah(o.total)}</span></div>` +
    `<div class="s-item"><span>Bayar</span><span>${o.payMethod === "qris" ? "QRIS" : "Tunai di kasir"}${o.paid ? " \u00b7 LUNAS" : ""}</span></div>` +
    `<div class="s-line"></div><div class="s-center">Terima kasih</div>`;
  // Mode cetak QR 4-per-lembar yang masih menempel harus lepas dulu,
  // kalau tidak kedua aturan saling menyembunyikan dan struk ikut kosong.
  document.body.classList.remove("printing-qr4");
  const gayaQr = document.getElementById("qr-page-ukuran");
  if (gayaQr) gayaQr.remove();
  document.body.classList.add("printing-struk");
  // JANGAN lepas class pakai timer: di Android pratinjau cetak/Simpan PDF
  // dirender belakangan, class yang keburu lepas bikin dokumen kosong (0 KB).
  const selesaiCetak = () => document.body.classList.remove("printing-struk");
  window.addEventListener("afterprint", selesaiCetak, { once: true });
  window.print();
  setTimeout(selesaiCetak, 60000); // cadangan bila afterprint tidak terpanggil
}

// ---------- pesanan manual (tamu pesan langsung di kasir) ----------
let manualCart = []; // {id, qty, variants:{grup:label}, note}
function manualUnitPrice(item, selections) {
  let unit = item.price;
  for (const g of item.variants || []) {
    const opt = g.options.find((o) => o.label === selections[g.name]);
    if (opt) unit += opt.delta || 0;
  }
  return unit;
}
function renderManualMeja() {
  const sel = $("manual-meja");
  if (!sel || !cafeInfo) return;
  const sekarang = sel.value;
  sel.innerHTML = "";
  const optBungkus = document.createElement("option");
  optBungkus.value = "bungkus";
  optBungkus.textContent = "Bungkus / takeaway";
  sel.appendChild(optBungkus);
  for (let meja = 1; meja <= cafeInfo.tables; meja++) {
    const opt = document.createElement("option");
    opt.value = String(meja);
    opt.textContent = `Meja ${meja}`;
    sel.appendChild(opt);
  }
  if ([...sel.options].some((o) => o.value === sekarang)) sel.value = sekarang;
}
function renderManualMenu() {
  const box = $("manual-menu");
  if (!box) return;
  box.innerHTML = "";
  const kategori = [...new Set(menuItems.map((i) => i.category))];
  for (const cat of kategori) {
    const h = document.createElement("div");
    h.className = "manual-cat";
    h.textContent = cat;
    box.appendChild(h);
    for (const item of menuItems.filter((i) => i.category === cat)) {
      const row = document.createElement("div");
      row.className = "manual-item" + (item.available ? "" : " habis");
      const info = document.createElement("div");
      info.className = "info";
      const nama = document.createElement("div");
      nama.className = "name";
      nama.textContent = item.name;
      if (!item.available) {
        const badge = document.createElement("span");
        badge.className = "badge-habis";
        badge.textContent = "Habis";
        nama.appendChild(badge);
      }
      const harga = document.createElement("div");
      harga.className = "price";
      harga.textContent = rupiah(item.price);
      info.append(nama, harga);
      const btn = document.createElement("button");
      btn.className = "btn small";
      btn.textContent = item.available ? "+ Tambah" : "Habis";
      btn.disabled = !item.available;
      btn.onclick = () => {
        const selections = {};
        for (const g of item.variants || []) {
          if (g.options.length) selections[g.name] = g.options[0].label;
        }
        manualCart.push({ id: item.id, qty: 1, variants: selections, note: "" });
        renderManualCart();
      };
      row.append(info, btn);
      box.appendChild(row);
    }
  }
}
function renderManualCart() {
  const box = $("manual-keranjang");
  if (!box) return;
  box.innerHTML = manualCart.length ? "" : '<p class="empty">Keranjang masih kosong — ketuk menu di atas.</p>';
  let total = 0;
  manualCart.forEach((line, idx) => {
    const item = menuItems.find((i) => i.id === line.id);
    if (!item) return;
    const unit = manualUnitPrice(item, line.variants);
    total += unit * line.qty;
    const div = document.createElement("div");
    div.className = "manual-line";
    const head = document.createElement("div");
    head.className = "manual-line-head";
    const nama = document.createElement("div");
    nama.className = "name";
    nama.textContent = item.name;
    const lineTotal = document.createElement("div");
    lineTotal.className = "line-total";
    lineTotal.textContent = rupiah(unit * line.qty);
    head.append(nama, lineTotal);
    div.appendChild(head);
    for (const g of item.variants || []) {
      const field = document.createElement("div");
      field.className = "field manual-variant";
      const label = document.createElement("label");
      label.textContent = g.name;
      const sel = document.createElement("select");
      for (const opt of g.options) {
        const o = document.createElement("option");
        o.value = opt.label;
        o.textContent = opt.label + (opt.delta ? ` (+${rupiah(opt.delta)})` : "");
        sel.appendChild(o);
      }
      sel.value = line.variants[g.name] || (g.options[0] && g.options[0].label) || "";
      sel.onchange = () => { line.variants[g.name] = sel.value; renderManualCart(); };
      field.append(label, sel);
      div.appendChild(field);
    }
    const note = document.createElement("input");
    note.type = "text";
    note.className = "manual-note";
    note.placeholder = "Catatan (boleh kosong)";
    note.value = line.note || "";
    note.oninput = () => { line.note = note.value; };
    div.appendChild(note);
    const controls = document.createElement("div");
    controls.className = "manual-controls";
    const kurang = document.createElement("button");
    kurang.className = "qty-btn small";
    kurang.textContent = "−";
    kurang.onclick = () => {
      line.qty -= 1;
      if (line.qty < 1) manualCart.splice(idx, 1);
      renderManualCart();
    };
    const qty = document.createElement("span");
    qty.className = "qty-num";
    qty.textContent = line.qty;
    const tambah = document.createElement("button");
    tambah.className = "qty-btn small";
    tambah.textContent = "+";
    tambah.onclick = () => { line.qty = Math.min(50, line.qty + 1); renderManualCart(); };
    const hapus = document.createElement("button");
    hapus.className = "btn small secondary";
    hapus.textContent = "Hapus";
    hapus.onclick = () => { manualCart.splice(idx, 1); renderManualCart(); };
    controls.append(kurang, qty, tambah, hapus);
    div.appendChild(controls);
    box.appendChild(div);
  });
  $("manual-total").textContent = rupiah(total);
  $("btn-simpan-manual").disabled = manualCart.length === 0;
}
function tutupFormManual() {
  manualCart = [];
  if ($("manual-nama")) $("manual-nama").value = "";
  if ($("manual-msg")) $("manual-msg").textContent = "";
  if ($("form-manual")) $("form-manual").hidden = true;
  renderManualCart();
}
if ($("btn-pesanan-manual")) $("btn-pesanan-manual").onclick = () => {
  const form = $("form-manual");
  if (!form.hidden) { tutupFormManual(); return; }
  renderManualMeja();
  renderManualMenu();
  renderManualCart();
  form.hidden = false;
  form.scrollIntoView({ behavior: "smooth", block: "start" });
};
if ($("btn-batal-manual")) $("btn-batal-manual").onclick = tutupFormManual;
if ($("btn-simpan-manual")) $("btn-simpan-manual").onclick = async () => {
  const btn = $("btn-simpan-manual");
  const pilihan = $("manual-meja").value;
  btn.disabled = true;
  btn.textContent = "Menyimpan…";
  $("manual-msg").textContent = "";
  try {
    await api("/api/kasir/order-manual", {
      method: "POST",
      body: JSON.stringify({
        cafe: cafeSlug,
        ...(pilihan === "bungkus" ? { bungkus: true } : { table: Number(pilihan) }),
        payMethod: $("manual-bayar").value,
        guestName: $("manual-nama").value.trim(),
        items: manualCart.map((l) => ({ id: l.id, qty: l.qty, variants: l.variants, note: l.note })),
      }),
    });
    tutupFormManual();
    await refresh(); // pesanan baru terdeteksi polling -> bel sekali, masuk antrian
  } catch (e) {
    $("manual-msg").textContent = e.message;
  } finally {
    btn.textContent = "Simpan Pesanan";
    btn.disabled = manualCart.length === 0;
  }
};

// ---------- admin menu ----------
function variantsToText(variants) {
  return (variants || [])
    .map(
      (g) =>
        `${g.name}: ` +
        g.options.map((o) => o.label + (o.delta ? ` +${o.delta}` : "")).join(", ")
    )
    .join("\n");
}
function textToVariants(text) {
  const groups = [];
  for (const line of String(text).split("\n")) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const name = line.slice(0, idx).trim();
    const options = line
      .slice(idx + 1)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const m = s.match(/^(.*?)\s*\+(\d+)$/);
        return m ? { label: m[1].trim(), delta: Number(m[2]) } : { label: s, delta: 0 };
      });
    if (name && options.length) groups.push({ name, options });
  }
  return groups;
}
function renderAdminMenu() {
  const box = $("admin-menu-list");
  box.innerHTML = "";
  menuItems.forEach((item, idx) => {
    const card = document.createElement("div");
    card.className = "admin-item";
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `
      <div style="flex:1;min-width:0">
        <div style="font-weight:700"></div>
        <div class="hint"></div>
      </div>
      <span class="hint" style="white-space:nowrap">${item.available ? "Tersedia" : "Habis"}</span>
      <label class="switch"><input type="checkbox" ${item.available ? "checked" : ""}><span class="track"></span></label>
      <button class="btn small secondary">Edit</button>`;
    row.querySelector("div div").textContent = item.name;
    row.querySelector(".hint").textContent = `${item.category} · ${rupiah(item.price)}`;
    const toggle = row.querySelector("input[type=checkbox]");
    toggle.onchange = async () => {
      try {
        await api("/api/admin/menu-availability", {
          method: "POST",
          body: JSON.stringify({ cafe: cafeSlug, itemId: item.id, available: toggle.checked }),
        });
        item.available = toggle.checked;
        renderAdminMenu();
      } catch (e) {
        alert(e.message);
        toggle.checked = item.available;
      }
    };
    const form = document.createElement("div");
    form.hidden = true;
    form.innerHTML = `
      <div class="grid-2">
        <div class="field"><label>Nama menu</label><input type="text" data-f="name"></div>
        <div class="field"><label>Kategori</label><input type="text" data-f="category"></div>
        <div class="field"><label>Harga (Rp)</label><input type="number" data-f="price" min="0" step="500"></div>
        <div class="field"><label>Modal / HPP (Rp, untuk hitung laba)</label><input type="number" data-f="hpp" min="0" step="500"></div>
        <div class="field"><label>Deskripsi singkat</label><input type="text" data-f="desc"></div>
      </div>
      <div class="field">
        <label>Varian (satu baris per grup)</label>
        <textarea data-f="variants" rows="3" placeholder="Level Gula: Normal, Less Sugar, Tanpa Gula&#10;Ukuran: Reguler, Large +5000"></textarea>
        <p class="hint">Format: Nama Grup: Pilihan 1, Pilihan 2 +harga tambahan. Kosongkan bila tanpa varian.</p>
      </div>
      <button class="btn small danger" data-act="delete">Hapus Menu Ini</button>`;
    form.querySelector('[data-f="name"]').value = item.name;
    form.querySelector('[data-f="category"]').value = item.category;
    form.querySelector('[data-f="price"]').value = item.price;
    form.querySelector('[data-f="hpp"]').value = item.hpp || 0;
    form.querySelector('[data-f="desc"]').value = item.desc || "";
    form.querySelector('[data-f="variants"]').value = variantsToText(item.variants);
    const sync = () => {
      item.name = form.querySelector('[data-f="name"]').value;
      item.category = form.querySelector('[data-f="category"]').value;
      item.price = Number(form.querySelector('[data-f="price"]').value) || 0;
      item.hpp = Number(form.querySelector('[data-f="hpp"]').value) || 0;
      item.desc = form.querySelector('[data-f="desc"]').value;
      item.variants = textToVariants(form.querySelector('[data-f="variants"]').value);
    };
    form.addEventListener("input", sync);
    form.querySelector('[data-act="delete"]').onclick = () => {
      if (!confirm(`Hapus menu "${item.name}"? Tekan Simpan Menu untuk menerapkan.`)) return;
      menuItems.splice(idx, 1);
      renderAdminMenu();
    };
    row.querySelector("button").onclick = () => {
      form.hidden = !form.hidden;
    };
    card.append(row, form);
    box.appendChild(card);
  });
}
$("btn-add-item").onclick = () => {
  menuItems.push({
    id: "", name: "Menu Baru", category: "Menu", price: 10000, hpp: 0, desc: "",
    variants: [], available: true,
  });
  renderAdminMenu();
  window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
};
$("btn-save-menu").onclick = async () => {
  const msg = $("menu-msg");
  msg.textContent = "Menyimpan…";
  try {
    const data = await api("/api/admin/menu", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, items: menuItems }),
    });
    menuItems = data.items;
    renderAdminMenu();
    msg.textContent = "Menu tersimpan dan langsung tampil di halaman tamu.";
  } catch (e) {
    msg.textContent = e.message;
  }
};

// ---------- pengaturan ----------
function fillSettings() {
  $("set-name").value = cafeInfo.name;
  $("set-tables").value = cafeInfo.tables;
  $("set-owner-email").value = cafeInfo.ownerEmail || "";
  $("set-report-daily").checked = cafeInfo.reportDaily === true;
  const preview = $("qris-preview");
  if (cafeInfo.qrisImage) {
    preview.src = cafeInfo.qrisImage;
    preview.hidden = false;
  } else {
    preview.hidden = true;
  }
  $("print-base").value =
    location.origin + location.pathname.replace(/[^/]*$/, "");
}
$("btn-save-settings").onclick = async () => {
  const msg = $("settings-msg");
  try {
    const data = await api("/api/admin/cafe", {
      method: "POST",
      body: JSON.stringify({
        cafe: cafeSlug,
        name: $("set-name").value,
        tables: Number($("set-tables").value),
      }),
    });
    cafeInfo = data.cafe;
    $("kasir-cafe-name").textContent = cafeInfo.name;
    msg.textContent = "Pengaturan tersimpan.";
    renderQrGrid();
  } catch (e) {
    msg.textContent = e.message;
  }
};
let pendingQrisDataUrl = "";
$("qris-file").onchange = () => {
  const file = $("qris-file").files[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    const maxSide = 900;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    pendingQrisDataUrl = canvas.toDataURL("image/jpeg", 0.88);
    $("qris-preview").src = pendingQrisDataUrl;
    $("qris-preview").hidden = false;
    $("qris-msg").textContent = "Foto siap. Tekan Simpan Foto QRIS untuk memasangnya.";
    URL.revokeObjectURL(img.src);
  };
  img.src = URL.createObjectURL(file);
};
$("btn-save-qris").onclick = async () => {
  const msg = $("qris-msg");
  const value = pendingQrisDataUrl || $("qris-url").value.trim();
  if (!value) {
    msg.textContent = "Pilih foto QRIS atau tempel tautan gambar dulu.";
    return;
  }
  try {
    const data = await api("/api/admin/cafe", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, qrisImage: value }),
    });
    cafeInfo = data.cafe;
    pendingQrisDataUrl = "";
    msg.textContent = "Foto QRIS tersimpan dan langsung tampil ke pengunjung.";
  } catch (e) {
    msg.textContent = e.message;
  }
};
$("btn-change-token").onclick = async () => {
  const msg = $("token-msg");
  const newToken = $("new-token").value.trim();
  try {
    await api("/api/admin/change-token", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, newToken }),
    });
    token = newToken;
    localStorage.setItem("qrmenu-kasir", JSON.stringify({ cafe: cafeSlug, token }));
    $("new-token").value = "";
    msg.textContent = "Token kasir berhasil diganti.";
  } catch (e) {
    msg.textContent = e.message;
  }
};

// ---------- cetak QR meja ----------
async function ubahJumlahMeja(delta) {
  if (!cafeInfo) return;
  const baru = cafeInfo.tables + delta;
  if (baru < 1) { alert("Jumlah meja minimal 1."); return; }
  if (delta < 0 && !confirm(`Kurangi meja menjadi ${baru}? Barcode Meja ${cafeInfo.tables} tidak bisa dipakai lagi.`)) return;
  try {
    const data = await api("/api/admin/cafe", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, tables: baru }),
    });
    cafeInfo = data.cafe;
    if ($("set-tables")) $("set-tables").value = cafeInfo.tables;
    renderQrGrid();
  } catch (e) { alert(e.message); }
}
if ($("btn-tambah-meja")) $("btn-tambah-meja").onclick = () => ubahJumlahMeja(1);
if ($("btn-kurangi-meja")) $("btn-kurangi-meja").onclick = () => ubahJumlahMeja(-1);
function renderQrGrid() {
  if (!cafeInfo) return;
  if ($("meja-count")) $("meja-count").textContent = `Sekarang ada ${cafeInfo.tables} meja (Meja 1–${cafeInfo.tables}).`;
  const base = $("print-base").value || "";
  const grid = $("qr-grid");
  grid.innerHTML = "";
  for (let meja = 1; meja <= cafeInfo.tables; meja++) {
    const card = document.createElement("div");
    card.className = "qr-card";
    const url = urlQrMeja(base, cafeSlug, meja);
    card.innerHTML = `
      <div class="cafe-name"></div>
      <div class="meja">MEJA ${meja}</div>`;
    card.querySelector(".cafe-name").textContent = cafeInfo.name;
    const canvas = document.createElement("canvas");
    try {
      drawQr(canvas, url, 8, 4);
    } catch (e) {
      canvas.replaceWith(document.createTextNode("Alamat terlalu panjang untuk QR: " + url));
    }
    card.appendChild(canvas);
    const note = document.createElement("div");
    note.className = "scan-note";
    note.textContent = "Scan untuk lihat menu, pesan & bayar dari meja";
    card.appendChild(note);
    const btnDl = document.createElement("button");
    btnDl.className = "btn small ghost no-print";
    btnDl.textContent = "Download PNG";
    btnDl.onclick = () => downloadQrMeja(meja, url);
    card.appendChild(btnDl);
    grid.appendChild(card);
  }
}
// kartu QR satu meja sebagai gambar PNG siap cetak sendiri
function kartuQrCanvas(meja, url) {
  const W = 640, H = 820;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H);
  x.strokeStyle = "#14532d"; x.lineWidth = 6; x.strokeRect(14, 14, W - 28, H - 28);
  x.fillStyle = "#14532d"; x.textAlign = "center";
  x.font = "bold 44px Georgia, serif";
  x.fillText(cafeInfo ? cafeInfo.name : "CAFE", W / 2, 92);
  x.font = "bold 54px Arial, sans-serif";
  x.fillText("MEJA " + meja, W / 2, 162);
  const qr = document.createElement("canvas");
  drawQr(qr, url, 12, 4);
  const qs = 500;
  x.imageSmoothingEnabled = false;
  x.drawImage(qr, (W - qs) / 2, 196, qs, qs);
  x.fillStyle = "#374151"; x.font = "26px Arial, sans-serif";
  x.fillText("Scan untuk lihat menu,", W / 2, 748);
  x.fillText("pesan & bayar dari meja", W / 2, 784);
  return c;
}
function unduhCanvas(canvas, nama) {
  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = nama;
  a.click();
}
function downloadQrMeja(meja, url) {
  unduhCanvas(kartuQrCanvas(meja, url), `qr-${cafeSlug}-meja-${meja}.png`);
}
function downloadSemuaQr() {
  if (!cafeInfo) return;
  const base = $("print-base").value || "";
  const kolom = 3;
  const baris = Math.ceil(cafeInfo.tables / kolom);
  const W = 640, H = 820, gap = 24;
  const sheet = document.createElement("canvas");
  sheet.width = kolom * W + (kolom + 1) * gap;
  sheet.height = baris * H + (baris + 1) * gap;
  const x = sheet.getContext("2d");
  x.fillStyle = "#ffffff"; x.fillRect(0, 0, sheet.width, sheet.height);
  for (let meja = 1; meja <= cafeInfo.tables; meja++) {
    const url = urlQrMeja(base, cafeSlug, meja);
    const kartu = kartuQrCanvas(meja, url);
    const cx = gap + ((meja - 1) % kolom) * (W + gap);
    const cy = gap + Math.floor((meja - 1) / kolom) * (H + gap);
    x.drawImage(kartu, cx, cy);
  }
  unduhCanvas(sheet, `qr-${cafeSlug}-semua-meja.png`);
}
if ($("btn-download-qr")) $("btn-download-qr").onclick = downloadSemuaQr;
$("print-base").addEventListener("input", renderQrGrid);
// Lepas mode cetak QR 4-per-lembar. HANYA dipanggil saat aksi cetak lain
// dimulai (cetak QR lama / struk), TIDAK PERNAH dari afterprint/timer:
// di Chrome Android afterprint bisa terpanggil sebelum pratinjau/Simpan PDF
// selesai dirender, dan kelas yang keburu lepas menyembunyikan lembar QR
// (wadah kembali display:none) sehingga PDF kosong 0 KB.
function lepasModeCetakQr4() {
  document.body.classList.remove("printing-qr4");
  const gaya = document.getElementById("qr-page-ukuran");
  if (gaya) gaya.remove();
}
$("btn-print").onclick = () => { lepasModeCetakQr4(); window.print(); };
// Cetak 4 QR per lembar (grid 2x2) di kertas A4 atau Folio pilihan kasir.
// Hanya tampilan cetak yang berubah; layar biasa dan cetak QR lama tetap sama.
function cetakQr4PerLembar() {
  if (!cafeInfo) return;
  const pilihan = ($("kertas-qr") && $("kertas-qr").value) || "a4";
  const kertas = kertasQr(pilihan);
  const base = $("print-base").value || "";
  const wadah = $("qr-print-lembar");
  wadah.innerHTML = "";
  wadah.className = "kertas-" + (pilihan === "folio" ? "folio" : "a4");
  for (const kartuLembar of bagiLembarQr(cafeInfo.tables, 4)) {
    const lembar = document.createElement("div");
    lembar.className = "qr-lembar";
    for (const meja of kartuLembar) {
      const url = urlQrMeja(base, cafeSlug, meja);
      const kartu = document.createElement("div");
      kartu.className = "qr-kartu-cetak";
      const nama = document.createElement("div");
      nama.className = "cafe-name";
      nama.textContent = cafeInfo.name;
      const label = document.createElement("div");
      label.className = "meja";
      label.textContent = "MEJA " + meja;
      const canvas = document.createElement("canvas");
      try {
        drawQr(canvas, url, 10, 4);
      } catch (e) {
        canvas.replaceWith(document.createTextNode("Alamat terlalu panjang untuk QR: " + url));
      }
      const note = document.createElement("div");
      note.className = "scan-note";
      note.textContent = "Scan untuk pesan & bayar";
      kartu.append(nama, label, canvas, note);
      lembar.appendChild(kartu);
    }
    wadah.appendChild(lembar);
  }
  // Ukuran kertas via @page polos yang disuntik sekarang (bukan named page).
  let gaya = document.getElementById("qr-page-ukuran");
  if (!gaya) {
    gaya = document.createElement("style");
    gaya.id = "qr-page-ukuran";
    document.head.appendChild(gaya);
  }
  gaya.textContent = cssPageQr(pilihan);
  document.body.classList.remove("printing-struk");
  document.body.classList.add("printing-qr4");
  // Kelas printing-qr4 SENGAJA dibiarkan menempel sesudah print():
  // ia hanya berpengaruh di @media print (layar biasa tidak berubah),
  // dan melepasnya lewat afterprint/timer adalah penyebab PDF 0 KB di
  // Android (PDF dirender belakangan, sesudah afterprint terpanggil).
  // Mode ini dilepas oleh aksi cetak berikutnya (lihat lepasModeCetakQr4).
  // Tunggu dua frame agar canvas QR benar-benar terlukis sebelum snapshot.
  requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
}
if ($("btn-print-4")) $("btn-print-4").onclick = cetakQr4PerLembar;
(function initPrinter() {
  const set = printerSetting();
  if ($("printer-lebar")) $("printer-lebar").value = set.lebar === "80" ? "80" : "58";
  if ($("printer-auto")) $("printer-auto").checked = !!set.auto;
})();
(function initSuara() {
  if ($("suara-nyala")) {
    $("suara-nyala").checked = suaraNyala();
    $("suara-nyala").onchange = () => {
      try { localStorage.setItem("qrmenu-suara", $("suara-nyala").checked ? "1" : "0"); } catch {}
      $("suara-msg").textContent = $("suara-nyala").checked
        ? "Suara notifikasi nyala di perangkat ini."
        : "Suara notifikasi mati di perangkat ini.";
    };
  }
  if ($("btn-tes-suara")) $("btn-tes-suara").onclick = () => {
    siapkanSuara();
    bunyiBel();
    setTimeout(bunyiCekring, 1500);
    $("suara-msg").textContent = "Tes: bel pesanan baru, lalu cekring pembayaran.";
  };
})();
if ($("btn-clear-history")) $("btn-clear-history").onclick = async () => {
  if (!(await bukaOwner())) return;
  const ketik = prompt("Yakin membersihkan riwayat pesanan lama (sebelum hari ini)?\nPesanan hari ini dan omset tidak terhapus.\n\nKetik HAPUS untuk melanjutkan:");
  if (ketik !== "HAPUS") { $("clear-msg").textContent = "Dibatalkan — tidak ada yang dihapus."; return; }
  try {
    const data = await api("/api/kasir/clear-history", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, confirm: "HAPUS" }),
    });
    $("clear-msg").textContent = `Selesai: ${data.dihapus} riwayat lama dihapus, ${data.tersisa} pesanan tersisa.`;
    await refresh();
  } catch (e) { $("clear-msg").textContent = e.message; }
};
if ($("btn-reset-orders")) $("btn-reset-orders").onclick = async () => {
  if (!(await bukaOwner())) return;
  if (!confirm("Reset SEMUA pesanan dan omset? Pesanan hari ini juga ikut terhapus dan tidak bisa dikembalikan.")) return;
  const ketik = prompt("Ketik RESET untuk memastikan:");
  if (ketik === null) return;
  try {
    const data = await api("/api/kasir/reset-orders", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, confirm: ketik.trim() }),
    });
    alert(`Reset selesai: ${data.dihapus} pesanan dihapus, omset kembali Rp0.`);
    Object.assign(pelacakSuara, buatPelacakSuara());
    refresh();
  } catch (e) { alert(e.message); }
};
if ($("btn-lock-owner")) $("btn-lock-owner").onclick = () => {
  sessionStorage.removeItem("qrmenu-owner");
  if ($("omset-total")) $("omset-total").textContent = "•••";
  if ($("omset-sub")) $("omset-sub").textContent = "Terkunci — khusus owner, masukkan password owner untuk melihat omset.";
  rekapTerakhir = null;
  if ($("rekap-tabel")) $("rekap-tabel").innerHTML = "";
  if ($("rekap-msg")) $("rekap-msg").textContent = "";
  document.querySelector('.tab[data-tab="pesanan"]').click();
  alert("Menu owner terkunci lagi. Omset hanya bisa dibuka dengan password owner.");
};
if ($("btn-owner-password")) $("btn-owner-password").onclick = async () => {
  const cur = $("owner-password-current").value;
  const pw = $("owner-password-new").value;
  if (pw.length < 4) { $("owner-password-msg").textContent = "Password owner baru minimal 4 karakter."; return; }
  try {
    const data = await api("/api/admin/owner-password", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug, password: pw, currentPassword: cur }),
    });
    cafeInfo = data.cafe;
    sessionStorage.setItem("qrmenu-owner", pw);
    $("owner-password-current").value = ""; $("owner-password-new").value = "";
    $("owner-password-msg").textContent = "Password owner tersimpan.";
    refresh();
  } catch (e) { $("owner-password-msg").textContent = e.message; }
};
if ($("btn-bt-printer")) $("btn-bt-printer").onclick = hubungkanPrinterBluetooth;
updateBtStatus();
if ($("btn-save-printer")) $("btn-save-printer").onclick = () => {
  localStorage.setItem("qrmenu-printer", JSON.stringify({
    lebar: $("printer-lebar").value, auto: $("printer-auto").checked,
  }));
  alert("Pengaturan printer tersimpan di perangkat kasir ini.");
};

// ---------- mulai ----------
// Agar bisa diinstal di layar utama tablet sebagai aplikasi layar penuh.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw-kasir.js").catch(() => {});
}
const saved = JSON.parse(localStorage.getItem("qrmenu-kasir") || "null");
$("login-cafe").value = params.get("cafe") || saved?.cafe || "jcc-cafe";
if (saved?.token && (params.get("cafe") || saved.cafe)) {
  login(params.get("cafe") || saved.cafe, saved.token).catch(() => {
    document.documentElement.classList.remove("kasir-sesi");
    if ($("kasir-loading")) $("kasir-loading").hidden = true;
    $("view-login").hidden = false;
    $("view-app").hidden = true;
  });
}

// ---------- laporan harian pemilik ----------
$("btn-save-report").onclick = async () => {
  const msg = $("report-msg");
  try {
    const data = await api("/api/admin/cafe", {
      method: "POST",
      body: JSON.stringify({
        cafe: cafeSlug,
        ownerEmail: $("set-owner-email").value,
        reportDaily: $("set-report-daily").checked,
      }),
    });
    cafeInfo = data.cafe;
    msg.textContent = "Pengaturan laporan tersimpan.";
  } catch (e) { msg.textContent = e.message; }
};
$("btn-view-report").onclick = async () => {
  if (!(await bukaOwner())) return;
  const msg = $("report-msg");
  try {
    const data = await api(`/api/kasir/laporan-harian?cafe=${encodeURIComponent(cafeSlug)}`);
    const pre = $("report-preview");
    pre.textContent = data.laporan.text;
    pre.hidden = false;
    msg.textContent = "";
  } catch (e) { msg.textContent = e.message; }
};
$("btn-send-report").onclick = async () => {
  if (!(await bukaOwner())) return;
  const msg = $("report-msg");
  msg.textContent = "Mengirim…";
  try {
    const data = await api("/api/kasir/kirim-laporan", {
      method: "POST",
      body: JSON.stringify({ cafe: cafeSlug }),
    });
    const pre = $("report-preview");
    pre.textContent = data.laporan.text;
    pre.hidden = false;
    if (data.ok) {
      msg.textContent = `Laporan terkirim ke ${data.ownerEmail}.`;
    } else if (data.perluLayananEmail && data.ownerEmail) {
      const mailto = `mailto:${data.ownerEmail}?subject=${encodeURIComponent(data.laporan.subject)}&body=${encodeURIComponent(data.laporan.text)}`;
      msg.innerHTML = "";
      const a = document.createElement("a");
      a.href = mailto;
      a.textContent = `Pengiriman otomatis belum aktif — ketuk di sini untuk kirim lewat aplikasi email ke ${data.ownerEmail}`;
      msg.appendChild(a);
    } else {
      msg.textContent = data.alasan || "Gagal mengirim laporan.";
    }
  } catch (e) { msg.textContent = e.message; }
};
