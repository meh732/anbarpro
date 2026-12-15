/**
 * High-precision zero-dependency PNG/ICO icon pipeline.
 * Reads the official AnbarMeh brand logo PNG (`public/assets/aistudio/Gemini_Generated_Image_y6zvuvy6zvuvy6zv_d56fd61c.png`
 * or `public/app-logo.png`), trims transparent margins cleanly, downsamples with area-weighted box filtering,
 * and emits identical icons for:
 *   - Web & PWA: public/app-logo.png, public/icon-192.png, public/icon-512.png, public/maskable-icon-512.png, public/favicon.ico
 *   - Electron (Server & Client): public/favicon.ico (multi-size 16/32/48/64/256), public/app-logo.png
 *   - Tauri (Server & Client): src-tauri/icons/32x32.png, 128x128.png, 128x128@2x.png, icon.png, icon.ico
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function decodePngRgba(pngBuffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (pngBuffer.length < 24 || !pngBuffer.subarray(0, 8).equals(signature)) {
    throw new Error('Invalid PNG signature');
  }

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (pos + 8 <= pngBuffer.length) {
    const len = pngBuffer.readUInt32BE(pos);
    const type = pngBuffer.subarray(pos + 4, pos + 8).toString('ascii');
    const data = pngBuffer.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const unfiltered = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    const prevOut = (y - 1) * stride;

    for (let i = 0; i < stride; i++) {
      const x = raw[rowIn + i];
      const a = i >= bpp ? unfiltered[rowOut + i - bpp] : 0;
      const b = y > 0 ? unfiltered[prevOut + i] : 0;
      const c = (y > 0 && i >= bpp) ? unfiltered[prevOut + i - bpp] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        val = (x + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c))) & 0xff;
      }
      unfiltered[rowOut + i] = val;
    }
  }

  if (bpp === 4) {
    return { width, height, rgba: unfiltered };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < unfiltered.length; i += 3, j += 4) {
    rgba[j] = unfiltered[i];
    rgba[j + 1] = unfiltered[i + 1];
    rgba[j + 2] = unfiltered[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

/**
 * Crops the transparent outer margin tightly into a centered square with balanced padding
 */
function cropSquareWithPadding(img, padRatio = 0.08) {
  const { width, height, rgba } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return img;
  }

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const baseSide = Math.max(contentW, contentH);
  const squareSide = Math.round(baseSide * (1 + padRatio * 2));
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const startX = Math.round(cx - squareSide * 0.5);
  const startY = Math.round(cy - squareSide * 0.5);

  const out = new Uint8Array(squareSide * squareSide * 4);
  for (let y = 0; y < squareSide; y++) {
    const sy = startY + y;
    if (sy < 0 || sy >= height) continue;
    for (let x = 0; x < squareSide; x++) {
      const sx = startX + x;
      if (sx < 0 || sx >= width) continue;
      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (y * squareSide + x) * 4;
      out[dstIdx] = rgba[srcIdx];
      out[dstIdx + 1] = rgba[srcIdx + 1];
      out[dstIdx + 2] = rgba[srcIdx + 2];
      out[dstIdx + 3] = rgba[srcIdx + 3];
    }
  }

  return { width: squareSide, height: squareSide, rgba: out };
}

/**
 * High-quality premultiplied-alpha area-averaging downsample
 */
