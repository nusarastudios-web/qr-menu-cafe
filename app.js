// Halaman tamu: menu, keranjang, pembayaran QRIS/tunai, status pesanan.
import { parseMejaParam } from "./meja.js";
const API = (window.QR_MENU_CONFIG && window.QR_MENU_CONFIG.apiBase) || "";
const params = new URLSearchParams(location.search);
const cafeSlug = params.get("cafe") || "";
// Ketat: satu nomor bulat jelas, atau 0 = tidak bisa pesan. Parameter meja
// ganda/rusak tidak pernah diam-diam jadi meja 1 (bug trial Pak 30 Des 2026).
const meja = parseMejaParam(params);

const $ = (id) => document.getElementById(id);
const rupiah = (n) => "Rp" + Number(n || 0).toLocaleString("id-ID");

let cafe = null;
let items = [];
let cart = []; // {id, name, unitPrice, qty, variants:{grup:label}, variantText, note}
let payMethod = "qris";
let variantState = null; // {item, selections, qty}
let statusTimer = null;

async function api(path, options) {
  const method = (options && options.method) || "GET";
  let lastErr = null;
  // Coba ulang sekali khusus GET (memuat menu/status) bila jaringan putus sesaat.
  for (let attempt = 0; attempt < (method === "GET" ? 2 : 1); attempt++) {
    try {
      const res = await fetch(API + path, options);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || "Terjadi gangguan. Coba lagi.");
      return data;
    } catch (err) {
      lastErr = err;
      if (!(err instanceof TypeError)) throw err;
      if (attempt === 0 && method === "GET") await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw new Error("Koneksi ke layanan pesanan gagal. Periksa sinyal/internet Anda, lalu muat ulang halaman ini.");
}

function showError(msg) {
  $("loading").hidden = true;
  const box = $("error");
  box.textContent = msg;
  box.hidden = false;
}

async function loadMenu() {
  if (!cafeSlug) {
    showError("Silakan scan kode QR yang ada di meja cafe untuk melihat menu dan memesan.");
    return;
  }
  try {
    const data = await api(`/api/menu?cafe=${encodeURIComponent(cafeSlug)}`);
    cafe = data.cafe;
    items = data.items;
    document.title = `${cafe.name} — Menu & Pesan dari Meja`;
    $("cafe-name").textContent = cafe.name;
    if (meja >= 1 && meja <= cafe.tables) {
      const badge = $("meja-badge");
      badge.textContent = `Meja ${meja}`;
      badge.hidden = false;
    } else {
      const notice = $("notice");
      notice.textContent = params.has("meja")
        ? "Nomor meja tidak terbaca dari alamat ini. Untuk memesan, scan ulang kode QR yang ditempel di meja Anda."
        : "Anda sedang melihat menu saja. Untuk memesan, scan kode QR yang ditempel di meja Anda.";
      notice.hidden = false;
    }
    renderChips();
    renderMenu();
    $("loading").hidden = true;
    $("view-menu").hidden = false;
    pulihkanStatus();
  } catch (e) {
    showError(e.message);
  }
}

function categories() {
  return [...new Set(items.map((i) => i.category))];
}
function renderChips() {
  const nav = $("chips");
  nav.innerHTML = "";
  categories().forEach((cat, idx) => {
    const btn = document.createElement("button");
    btn.className = "chip" + (idx === 0 ? " active" : "");
    btn.textContent = cat;
    btn.onclick = () => {
      nav.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      const target = document.getElementById("cat-" + cat.replace(/\W+/g, "-"));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    nav.appendChild(btn);
  });
}

function renderMenu() {
  const list = $("menu-list");
  list.innerHTML = "";
  const canOrder = meja >= 1 && cafe && meja <= cafe.tables;
  for (const cat of categories()) {
    const h = document.createElement("h2");
    h.className = "cat";
    h.id = "cat-" + cat.replace(/\W+/g, "-");
    h.textContent = cat;
    list.appendChild(h);
    for (const item of items.filter((i) => i.category === cat)) {
      const div = document.createElement("div");
      div.className = "menu-item" + (item.available ? "" : " habis");
      const info = document.createElement("div");
      info.className = "info";
      info.innerHTML =
        `<div class="name"></div>` +
        (item.desc ? `<div class="desc"></div>` : "") +
        `<div class="price">${rupiah(item.price)}</div>`;
      info.querySelector(".name").textContent = item.name;
      if (!item.available) {
        const badge = document.createElement("span");
        badge.className = "badge-habis";
        badge.textContent = "Habis";
        info.querySelector(".name").appendChild(badge);
      }
      if (item.desc) info.querySelector(".desc").textContent = item.desc;
      div.appendChild(info);
      const btn = document.createElement("button");
      btn.className = "btn small";
      btn.textContent = item.available ? "+ Keranjang" : "Habis";
      btn.disabled = !item.available || !canOrder;
      btn.onclick = () => openVariant(item);
      div.appendChild(btn);
      list.appendChild(div);
    }
  }
}

// ---------- varian ----------
function openVariant(item) {
  variantState = { item, selections: {}, qty: 1 };
  for (const g of item.variants || []) {
    if (g.options.length) variantState.selections[g.name] = g.options[0].label;
  }
  $("variant-title").textContent = item.name;
  $("variant-desc").textContent = item.desc || "";
  $("variant-note").value = "";
  $("qty-num").textContent = "1";
  const groups = $("variant-groups");
  groups.innerHTML = "";
  for (const g of item.variants || []) {
    const field = document.createElement("div");
    field.className = "field";
    const label = document.createElement("label");
    label.textContent = g.name;
    field.appendChild(label);
    const row = document.createElement("div");
    row.className = "opt-row";
    for (const opt of g.options) {
      const btn = document.createElement("button");
      btn.className = "opt" + (variantState.selections[g.name] === opt.label ? " selected" : "");
      btn.textContent = opt.label + (opt.delta ? ` (+${rupiah(opt.delta)})` : "");
      btn.onclick = () => {
        variantState.selections[g.name] = opt.label;
        row.querySelectorAll(".opt").forEach((o) => o.classList.remove("selected"));
        btn.classList.add("selected");
        updateAddButton();
      };
      row.appendChild(btn);
    }
    field.appendChild(row);
    groups.appendChild(field);
  }
  updateAddButton();
  $("sheet-variant").classList.add("open");
}
function variantUnitPrice() {
  const { item, selections } = variantState;
  let unit = item.price;
  for (const g of item.variants || []) {
    const opt = g.options.find((o) => o.label === selections[g.name]);
    if (opt) unit += opt.delta || 0;
  }
  return unit;
}
function updateAddButton() {
  const total = variantUnitPrice() * variantState.qty;
  $("btn-add-cart").textContent = `Tambah ke Keranjang — ${rupiah(total)}`;
}
$("qty-minus").onclick = () => {
  variantState.qty = Math.max(1, variantState.qty - 1);
  $("qty-num").textContent = variantState.qty;
  updateAddButton();
};
$("qty-plus").onclick = () => {
  variantState.qty = Math.min(50, variantState.qty + 1);
  $("qty-num").textContent = variantState.qty;
  updateAddButton();
};
$("btn-add-cart").onclick = () => {
  const { item, selections, qty } = variantState;
  const variantText = (item.variants || [])
    .map((g) => `${g.name}: ${selections[g.name]}`)
    .join(" · ");
  cart.push({
    id: item.id,
    name: item.name,
    unitPrice: variantUnitPrice(),
    qty,
    variants: { ...selections },
    variantText,
    note: $("variant-note").value.trim(),
  });
  $("sheet-variant").classList.remove("open");
  renderCartBar();
};

// ---------- keranjang ----------
function cartTotal() {
  return cart.reduce((s, l) => s + l.unitPrice * l.qty, 0);
}
function renderCartBar() {
  const count = cart.reduce((s, l) => s + l.qty, 0);
  $("cart-bar").hidden = count === 0;
  $("cart-count").textContent = `Keranjang (${count})`;
  $("cart-total").textContent = rupiah(cartTotal());
}
function renderCartLines() {
  const box = $("cart-lines");
  box.innerHTML = "";
  if (cart.length === 0) {
    box.innerHTML = '<p class="empty">Keranjang masih kosong.</p>';
  }
  cart.forEach((line, idx) => {
    const div = document.createElement("div");
    div.className = "cart-line";
    const info = document.createElement("div");
    info.className = "info";
    info.innerHTML = `<div class="name"></div><div class="detail"></div>`;
    info.querySelector(".name").textContent = `${line.qty}× ${line.name}`;
    info.querySelector(".detail").textContent =
      [line.variantText, line.note ? `Catatan: ${line.note}` : ""].filter(Boolean).join(" · ");
    div.appendChild(info);
    const right = document.createElement("div");
    right.style.textAlign = "right";
    const total = document.createElement("div");
    total.className = "line-total";
    total.textContent = rupiah(line.unitPrice * line.qty);
    const del = document.createElement("button");
    del.className = "btn small secondary";
    del.textContent = "Hapus";
    del.style.marginTop = "6px";
    del.onclick = () => {
      cart.splice(idx, 1);
      renderCartLines();
      renderCartBar();
      updateCheckout();
    };
    right.append(total, del);
    div.appendChild(right);
    box.appendChild(div);
  });
}
function mejaValid() {
  return meja >= 1 && cafe && meja <= cafe.tables;
}
function updateCheckout() {
  const total = cartTotal();
  $("checkout-total").textContent = rupiah(total);
  $("qris-total").textContent = rupiah(total);
  // Konfirmasi besar sebelum kirim: tamu melihat nomor mejanya sendiri,
  // dan tombol kirim mati bila nomor meja tidak valid (lapis pengaman kedua).
  const konfirmasi = $("cart-meja");
  if (konfirmasi) {
    konfirmasi.textContent = mejaValid()
      ? `Pesanan untuk MEJA ${meja}`
      : "Nomor meja tidak terbaca — scan ulang QR di meja Anda untuk memesan.";
  }
  $("btn-send-order").disabled = cart.length === 0 || !mejaValid();
  $("btn-send-order").textContent =
    payMethod === "qris" ? "Saya Sudah Bayar — Kirim Pesanan" : "Kirim Pesanan — Bayar di Kasir";
}
$("btn-open-cart").onclick = () => {
  renderCartLines();
  $("qris-cafe-name").textContent = cafe.name;
  const img = $("qris-img");
  if (cafe.qrisImage) {
    img.src = cafe.qrisImage;
    img.hidden = false;
  } else {
    img.hidden = true;
  }
  updateCheckout();
  $("send-error").textContent = "";
  $("sheet-cart").classList.add("open");
};
function setPayMethod(method) {
  payMethod = method;
  $("pay-qris").classList.toggle("selected", method === "qris");
  $("pay-tunai").classList.toggle("selected", method === "tunai");
  $("qris-area").hidden = method !== "qris";
  $("tunai-area").hidden = method !== "tunai";
  updateCheckout();
}
$("pay-qris").onclick = () => setPayMethod("qris");
$("pay-tunai").onclick = () => setPayMethod("tunai");

document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.onclick = () => $(btn.dataset.close).classList.remove("open");
});
document.querySelectorAll(".sheet-backdrop").forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) backdrop.classList.remove("open");
  });
});

