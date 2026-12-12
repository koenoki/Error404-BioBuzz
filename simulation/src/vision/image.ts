/**
 * Photo decoding (JPEG, PNG) with stb_image compiled to WebAssembly (native/stb_image), the EXIF
 * orientation applied (phones store portrait photos sideways plus a rotation tag), and box
 * downscaling.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WASM_PATH = join(import.meta.dir, "../../native/stb_image/stb_image.wasm");

export interface RgbImage {
  width: number;
  height: number;
  /** 8-bit RGB, row major. */
  rgb: Uint8Array;
}

interface Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  img_alloc(n: number): number;
  img_free(p: number): void;
  img_decode(buf: number, len: number, info: number): number;
  img_error(): number;
}

let ex: Exports | null = null;

function lib(): Exports {
  if (ex) return ex;
  const inst = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(WASM_PATH)), {});
  ex = inst.exports as unknown as Exports;
  ex._initialize();
  return ex;
}

/** Decodes a JPEG or PNG file's bytes to RGB, upright (EXIF orientation applied). */
export function decodeImage(bytes: Uint8Array): RgbImage {
  const e = lib();
  const buf = e.img_alloc(bytes.length);
  const info = e.img_alloc(12);
  try {
    new Uint8Array(e.memory.buffer, buf, bytes.length).set(bytes);
    const p = e.img_decode(buf, bytes.length, info);
    if (!p) {
      const msg = new Uint8Array(e.memory.buffer, e.img_error());
      throw new Error(`cannot decode image: ${new TextDecoder().decode(msg.subarray(0, msg.indexOf(0)))}`);
    }
    const [width, height] = new Int32Array(e.memory.buffer, info, 2);
    const rgb = new Uint8Array(e.memory.buffer, p, width! * height! * 3).slice();
    e.img_free(p);
    return orient({ width: width!, height: height!, rgb }, exifOrientation(bytes));
  } finally {
    e.img_free(buf);
    e.img_free(info);
  }
}

export function loadImage(path: string): RgbImage {
  return decodeImage(new Uint8Array(readFileSync(path)));
}

/** The EXIF orientation tag (1-8) of a JPEG; 1 (upright) when there is none. */
export function exifOrientation(b: Uint8Array): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]!;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (marker === 0xda || marker === 0xd9) break; // image data starts: no more metadata
    // APP1 "Exif\0\0" then a TIFF header
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      const t = i + 10;
      const le = b[t] === 0x49; // "II": little endian, "MM": big endian
      const u16 = (o: number) => (le ? b[t + o]! | (b[t + o + 1]! << 8) : (b[t + o]! << 8) | b[t + o + 1]!);
      const u32 = (o: number) => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2));
      const ifd = u32(4);
      const n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + 12 * k;
        if (t + e + 12 > i + 2 + len) break;
        if (u16(e) === 0x0112) {
          const v = u16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

/** Applies an EXIF orientation so the image is upright. */
export function orient(img: RgbImage, o: number): RgbImage {
  if (o <= 1 || o > 8) return img;
  const { width: w, height: h, rgb } = img;
  const swap = o >= 5;
  const W = swap ? h : w;
  const H = swap ? w : h;
  const out = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      // source pixel of output (x, y), per the EXIF definitions
      let sx: number, sy: number;
      switch (o) {
        case 2: [sx, sy] = [w - 1 - x, y]; break;
        case 3: [sx, sy] = [w - 1 - x, h - 1 - y]; break;
        case 4: [sx, sy] = [x, h - 1 - y]; break;
        case 5: [sx, sy] = [y, x]; break;
        case 6: [sx, sy] = [y, h - 1 - x]; break; // stored rotated 90 deg counter-clockwise
        case 7: [sx, sy] = [w - 1 - y, h - 1 - x]; break;
        default: [sx, sy] = [w - 1 - y, x]; break; // 8
      }
      const s = (sy * w + sx) * 3;
      const d = (y * W + x) * 3;
      out[d] = rgb[s]!;
      out[d + 1] = rgb[s + 1]!;
      out[d + 2] = rgb[s + 2]!;
    }
  return { width: W, height: H, rgb: out };
}

/** Box-filter downscale so the longer side is at most maxSide (no-op when already smaller). */
export function downscale(img: RgbImage, maxSide: number): RgbImage {
  const f = Math.ceil(Math.max(img.width, img.height) / maxSide);
  if (f <= 1) return img;
  const W = Math.floor(img.width / f);
  const H = Math.floor(img.height / f);
  const out = new Uint8Array(W * H * 3);
  const n = f * f;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += img.rgb[((y * f + dy) * img.width + x * f + dx) * 3 + c]!;
        out[(y * W + x) * 3 + c] = Math.round(s / n);
      }
  return { width: W, height: H, rgb: out };
}

/** Crops to [x0, y0, x1, y1) in pixels. */
export function crop(img: RgbImage, box: [number, number, number, number]): RgbImage {
  const x0 = Math.max(0, Math.round(box[0]));
  const y0 = Math.max(0, Math.round(box[1]));
  const x1 = Math.min(img.width, Math.round(box[2]));
  const y1 = Math.min(img.height, Math.round(box[3]));
  if (x1 <= x0 || y1 <= y0) throw new Error(`crop box ${box.join(",")} is outside the ${img.width}x${img.height} image`);
  const W = x1 - x0;
  const out = new Uint8Array(W * (y1 - y0) * 3);
  for (let y = y0; y < y1; y++) out.set(img.rgb.subarray((y * img.width + x0) * 3, (y * img.width + x1) * 3), (y - y0) * W * 3);
  return { width: W, height: y1 - y0, rgb: out };
}
