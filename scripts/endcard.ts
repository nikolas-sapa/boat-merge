// scripts/endcard.ts — renders the boat-merge end card as a 1920x1080 PNG.
//
// Reproducible: stdlib only (node:zlib for DEFLATE), no image libraries, no
// fonts — text is a hand-built 5x7 bitmap font, boats are procedural
// silhouettes, the ocean-blue field is a gradient under ordered (Bayer)
// dithering, the same visual family as the forkatlas end card.
//
// Run:  node scripts/endcard.ts [outPath]
// Out:  docs/endcard-blue-boats-text.png (default)

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const W = 1920;
const H = 1080;

// --- image buffer (RGB) -----------------------------------------------------

const px = new Uint8Array(W * H * 3);

function set(x: number, y: number, r: number, g: number, b: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = r;
  px[i + 1] = g;
  px[i + 2] = b;
}

// Deterministic PRNG for stars (reproducible output, no Math.random).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- background: ocean-blue gradient, dithered -------------------------------

const HORIZON = Math.floor(H * 0.62);
const SKY_TOP = [10, 26, 58]; // deep night blue
const SKY_BOTTOM = [26, 62, 116];
const SEA_TOP = [18, 44, 88];
const SEA_BOTTOM = [8, 20, 44];

// 4x4 Bayer matrix for ordered dithering.
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function bayer(x: number, y: number): number {
  return BAYER[y & 3]![x & 3]!;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function ditheredBackground(): void {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Base gradient.
      let c: number[];
      if (y < HORIZON) {
        const t = y / HORIZON;
        c = [
          lerp(SKY_TOP[0]!, SKY_BOTTOM[0]!, t),
          lerp(SKY_TOP[1]!, SKY_BOTTOM[1]!, t),
          lerp(SKY_TOP[2]!, SKY_BOTTOM[2]!, t),
        ];
      } else {
        const t = (y - HORIZON) / (H - HORIZON);
        c = [
          lerp(SEA_TOP[0]!, SEA_BOTTOM[0]!, t),
          lerp(SEA_TOP[1]!, SEA_BOTTOM[1]!, t),
          lerp(SEA_TOP[2]!, SEA_BOTTOM[2]!, t),
        ];
      }
      // Ordered dither: quantize to a subtle 4-level band, jitter with Bayer.
      const d = (bayer(x, y) / 16 - 0.5) * 10;
      const q = (v: number): number => Math.max(0, Math.min(255, Math.round((v + d) / 6) * 6));
      set(x, y, q(c[0]!), q(c[1]!), q(c[2]!));
    }
  }
}

// --- stars -------------------------------------------------------------------

function stars(): void {
  const rnd = mulberry32(20261217);
  for (let i = 0; i < 140; i++) {
    const x = Math.floor(rnd() * W);
    const y = Math.floor(rnd() * HORIZON * 0.9);
    const bright = 120 + Math.floor(rnd() * 100);
    set(x, y, bright, bright, Math.min(255, bright + 40));
  }
}

// --- boats: procedural silhouettes with dithered reflections ------------------

function fillRect(x0: number, y0: number, w: number, h: number, c: number[]): void {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, c[0]!, c[1]!, c[2]!);
}

function fillTri(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, c: number[]): void {
  const minY = Math.min(y0, y1, y2);
  const maxY = Math.max(y0, y1, y2);
  const minX = Math.min(x0, x1, x2);
  const maxX = Math.max(x0, x1, x2);
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const w0 = ((x1 - x) * (y2 - y) - (x2 - x) * (y1 - y)) / area;
      const w1 = ((x2 - x) * (y0 - y) - (x0 - x) * (y2 - y)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) set(x, y, c[0]!, c[1]!, c[2]!);
    }
  }
}

function drawBoat(cx: number, waterline: number, scale: number, hull: number[], sail: number[]): void {
  const hullW = 14 * scale;
  const hullH = 3 * scale;
  // Hull: a trapezoid narrowing downward.
  fillTri(cx - hullW, waterline - hullH, cx + hullW, waterline - hullH, cx + Math.floor(hullW * 0.6), waterline, hull);
  fillTri(cx - hullW, waterline - hullH, cx + Math.floor(hullW * 0.6), waterline, cx - Math.floor(hullW * 0.6), waterline, hull);
  // Mast.
  const mastH = 13 * scale;
  fillRect(cx, waterline - hullH - mastH, Math.max(1, scale), mastH, hull);
  // Main sail (right of mast) and jib (left).
  fillTri(cx + scale, waterline - hullH - mastH, cx + scale, waterline - hullH, cx + 8 * scale, waterline - hullH, sail);
  fillTri(cx, waterline - hullH - Math.floor(mastH * 0.8), cx, waterline - hullH, cx - 6 * scale, waterline - hullH, sail);
  // Dithered reflection below the waterline: every other row, fading out.
  for (let dy = 1; dy <= 5 * scale; dy++) {
    if (dy % 2 === 0) continue;
    const fade = 1 - dy / (5 * scale);
    const c = [Math.floor(SEA_TOP[0]! * (1 - fade) + hull[0]! * fade * 0.5), SEA_TOP[1]!, SEA_TOP[2]!];
    const w = Math.floor(hullW * (1 - dy / (7 * scale)));
    fillRect(cx - w, waterline + dy, w * 2, 1, c);
  }
}

