// Generates MLV Mail icon sources from the Studio MLV logo.
// `npm run icons` writes the SVG sources here, then rasterizes them with
// `tauri icon` (app icons) and writes the small taskbar-overlay PNG directly.
import { execSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "src-tauri", "icons");
mkdirSync(out, { recursive: true });

const LOGO_WHITE = [
  "m114 93.73l1.7 1.14 2.02 0.4 2.01-0.4 1.71-1.14 77.11-77.11 1.7-1.14 2.02-0.4 2.01 0.4 1.71 1.14 1.14 1.71 0.4 2.01v140.6l-0.4 2.01-1.14 1.71-1.71 1.14-2.01 0.4h-17.1v-106.29l-64.76 64.77-1.71 1.14-2.02 0.4-2.01-0.4-1.71-1.14-85.2-85.2v-19.28l0.4-2.01 1.15-1.71 1.7-1.14 2.02-0.4 2.01 0.4 1.71 1.14z",
  "m27.76 101.84l21.53 21.52v42.45h-16.26l-2.02-0.4-1.7-1.14-1.15-1.71-0.4-2.01z",
];
const LOGO_ACCENT = [
  "m27.76 84.96v-29.66l8.21 8.21 77.53 77.53 1.7 1.14 2.02 0.4 2.01-0.4 1.71-1.14 52.82-52.82v30.83l-52.23 52.23-1.71 1.14-2.01 0.4-2.01-0.4-1.71-1.14z",
  "m113.47 187.54l1.7 1.14 2.02 0.4 2.01-0.4 1.71-1.14 52.85-52.85v30.98l-52.83 52.82-1.7 1.14-2.02 0.4-2.01-0.4-1.71-1.14-52.68-52.68v-30.92z",
];

function iconSvg({ badge = false, logoScale = 0.7 } = {}) {
  const size = 1024;
  const logo = size * logoScale;
  const offset = (size - logo) / 2;
  const s = logo / 227;
  const paths = [
    ...LOGO_WHITE.map((d) => `<path fill="#FFFFFF" fill-rule="evenodd" d="${d}"/>`),
    ...LOGO_ACCENT.map((d) => `<path fill="#E0434F" fill-rule="evenodd" d="${d}"/>`),
  ].join("");
  const dot = badge
    ? `<circle cx="790" cy="234" r="214" fill="#FFFFFF"/><circle cx="790" cy="234" r="170" fill="#E8303F"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3D1A22"/><stop offset="1" stop-color="#5A2530"/></linearGradient></defs>
<rect x="24" y="24" width="976" height="976" rx="220" fill="url(#bg)"/>
<g transform="translate(${offset} ${offset}) scale(${s})">${paths}</g>${dot}
</svg>`;
}

writeFileSync(join(out, "source.svg"), iconSvg());
writeFileSync(join(out, "tray.svg"), iconSvg({ logoScale: 0.78 }));
writeFileSync(join(out, "tray-unread.svg"), iconSvg({ logoScale: 0.78, badge: true }));

// ---- small red dot for the taskbar overlay (written as PNG directly) ----
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function dot(size) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let a = 0, white = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const d = Math.hypot((x + (sx + 0.5) / ss) / size - 0.5, (y + (sy + 0.5) / ss) / size - 0.5);
      if (d <= 0.48) { a++; if (d > 0.36) white++; }
    }
    const o = (y * size + x) * 4;
    if (a) {
      const w = white / a;
      buf[o] = Math.round(232 * (1 - w) + 255 * w);
      buf[o + 1] = Math.round(48 * (1 - w) + 255 * w);
      buf[o + 2] = Math.round(63 * (1 - w) + 255 * w);
      buf[o + 3] = Math.round((a / (ss * ss)) * 255);
    }
  }
  return png(size, buf);
}
writeFileSync(join(out, "overlay-unread.png"), dot(16));

// ---- rasterize with the Tauri CLI ----
const run = (cmd) => execSync(cmd, { cwd: root, stdio: "inherit" });
run(`npx tauri icon "${join(out, "source.svg")}" -o "${out}"`);
for (const name of ["tray", "tray-unread"]) {
  const tmp = join(out, `.${name}-tmp`);
  rmSync(tmp, { recursive: true, force: true });
  run(`npx tauri icon "${join(out, `${name}.svg`)}" -o "${tmp}" -p 32`);
  renameSync(join(tmp, "32x32.png"), join(out, `${name}.png`));
  rmSync(tmp, { recursive: true, force: true });
}
for (const dir of ["android", "ios"]) rmSync(join(out, dir), { recursive: true, force: true });
console.log("Icons written to", out);
