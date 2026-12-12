// Pembuat QR code kecil, dibundel sendiri (tanpa CDN).
// Mode byte, level koreksi kesalahan M, versi 1-6 (kapasitas maks 106 byte) —
// cukup untuk alamat halaman cafe + nomor meja.
// Algoritma mengikuti standar QR (ISO/IEC 18004): Reed-Solomon GF(256),
// format information BCH, 8 pola mask dipilih dengan skor penalti terendah.

// [totalCodewords, ecPerBlock, [dataCodewordsPerBlock...], alignmentCenters, remainderBits]
const TABLE = {
  1: [26, 10, [16], [], 0],
  2: [44, 16, [28], [6, 18], 7],
  3: [70, 26, [44], [6, 22], 7],
  4: [100, 18, [32, 32], [6, 26], 7],
  5: [134, 24, [43, 43], [6, 30], 7],
  6: [172, 16, [27, 27, 27, 27], [6, 34], 7],
};

// --- GF(256) primitif 0x11D ---
const GF_EXP = new Array(512);
const GF_LOG = new Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}
function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= gfMul(poly[j], GF_EXP[i]); // kali akar alpha^i
      next[j + 1] ^= poly[j]; // kali x
    }
    poly = next;
  }
  return poly; // koefisien pangkat rendah -> tinggi? lihat rsRemainder
}
function rsRemainder(data, gen) {
  // gen dari rsGenerator: indeks 0 = koefisien konstan, terakhir = 1 (x^degree)
  const degree = gen.length - 1;
  const result = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < degree; i++) {
      result[i] ^= gfMul(gen[degree - 1 - i], factor);
    }
  }
  return result;
}

function buildDataCodewords(bytes, version) {
  const [, , blocks] = TABLE[version];
  const capacityBits = blocks.reduce((s, b) => s + b, 0) * 8;
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // mode byte
  push(bytes.length, 8); // panjang (versi <= 9)
  for (const b of bytes) push(b, 8);
  // terminator + pad ke batas byte
  push(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let cw = 0;
    for (let j = 0; j < 8; j++) cw = (cw << 1) | bits[i + j];
    codewords.push(cw);
  }
  for (let pad = 0xec; codewords.length * 8 < capacityBits; pad ^= 0xec ^ 0x11) {
    codewords.push(pad);
  }
  return codewords;
}

function interleaveWithEc(dataCodewords, version) {
  const [, ecPerBlock, blockSizes] = TABLE[version];
  const gen = rsGenerator(ecPerBlock);
  const blocks = [];
  let offset = 0;
  for (const size of blockSizes) {
    const data = dataCodewords.slice(offset, offset + size);
    offset += size;
    blocks.push({ data, ec: rsRemainder(data, gen) });
  }
  const result = [];
  const maxData = Math.max(...blockSizes);
  for (let i = 0; i < maxData; i++)
    for (const b of blocks) if (i < b.data.length) result.push(b.data[i]);
  for (let i = 0; i < ecPerBlock; i++)
    for (const b of blocks) result.push(b.ec[i]);
  return result;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function formatBits(mask) {
  const data = (0b00 << 3) | mask; // level M = 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFormat(modules, isFunc, mask) {
  const size = modules.length;
  const bits = formatBits(mask);
  const set = (x, y, bit) => {
    modules[y][x] = ((bits >>> bit) & 1) !== 0;
    isFunc[y][x] = true;
  };
  for (let i = 0; i <= 5; i++) set(8, i, i);
  set(8, 7, 6);
  set(8, 8, 7);
  set(7, 8, 8);
  for (let i = 9; i < 15; i++) set(14 - i, 8, i);
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, i);
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, i);
  modules[size - 8][8] = true; // modul gelap tetap
  isFunc[size - 8][8] = true;
}

function penalty(modules) {
  const size = modules.length;
  let score = 0;
  const lines = [];
  for (let y = 0; y < size; y++) lines.push(modules[y]);
  for (let x = 0; x < size; x++) lines.push(modules.map((row) => row[x]));
  for (const line of lines) {
    // aturan 1: deretan warna sama >= 5
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    // aturan 3: pola mirip finder dengan ruang terang 4 modul
    const s = line.map((b) => (b ? "1" : "0")).join("");
    for (let i = 0; i + 11 <= size; i++) {
      const w = s.slice(i, i + 11);
      if (w === "10111010000" || w === "00001011101") score += 40;
    }
  }
  // aturan 2: blok 2x2 sewarna
  for (let y = 0; y < size - 1; y++)
    for (let x = 0; x < size - 1; x++)
      if (
        modules[y][x] === modules[y][x + 1] &&
        modules[y][x] === modules[y + 1][x] &&
        modules[y][x] === modules[y + 1][x + 1]
      )
        score += 3;
  // aturan 4: proporsi modul gelap
  let dark = 0;
  for (const row of modules) for (const b of row) if (b) dark++;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(String(text))];
  let version = 0;
  for (let vnum = 1; vnum <= 6; vnum++) {
    const capacity = TABLE[vnum][2].reduce((s, b) => s + b, 0);
    if (4 + 8 + bytes.length * 8 <= capacity * 8) {
      version = vnum;
      break;
    }
  }
  if (!version) throw new Error("Teks QR terlalu panjang (maks 106 byte).");

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunc = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFunc = (x, y, dark) => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      modules[y][x] = dark;
      isFunc[y][x] = true;
    }
  };

  // pola timing
  for (let i = 0; i < size; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }
  // finder + separator di 3 sudut
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
  }
  // pola alignment
  const centers = TABLE[version][3];
  for (const cy of centers)
    for (const cx of centers) {
      const nearFinder =
        (cx === centers[0] && cy === centers[0]) ||
        (cx === centers[0] && cy === centers[centers.length - 1]) ||
        (cx === centers[centers.length - 1] && cy === centers[0]);
      if (nearFinder) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++)
          setFunc(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  drawFormat(modules, isFunc, 0); // reservasi area format

  // tempatkan bit data (zigzag dari kanan bawah, lewati kolom 6)
  const codewords = interleaveWithEc(buildDataCodewords(bytes, version), version);
  const bits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  for (let i = 0; i < TABLE[version][4]; i++) bits.push(0); // remainder bits
  let bitIndex = 0;
  let dataCells = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunc[y][x]) {
          dataCells++;
          if (bitIndex < bits.length) modules[y][x] = bits[bitIndex++] === 1;
        }
      }
    }
  }
  if (dataCells !== bits.length || bitIndex !== bits.length) {
    throw new Error(`QR internal: sel data ${dataCells} != bit ${bits.length} (versi ${version}).`);
  }

  // pilih mask dengan penalti terendah
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const trial = modules.map((row) => row.slice());
    const trialFunc = isFunc.map((row) => row.slice());
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if (!trialFunc[y][x] && MASKS[mask](y, x)) trial[y][x] = !trial[y][x];
    drawFormat(trial, trialFunc, mask);
    const score = penalty(trial);
    if (!best || score < best.score) best = { modules: trial, mask, score };
  }
  return { size, version, mask: best.mask, modules: best.modules };
}

export function drawQr(canvas, text, scale = 8, margin = 4) {
  const { size, modules } = qrMatrix(text);
  const px = (size + margin * 2) * scale;
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = "#111827";
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      if (modules[y][x])
        ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
  return canvas;
}

export default { qrMatrix, drawQr };