function boats(): void {
  const HULL = [12, 16, 22];
  const SAIL = [222, 216, 196];
  drawBoat(Math.floor(W * 0.3), HORIZON + 2, 3, HULL, SAIL);
  drawBoat(Math.floor(W * 0.52), HORIZON + 2, 4, HULL, SAIL);
  drawBoat(Math.floor(W * 0.72), HORIZON + 2, 2, HULL, SAIL);
  // Moon, dithered edge, upper right.
  const mx = Math.floor(W * 0.84);
  const my = Math.floor(H * 0.16);
  const r = 46;
  for (let y = my - r; y <= my + r; y++) {
    for (let x = mx - r; x <= mx + r; x++) {
      const d2 = (x - mx) ** 2 + (y - my) ** 2;
      const edge = d2 <= (r - 2) ** 2 || (d2 <= r * r && bayer(x, y) < 8);
      if (edge) set(x, y, 232, 228, 208);
    }
  }
}

// --- text: 5x7 bitmap font (lowercase, the characters we need) ----------------

// Rows top-to-bottom, '#' = ink. Hand-built; readable at 6x scale.
const FONT: Record<string, string[]> = {
  a: [".....", ".###.", "...#.", ".###.", "#..#.", "#..#.", ".####"],
  b: ["#....", "#....", "####.", "#..#.", "#..#.", "#..#.", "####."],
  c: [".....", ".###.", "#....", "#....", "#....", ".###.", "....."],
  e: [".....", ".###.", "#..#.", "####.", "#....", "#....", ".###."],
  g: [".....", ".###.", "#..#.", "#..#.", ".###.", "..##.", ".##.."],
  h: ["#....", "#....", "####.", "#..#.", "#..#.", "#..#.", "#..#."],
  i: [".#...", ".....", ".#...", ".#...", ".#...", ".#...", ".#..."],
  l: [".#...", ".#...", ".#...", ".#...", ".#...", ".#...", ".#..."],
  n: [".....", "####.", "#..#.", "#..#.", "#..#.", "#..#.", "#..#."],
  p: [".....", "####.", "#..#.", "#..#.", "####.", "#....", "#...."],
  r: [".....", "#.##.", "##..#", "#....", "#....", "#....", "#...."],
  s: [".....", ".###.", "#....", ".###.", "...#.", "#..#.", ".###."],
  t: [".#...", ".#...", "####.", ".#...", ".#...", ".#...", "..##."],
  u: [".....", "#..#.", "#..#.", "#..#.", "#..#.", "#..#.", ".###."],
  v: [".....", "#...#", "#...#", "#...#", ".#.#.", ".#.#.", "..#.."],
  y: [".....", "#...#", "#...#", ".#.#.", "..#..", "..#..", ".#..."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};

const TEXT = "please give this guy an internship";

function measureText(text: string, scale: number, tracking: number): number {
  return text.length * (5 * scale + tracking) - tracking;
}

function drawText(text: string, centerX: number, topY: number, scale: number, color: number[], shadow: number[] | null): void {
  const tracking = 2 * scale;
  const startX = centerX - Math.floor(measureText(text, scale, tracking) / 2);
  let cursor = startX;
  for (const ch of text) {
    const glyph = FONT[ch];
    if (!glyph) {
      cursor += 5 * scale + tracking;
      continue;
    }
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy]![gx] !== "#") continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const x = cursor + gx * scale + sx;
            const y = topY + gy * scale + sy;
            if (shadow) set(x + scale, y + scale, shadow[0]!, shadow[1]!, shadow[2]!);
            set(x, y, color[0]!, color[1]!, color[2]!);
          }
        }
      }
    }
    cursor += 5 * scale + tracking;
  }
}

// --- PNG encoder (stdlib: node:zlib only) -------------------------------------

const CRC_TABLE: number[] = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, data.length);
  const body = new Uint8Array(type.length + data.length);
  for (let i = 0; i < type.length; i++) body[i] = type.charCodeAt(i);
  body.set(data, type.length);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(body));
  const out = new Uint8Array(len.length + body.length + crc.length);
  out.set(len, 0);
  out.set(body, 4);
  out.set(crc, 4 + body.length);
  return out;
}

function encodePng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  // filter 0 rows: one filter byte per scanline + 3 bytes/px
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * stride + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// --- compose --------------------------------------------------------------------

ditheredBackground();
stars();
boats();
// Text near the bottom, 6x scale: ~34 chars x 36px ≈ 1220px wide, centered.
drawText(TEXT, Math.floor(W / 2), Math.floor(H * 0.86), 6, [240, 238, 226], [6, 14, 30]);

const outPath = process.argv[2] ?? resolve(import.meta.dirname ?? ".", "..", "docs", "endcard-blue-boats-text.png");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, encodePng(W, H, px));
console.log(`wrote ${outPath} (${W}x${H})`);
