// Reads Andrea's work-app screenshot (UKG "My Calendar", month view): finds the small coloured squares
// in the 7-column grid and turns them into days. Purple = working; red, green, blue = off.
// The grid always starts on the Sunday on/before the 1st, so the month is all we need to know.
import { dayString } from '../db.js';

const COLOURS = [
  { status: 'work', rgb: [166, 120, 205] }, // purple: scheduled shift
  { status: 'off', rgb: [240, 72, 112] },   // red: day off
  { status: 'off', rgb: [108, 150, 120] },  // green: vacation / holiday
  { status: 'off', rgb: [33, 150, 200] },   // blue: holiday
];

function classify(r, g, b) {
  let best = -1, bestD = 70 * 70;
  COLOURS.forEach((c, i) => {
    const d = (r - c.rgb[0]) ** 2 + (g - c.rgb[1]) ** 2 + (b - c.rgb[2]) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

// Solid, roughly square blobs of one colour, about the size of the squares in the grid
function findSquares({ width: w, height: h, data }) {
  const cls = new Int8Array(w * h).fill(-1);
  for (let i = 0; i < w * h; i++) cls[i] = classify(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  const seen = new Uint8Array(w * h);
  const cell = (w * 0.952) / 7;
  const out = [];
  const stack = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || cls[start] < 0) continue;
    const c = cls[start];
    let n = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack.push(start); seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p - x) / w;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || seen[q] || cls[q] !== c) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        seen[q] = 1; stack.push(q);
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < cell * 0.12 || bw > cell * 0.4) continue;
    if (bh / bw < 0.75 || bh / bw > 1.33) continue;
    if (n / (bw * bh) < 0.8) continue; // outlines and round icons are not solid
    out.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, status: COLOURS[c].status });
  }
  return { squares: out, cell };
}

// image: ImageBitmap or <img>. month: "YYYY-MM". Returns [{ day, status }].
export function readScreenshot(image, month) {
  const scale = Math.min(1, 600 / image.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { squares, cell } = findSquares(ctx.getImageData(0, 0, canvas.width, canvas.height));
  if (!squares.length) return [];

  // Rows: group squares by height, then work out each group's row number from the spacing
  const ys = [...new Set(squares.map((s) => Math.round(s.y)))].sort((a, b) => a - b);
  const rows = [];
  for (const y of ys) {
    if (rows.length && y - rows[rows.length - 1].at(-1) < cell * 0.5) rows[rows.length - 1].push(y);
    else rows.push([y]);
  }
  const mids = rows.map((r) => r.reduce((a, b) => a + b, 0) / r.length);
  const guess = cell * 1.5; // cells are about 1.5 times taller than wide
  const gaps = [];
  for (let i = 1; i < mids.length; i++) {
    const g = mids[i] - mids[i - 1];
    gaps.push(g / Math.max(1, Math.round(g / guess)));
  }
  gaps.sort((a, b) => a - b);
  const rowH = gaps.length ? gaps[Math.floor(gaps.length / 2)] : guess;

  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1, 12);
  first.setDate(1 - first.getDay()); // Sunday that starts the grid
  const margin = canvas.width * 0.024;
  const found = new Map();
  for (const s of squares) {
    const col = Math.floor((s.x - margin) / cell);
    const row = Math.round((s.y - mids[0]) / rowH);
    if (col < 0 || col > 6 || row < 0 || row > 5) continue;
    const d = new Date(first);
    d.setDate(first.getDate() + row * 7 + col);
    found.set(dayString(d), s.status);
  }
  return [...found].map(([day, status]) => ({ day, status })).sort((a, b) => a.day.localeCompare(b.day));
}