function resizeRgba(img, targetSize) {
  const { width, height, rgba } = img;
  if (width === targetSize && height === targetSize) {
    return img;
  }

  const out = new Uint8Array(targetSize * targetSize * 4);
  const scaleX = width / targetSize;
  const scaleY = height / targetSize;

  for (let ty = 0; ty < targetSize; ty++) {
    const y0 = ty * scaleY;
    const y1 = Math.min(height, (ty + 1) * scaleY);
    const iy0 = Math.floor(y0);
    const iy1 = Math.min(height - 1, Math.floor(y1 - 1e-6));

    for (let tx = 0; tx < targetSize; tx++) {
      const x0 = tx * scaleX;
      const x1 = Math.min(width, (tx + 1) * scaleX);
      const ix0 = Math.floor(x0);
      const ix1 = Math.min(width - 1, Math.floor(x1 - 1e-6));

      let prSum = 0;
      let pgSum = 0;
      let pbSum = 0;
      let aSum = 0;
      let wSum = 0;

      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        if (wy <= 0) continue;
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
          if (wx <= 0) continue;
          const weight = wx * wy;
          const idx = (sy * width + sx) * 4;
          const a = rgba[idx + 3] / 255;
          prSum += rgba[idx] * a * weight;
          pgSum += rgba[idx + 1] * a * weight;
          pbSum += rgba[idx + 2] * a * weight;
          aSum += rgba[idx + 3] * weight;
          wSum += weight;
        }
      }

      const dstIdx = (ty * targetSize + tx) * 4;
      if (wSum > 0 && aSum > 0) {
        const avgA = aSum / wSum;
        const normA = avgA / 255;
        out[dstIdx] = Math.min(255, Math.round(prSum / wSum / normA));
        out[dstIdx + 1] = Math.min(255, Math.round(pgSum / wSum / normA));
        out[dstIdx + 2] = Math.min(255, Math.round(pbSum / wSum / normA));
        out[dstIdx + 3] = Math.min(255, Math.round(avgA));
      }
    }
  }

  return { width: targetSize, height: targetSize, rgba: out };
}

/**
 * Generates a clean maskable PWA icon (logo centered at 74% scale over soft slate-white backdrop)
 */
function buildMaskableIcon(squareImg, size = 512) {
  const innerSize = Math.round(size * 0.74);
  const fg = resizeRgba(squareImg, innerSize);
  const offset = Math.round((size - innerSize) * 0.5);
  const rgba = new Uint8Array(size * size * 4);

  // Clean crisp soft off-white background (#f8fafc)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 248;
    rgba[i + 1] = 250;
    rgba[i + 2] = 252;
    rgba[i + 3] = 255;
  }

  for (let y = 0; y < innerSize; y++) {
    for (let x = 0; x < innerSize; x++) {
      const sIdx = (y * innerSize + x) * 4;
      const dIdx = ((y + offset) * size + (x + offset)) * 4;
      const alpha = fg.rgba[sIdx + 3] / 255;
      rgba[dIdx] = Math.round(rgba[dIdx] * (1 - alpha) + fg.rgba[sIdx] * alpha);
      rgba[dIdx + 1] = Math.round(rgba[dIdx + 1] * (1 - alpha) + fg.rgba[sIdx + 1] * alpha);
      rgba[dIdx + 2] = Math.round(rgba[dIdx + 2] * (1 - alpha) + fg.rgba[sIdx + 2] * alpha);
      rgba[dIdx + 3] = 255;
    }
  }

  return { width: size, height: size, rgba };
}

function encodeRgbaToPngBuffer(img) {
  const { width, height, rgba } = img;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawScanlines = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    rawScanlines[rowStart] = 0;
    const srcOffset = y * width * 4;
    for (let i = 0; i < width * 4; i++) {
      rawScanlines[rowStart + 1 + i] = rgba[srcOffset + i];
    }
  }

  const compressed = zlib.deflateSync(rawScanlines, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

function createDibEntryFromImage(img) {
  const size = img.width;
  const xorSize = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andSize = andRowBytes * size;
  const headerSize = 40;
  const buf = Buffer.alloc(headerSize + xorSize + andSize, 0);

  buf.writeUInt32LE(headerSize, 0);
  buf.writeInt32LE(size, 4);
  buf.writeInt32LE(size * 2, 8);
  buf.writeUInt16LE(1, 12);
  buf.writeUInt16LE(32, 14);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(xorSize + andSize, 20);

  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const sIdx = (srcY * size + x) * 4;
      const r = img.rgba[sIdx];
      const g = img.rgba[sIdx + 1];
      const b = img.rgba[sIdx + 2];
      const a = img.rgba[sIdx + 3];

      const offset = headerSize + (y * size + x) * 4;
      buf[offset] = b;
      buf[offset + 1] = g;
      buf[offset + 2] = r;
      buf[offset + 3] = a;

      if (a < 16) {
        const andByteOffset = headerSize + xorSize + y * andRowBytes + (x >> 3);
        buf[andByteOffset] |= (0x80 >> (x & 7));
      }
    }
  }

  return buf;
}