// ---------- kirim pesanan & status ----------
$("btn-send-order").onclick = async () => {
  if (!mejaValid()) {
    $("send-error").textContent =
      "Nomor meja tidak terbaca. Scan ulang kode QR yang ditempel di meja Anda.";
    return;
  }
  const btn = $("btn-send-order");
  btn.disabled = true;
  btn.textContent = "Mengirim…";
  $("send-error").textContent = "";
  try {
    const data = await api("/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cafe: cafeSlug,
        table: meja,
        payMethod,
        guestName: $("guest-name").value.trim(),
        items: cart.map((l) => ({ id: l.id, qty: l.qty, variants: l.variants, note: l.note })),
      }),
    });
    cart = [];
    renderCartBar();
    $("sheet-cart").classList.remove("open");
    // ingat pesanan terakhir di HP pengunjung, supaya status tetap tampil
    // walau halaman dimuat ulang / barcode di-scan lagi
    try { localStorage.setItem(orderKey(), data.order.id); } catch {}
    showStatus(data.order);
  } catch (e) {
    $("send-error").textContent = e.message;
    updateCheckout();
  }
};

function orderKey() { return `qrmenu-order-${cafeSlug}-${meja}`; }
async function pulihkanStatus() {
  let id = "";
  try { id = localStorage.getItem(orderKey()) || ""; } catch {}
  if (!id) return;
  try {
    const data = await api(`/api/order-status?cafe=${encodeURIComponent(cafeSlug)}&id=${encodeURIComponent(id)}`);
    if (["menunggu", "dimasak", "siap"].includes(data.order.status)) showStatus(data.order);
    else { try { localStorage.removeItem(orderKey()); } catch {} }
  } catch { /* pesanan lama tidak ditemukan, tampilkan menu seperti biasa */ }
}
const STEPS = [
  { key: "menunggu", title: "Menunggu konfirmasi kasir", desc: "Kasir memeriksa pembayaran Anda." },
  { key: "dimasak", title: "Sedang dimasak", desc: "Dapur sedang menyiapkan pesanan Anda." },
  { key: "siap", title: "Siap diantar", desc: "Pesanan siap, pelayan akan mengantar ke meja Anda." },
  { key: "selesai", title: "Selesai", desc: "Selamat menikmati. Terima kasih!" },
];
function renderStatus(order) {
  $("status-title").textContent = order.posisiAntrian
    ? `Antrian ${order.posisiAntrian} · Pesanan Meja ${order.table}`
    : `Pesanan Meja ${order.table}`;
  $("status-summary").innerHTML =
    `<div class="order-meta">${order.posisiAntrian ? `Posisi antrian: <strong>${order.posisiAntrian}</strong> · ` : ""}Nomor pesanan: <strong class="order-id"></strong> · ${new Date(order.createdAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })} WIB</div>`;
  $("status-summary").querySelector(".order-id").textContent = order.id;
  const stepsBox = $("status-steps");
  stepsBox.innerHTML = "";
  if (order.status === "batal") {
    stepsBox.innerHTML = '<div class="error-box">Pesanan ini dibatalkan. Silakan hubungi kasir atau pesan lagi.</div>';
  } else {
    const current = STEPS.findIndex((s) => s.key === order.status);
    STEPS.forEach((step, i) => {
      const div = document.createElement("div");
      div.className = "step" + (i < current ? " done" : i === current ? " now" : "");
      div.innerHTML = `<div class="dot">${i < current ? "✓" : i + 1}</div>
        <div><div class="step-title"></div><div class="step-desc"></div></div>`;
      div.querySelector(".step-title").textContent = step.title;
      div.querySelector(".step-desc").textContent = step.desc;
      stepsBox.appendChild(div);
    });
  }
  const itemsBox = $("status-items");
  itemsBox.innerHTML = "";
  const ul = document.createElement("ul");
  ul.className = "order-items";
  for (const line of order.items) {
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
  itemsBox.appendChild(ul);
  $("status-total").textContent = rupiah(order.total);
  $("status-pay-note").textContent = order.paid
    ? "Pembayaran sudah terkonfirmasi lunas."
    : order.payMethod === "qris"
      ? "Pembayaran QRIS Anda sedang diperiksa kasir."
      : "Silakan bayar tunai di kasir dan sebutkan nomor meja Anda.";
}
function showStatus(order) {
  $("view-menu").hidden = true;
  $("chips").hidden = true;
  $("view-status").hidden = false;
  window.scrollTo({ top: 0 });
  renderStatus(order);
  clearInterval(statusTimer);
  if (order.status !== "selesai" && order.status !== "batal") {
    statusTimer = setInterval(async () => {
      try {
        const data = await api(
          `/api/order-status?cafe=${encodeURIComponent(cafeSlug)}&id=${encodeURIComponent(order.id)}`
        );
        renderStatus(data.order);
        if (data.order.status === "selesai" || data.order.status === "batal") {
          clearInterval(statusTimer);
        }
      } catch {
        /* abaikan gangguan sesaat, coba lagi pada polling berikut */
      }
    }, 10000);
  }
}
$("btn-pesan-lagi").onclick = () => {
  clearInterval(statusTimer);
  try { localStorage.removeItem(orderKey()); } catch {}
  $("view-status").hidden = true;
  $("view-menu").hidden = false;
  $("chips").hidden = false;
  loadMenu();
};

loadMenu();
