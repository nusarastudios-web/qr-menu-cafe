// Penerus /api/* dari alamat situs Pages ke Worker layanan pesanan.
// Tamu & kasir cukup membuka satu alamat (pages.dev); browser tidak perlu
// menghubungi workers.dev langsung — sebagian jaringan HP gagal menjangkau
// alamat workers.dev sehingga menu tampil "Failed to fetch" (13 Des 2026).
const WORKER = "https://qr-menu-cafe.nusarastudios.workers.dev";

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const target = WORKER + url.pathname + url.search;
  const method = context.request.method;
  const init = { method, headers: context.request.headers, redirect: "manual" };
  if (method !== "GET" && method !== "HEAD") {
    init.body = await context.request.arrayBuffer();
  }
  return fetch(target, init);
}
