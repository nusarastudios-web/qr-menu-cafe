// Pembuat file Excel .xlsx asli tanpa dependensi: ZIP tanpa kompresi
// (metode "stored") berisi XML SpreadsheetML minimal. Cukup untuk tabel
// rekap: baris pertama = judul kolom (tebal), sel angka tetap angka
// (bisa dijumlah di Excel), sel teks sebagai inline string.

const CRC_TABEL = (() => {
  const tabel = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabel[n] = c >>> 0;
  }
  return tabel;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABEL[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const escXml = (s) =>
  String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));

function namaKolom(indeks) {
  let nama = "";
  let n = indeks + 1;
  while (n > 0) {
    const sisa = (n - 1) % 26;
    nama = String.fromCharCode(65 + sisa) + nama;
    n = Math.floor((n - 1) / 26);
  }
  return nama;
}

function lembarXml(baris, lebarKolom) {
  const cols = lebarKolom && lebarKolom.length
    ? `<cols>${lebarKolom.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
    : "";
  const rows = baris.map((sel, r) => {
    const cells = sel.map((nilai, c) => {
      const ref = `${namaKolom(c)}${r + 1}`;
      if (typeof nilai === "number" && Number.isFinite(nilai)) {
        // gaya 2 = format angka ribuan; baris judul tidak berisi angka
        return `<c r="${ref}" s="2"><v>${nilai}</v></c>`;
      }
      const gaya = r === 0 ? ` s="1"` : "";
      return `<c r="${ref}" t="inlineStr"${gaya}><is><t xml:space="preserve">${escXml(nilai ?? "")}</t></is></c>`;
    }).join("");
    return `<row r="${r + 1}">${cells}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${rows}</sheetData></worksheet>`;
}

const BERKAS_TETAP = (namaSheet, lembar) => [
  ["[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`],
  ["_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`],
  ["xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${escXml(namaSheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
  ["xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`],
  ["xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border/></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="3">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    `<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
    `</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`],
  ["xl/worksheets/sheet1.xml", lembar],
];

function zipStored(berkas) {
  const enc = new TextEncoder();
  const potongan = [];
  const direktori = [];
  let offset = 0;
  // tanggal DOS tetap 2026-01-01 00:00:00 agar keluaran deterministik
  const dosWaktu = 0;
  const dosTanggal = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const [nama, isi] of berkas) {
    const namaBytes = enc.encode(nama);
    const data = enc.encode(isi);
    const crc = crc32(data);
    const kepala = new DataView(new ArrayBuffer(30));
    kepala.setUint32(0, 0x04034b50, true);
    kepala.setUint16(4, 20, true);
    kepala.setUint16(6, 0x0800, true); // nama berkas UTF-8
    kepala.setUint16(8, 0, true); // metode stored
    kepala.setUint16(10, dosWaktu, true);
    kepala.setUint16(12, dosTanggal, true);
    kepala.setUint32(14, crc, true);
    kepala.setUint32(18, data.length, true);
    kepala.setUint32(22, data.length, true);
    kepala.setUint16(26, namaBytes.length, true);
    kepala.setUint16(28, 0, true);
    potongan.push(new Uint8Array(kepala.buffer), namaBytes, data);

    const tengah = new DataView(new ArrayBuffer(46));
    tengah.setUint32(0, 0x02014b50, true);
    tengah.setUint16(4, 20, true);
    tengah.setUint16(6, 20, true);
    tengah.setUint16(8, 0x0800, true);
    tengah.setUint16(10, 0, true);
    tengah.setUint16(12, dosWaktu, true);
    tengah.setUint16(14, dosTanggal, true);
    tengah.setUint32(16, crc, true);
    tengah.setUint32(20, data.length, true);
    tengah.setUint32(24, data.length, true);
    tengah.setUint16(28, namaBytes.length, true);
    tengah.setUint32(42, offset, true);
    direktori.push(new Uint8Array(tengah.buffer), namaBytes);
    offset += 30 + namaBytes.length + data.length;
  }
  const ukuranDirektori = direktori.reduce((s, p) => s + p.length, 0);
  const akhir = new DataView(new ArrayBuffer(22));
  akhir.setUint32(0, 0x06054b50, true);
  akhir.setUint16(8, berkas.length, true);
  akhir.setUint16(10, berkas.length, true);
  akhir.setUint32(12, ukuranDirektori, true);
  akhir.setUint32(16, offset, true);
  const semua = [...potongan, ...direktori, new Uint8Array(akhir.buffer)];
  const hasil = new Uint8Array(semua.reduce((s, p) => s + p.length, 0));
  let pos = 0;
  for (const p of semua) { hasil.set(p, pos); pos += p.length; }
  return hasil;
}

// baris: array baris; tiap sel string atau number. Baris pertama = judul.
// Mengembalikan Uint8Array isi file .xlsx.
export function buatXlsx(baris, { namaSheet = "Rekap", lebarKolom = [] } = {}) {
  const sheet = String(namaSheet).replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Rekap";
  return zipStored(BERKAS_TETAP(sheet, lembarXml(baris, lebarKolom)));
}
