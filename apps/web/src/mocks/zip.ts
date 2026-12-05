// Tiny ZIP writer for the demo build only (VITE_ENABLE_MOCKS).
//
// The real API streams a deflated archive from `apps/api/src/lib/zip.ts`. The
// browser demo has no reason to compress a handful of synthetic rows, so this
// stores entries uncompressed — but it still writes a spec-correct container
// (local headers with real CRC-32 and sizes, central directory, EOCD) so the
// downloaded file opens in every unzip tool. Keeping it dependency-free matters
// here too: the mock layer must not pull a library into the demo bundle.

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;

const FLAG_UTF8_NAMES = 0x0800;
const METHOD_STORE = 0;
const VERSION_NEEDED = 20;

export interface ZipFileInput {
  path: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Assembles the files into one stored (uncompressed) ZIP blob. */
export function createZip(files: ZipFileInput[]): Blob {
  const encoder = new TextEncoder();
  const stamp = dosDateTime(new Date());
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.path);
    const crc = crc32(file.data);

    const header = new Uint8Array(30);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, LOCAL_HEADER_SIGNATURE, true);
    hv.setUint16(4, VERSION_NEEDED, true);
    hv.setUint16(6, FLAG_UTF8_NAMES, true);
    hv.setUint16(8, METHOD_STORE, true);
    hv.setUint16(10, stamp.time, true);
    hv.setUint16(12, stamp.date, true);
    hv.setUint32(14, crc, true);
    hv.setUint32(18, file.data.length, true);
    hv.setUint32(22, file.data.length, true);
    hv.setUint16(26, name.length, true);
    hv.setUint16(28, 0, true);

    local.push(header, name, file.data);

    const entry = new Uint8Array(46 + name.length);
    const cv = new DataView(entry.buffer);
    cv.setUint32(0, CENTRAL_HEADER_SIGNATURE, true);
    cv.setUint16(4, VERSION_NEEDED, true);
    cv.setUint16(6, VERSION_NEEDED, true);
    cv.setUint16(8, FLAG_UTF8_NAMES, true);
    cv.setUint16(10, METHOD_STORE, true);
    cv.setUint16(12, stamp.time, true);
    cv.setUint16(14, stamp.date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, file.data.length, true);
    cv.setUint32(24, file.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    entry.set(name, 46);
    central.push(entry);

    offset += 30 + name.length + file.data.length;
  }

  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, END_OF_CENTRAL_DIRECTORY_SIGNATURE, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const parts = [...local, ...central, end];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const buffer = new ArrayBuffer(total);
  const bytes = new Uint8Array(buffer);
  let cursor = 0;
  for (const part of parts) {
    bytes.set(part, cursor);
    cursor += part.length;
  }
  return new Blob([buffer], { type: 'application/zip' });
}
