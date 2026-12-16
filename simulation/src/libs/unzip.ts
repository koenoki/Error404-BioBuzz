/**
 * Minimal ZIP reader (stored and deflated entries), enough for Maven sources jars and 3MF packages.
 * Reads the central directory, so data descriptors and odd local headers don't matter. ZIP64 (which
 * Onshape's 3MF export writes, even for small files) is read too.
 */
import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export function unzip(buf: Uint8Array): ZipEntry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // end of central directory: signature 0x06054b50, searched from the end (comment up to 64 KiB)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file (no end of central directory)");
  let count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  // ZIP64: the zip64 end-of-central-directory locator sits just before the classic record
  const loc = eocd - 20;
  if ((count === 0xffff || p === 0xffffffff) && loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
    const z = Number(dv.getBigUint64(loc + 8, true));
    if (dv.getUint32(z, true) !== 0x06064b50) throw new Error("bad zip64 end of central directory");
    count = Number(dv.getBigUint64(z + 32, true));
    p = Number(dv.getBigUint64(z + 48, true));
  }
  const out: ZipEntry[] = [];
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("bad zip central directory");
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    let local = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    // ZIP64 extra field (id 1): 8-byte values for those that are 0xffffffff, in this order
    for (let x = p + 46 + nlen; x + 4 <= p + 46 + nlen + xlen; ) {
      const id = dv.getUint16(x, true);
      const len = dv.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        const next = () => {
          const v = Number(dv.getBigUint64(q, true));
          q += 8;
          return v;
        };
        if (usize === 0xffffffff) usize = next();
        if (csize === 0xffffffff) csize = next();
        if (local === 0xffffffff) local = next();
      }
      x += 4 + len;
    }
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue;
    if (dv.getUint32(local, true) !== 0x04034b50) throw new Error(`bad zip local header for ${name}`);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = buf.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = new Uint8Array(inflateRawSync(raw));
    else throw new Error(`zip entry ${name}: compression method ${method} is not supported`);
    if (data.length !== usize) throw new Error(`zip entry ${name}: size mismatch`);
    out.push({ name, data });
  }
  return out;
}
