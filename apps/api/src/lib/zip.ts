// Minimal, dependency-free ZIP writer for the custody export.
//
// Scope on purpose: deflate entries, UTF-8 names, 32-bit sizes. No ZIP64, no
// encryption, no directory entries — an archive larger than 4 GiB is rejected
// rather than silently truncated (see ZipArchiveOverflowError). Entries are
// streamed, so a table is never fully materialised in memory.
//
// Sizes follow the stream, so every entry uses the data-descriptor form (bit 3
// of the general-purpose flags) and the local header carries zeros; the real
// CRC-32 and sizes are appended after the compressed bytes and repeated in the
// central directory. `bytes`/`sha256` describe the *uncompressed* content so a
// reader can verify the archive after extracting it.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createDeflateRaw, crc32 } from 'node:zlib';

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;

const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8_NAMES = 0x0800;
const METHOD_DEFLATE = 8;
const VERSION_NEEDED = 20;

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

/** One finished entry, as reported to the caller (used for the manifest). */
export interface ZipEntry {
  path: string;
  /** Uncompressed size in bytes. */
  bytes: number;
  compressedBytes: number;
  crc32: number;
  /** SHA-256 of the uncompressed bytes, lowercase hex. */
  sha256: string;
}

/** Source of one entry's uncompressed bytes; produced sequentially. */
export type ZipEntrySource = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

export interface ZipWriterOptions {
  /** Destination for every chunk, in order. Must apply back-pressure. */
  write: (chunk: Uint8Array) => Promise<void>;
  /**
   * Hard ceiling for the archive, in bytes. Defaults to the 32-bit ZIP limit.
   * Exposed so tests can exercise the overflow path without producing 4 GiB.
   */
  maxBytes?: number;
}

/** The archive would exceed the 32-bit limits of the supported ZIP dialect. */
export class ZipArchiveOverflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipArchiveOverflowError';
  }
}

interface CentralEntry {
  name: Buffer;
  crc: number;
  compressedBytes: number;
  bytes: number;
  offset: number;
}

/** MS-DOS date/time pair used by both headers (local wall-clock, display only). */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dateWord = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, date: dateWord };
}

function toBuffer(chunk: Uint8Array): Buffer {
  return Buffer.isBuffer(chunk)
    ? chunk
    : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
}

export class ZipWriter {
  private readonly sink: (chunk: Uint8Array) => Promise<void>;
  private readonly maxBytes: number;
  private readonly entries: CentralEntry[] = [];
  private readonly dos = dosDateTime(new Date());
  private offset = 0;
  private closed = false;

  constructor(options: ZipWriterOptions) {
    this.sink = options.write;
    this.maxBytes = options.maxBytes ?? MAX_UINT32;
  }

  private async emit(chunk: Uint8Array): Promise<void> {
    if (this.offset + chunk.length > this.maxBytes) {
      throw new ZipArchiveOverflowError('The archive exceeds the 4 GiB limit of this format.');
    }
    this.offset += chunk.length;
    await this.sink(chunk);
  }

  /**
   * Streams one entry and returns its checksums. The producer is pulled only as
   * fast as the writer drains, which is what keeps a large table out of memory.
   */
  async addFile(path: string, source: ZipEntrySource): Promise<ZipEntry> {
    if (this.closed) throw new Error('The archive is already closed.');

    const name = Buffer.from(path, 'utf8');
    if (name.length > MAX_UINT16) throw new Error(`ZIP entry name too long: ${path}`);

    const offset = this.offset;
    const flags = FLAG_DATA_DESCRIPTOR | FLAG_UTF8_NAMES;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(METHOD_DEFLATE, 8);
    local.writeUInt16LE(this.dos.time, 10);
    local.writeUInt16LE(this.dos.date, 12);
    // CRC and sizes stay zero: they follow the data in the descriptor.
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    await this.emit(local);
    await this.emit(name);

    const deflater = createDeflateRaw();
    const pending: Buffer[] = [];
    let compressedBytes = 0;
    deflater.on('data', (chunk: Buffer) => {
      compressedBytes += chunk.length;
      pending.push(chunk);
    });

    const flush = async (): Promise<void> => {
      while (pending.length > 0) await this.emit(pending.shift()!);
    };

    const hash = createHash('sha256');
    let bytes = 0;
    let crc = 0;

    for await (const chunk of source) {
      const buffer = toBuffer(chunk);
      if (buffer.length === 0) continue;
      bytes += buffer.length;
      if (bytes > MAX_UINT32) {
        throw new ZipArchiveOverflowError(`Entry ${path} exceeds the 4 GiB limit of this format.`);
      }
      crc = crc32(buffer, crc);
      hash.update(buffer);
      if (!deflater.write(buffer)) await once(deflater, 'drain');
      await flush();
    }

    deflater.end();
    await once(deflater, 'end');
    await flush();

    if (compressedBytes > MAX_UINT32) {
      throw new ZipArchiveOverflowError(`Compressed entry ${path} exceeds the 4 GiB limit.`);
    }

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(DATA_DESCRIPTOR_SIGNATURE, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(compressedBytes, 8);
    descriptor.writeUInt32LE(bytes, 12);
    await this.emit(descriptor);

    this.entries.push({ name, crc, compressedBytes, bytes, offset });

    return { path, bytes, compressedBytes, crc32: crc, sha256: hash.digest('hex') };
  }

  /** Writes the central directory and the end-of-central-directory record. */
  async close(): Promise<void> {
    if (this.closed) return;
    if (this.entries.length > MAX_UINT16) {
      throw new ZipArchiveOverflowError('The archive contains more than 65,535 entries.');
    }
    this.closed = true;

    const centralOffset = this.offset;
    for (const entry of this.entries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
      header.writeUInt16LE(VERSION_NEEDED, 4);
      header.writeUInt16LE(VERSION_NEEDED, 6);
      header.writeUInt16LE(FLAG_DATA_DESCRIPTOR | FLAG_UTF8_NAMES, 8);
      header.writeUInt16LE(METHOD_DEFLATE, 10);
      header.writeUInt16LE(this.dos.time, 12);
      header.writeUInt16LE(this.dos.date, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.compressedBytes, 20);
      header.writeUInt32LE(entry.bytes, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(0, 30); // extra field
      header.writeUInt16LE(0, 32); // comment
      header.writeUInt16LE(0, 34); // disk number
      header.writeUInt16LE(0, 36); // internal attributes
      header.writeUInt32LE(0, 38); // external attributes
      header.writeUInt32LE(entry.offset, 42);
      await this.emit(header);
      await this.emit(entry.name);
    }

    const centralSize = this.offset - centralOffset;
    if (centralSize > MAX_UINT32) {
      throw new ZipArchiveOverflowError('The central directory exceeds the 4 GiB limit.');
    }

    const end = Buffer.alloc(22);
    end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
    end.writeUInt16LE(0, 4); // this disk
    end.writeUInt16LE(0, 6); // disk holding the central directory
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralOffset, 16);
    end.writeUInt16LE(0, 20); // comment
    await this.emit(end);
  }
}