function createWindowsIco(squareImg) {
  const sizes = [16, 32, 48, 64];
  const entries = sizes.map((sz) => ({
    width: sz,
    height: sz,
    data: createDibEntryFromImage(resizeRgba(squareImg, sz)),
  }));

  entries.push({
    width: 0,
    height: 0,
    data: encodeRgbaToPngBuffer(resizeRgba(squareImg, 256)),
  });

  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const dirEntries = Buffer.alloc(16 * count);
  let currentOffset = 6 + 16 * count;

  entries.forEach((entry, idx) => {
    const base = idx * 16;
    dirEntries[base] = entry.width;
    dirEntries[base + 1] = entry.height;
    dirEntries[base + 2] = 0;
    dirEntries[base + 3] = 0;
    dirEntries.writeUInt16LE(1, base + 4);
    dirEntries.writeUInt16LE(32, base + 6);
    dirEntries.writeUInt32LE(entry.data.length, base + 8);
    dirEntries.writeUInt32LE(currentOffset, base + 12);
    currentOffset += entry.data.length;
  });

  return Buffer.concat([header, dirEntries, ...entries.map((e) => e.data)]);
}

function syncAllWebElectronAndTauriIcons() {
  const root = process.cwd();
  const sourceCandidates = [
    path.join(root, 'public', 'assets', 'aistudio', 'Gemini_Generated_Image_y6zvuvy6zvuvy6zv_d56fd61c.png'),
    path.join(root, 'public', 'app-logo.png'),
    path.join(root, 'public', 'icon-512.png'),
  ];

  const srcPath = sourceCandidates.find((p) => fs.existsSync(p));
  if (!srcPath) {
    console.warn('[AppIcons] Source logo PNG not found; keeping existing icons.');
    return;
  }

  const decoded = decodePngRgba(fs.readFileSync(srcPath));
  const squareBase = cropSquareWithPadding(decoded, 0.08);

  const png32 = encodeRgbaToPngBuffer(resizeRgba(squareBase, 32));
  const png128 = encodeRgbaToPngBuffer(resizeRgba(squareBase, 128));
  const png192 = encodeRgbaToPngBuffer(resizeRgba(squareBase, 192));
  const png256 = encodeRgbaToPngBuffer(resizeRgba(squareBase, 256));
  const png512 = encodeRgbaToPngBuffer(resizeRgba(squareBase, 512));
  const maskable512 = encodeRgbaToPngBuffer(buildMaskableIcon(squareBase, 512));
  const icoBuf = createWindowsIco(squareBase);

  // 1. Write Tauri icons (src-tauri/icons/*) for Tauri Server & Client
  const iconsDir = path.join(root, 'src-tauri', 'icons');
  if (!fs.existsSync(iconsDir)) {
    fs.mkdirSync(iconsDir, { recursive: true });
  }
  fs.writeFileSync(path.join(iconsDir, '32x32.png'), png32);
  fs.writeFileSync(path.join(iconsDir, '128x128.png'), png128);
  fs.writeFileSync(path.join(iconsDir, '128x128@2x.png'), png256);
  fs.writeFileSync(path.join(iconsDir, 'icon.png'), png512);
  fs.writeFileSync(path.join(iconsDir, 'icon.ico'), icoBuf);

  // 2. Write Web, PWA & Electron icons (public/*)
  const publicDir = path.join(root, 'public');
  if (fs.existsSync(publicDir)) {
    fs.writeFileSync(path.join(publicDir, 'app-logo.png'), png512);
    fs.writeFileSync(path.join(publicDir, 'icon-192.png'), png192);
    fs.writeFileSync(path.join(publicDir, 'icon-512.png'), png512);
    fs.writeFileSync(path.join(publicDir, 'maskable-icon-512.png'), maskable512);
    fs.writeFileSync(path.join(publicDir, 'favicon.ico'), icoBuf);
  }

  console.log(`[AppIcons] Synced unified brand icons (Web, PWA, Electron Server/Client & Tauri) from ${path.basename(srcPath)}.`);
}

syncAllWebElectronAndTauriIcons();
