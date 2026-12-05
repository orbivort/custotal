// Minimal ZIP reader for tests. The custody export is written by the in-repo
// writer, so the acceptance suite has to read it back with something independent
// of that writer's code paths. This reader walks the central directory (the
// authoritative index), verifies CRC-32 and the declared sizes, and inflates
// deflate entries. It intentionally supports only the dialect the API emits:
// stored or deflated entries, no ZIP64, no encryption.
import { crc32, inflateRawSync } from 'node:zlib';

const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const MAX_UINT16 = 0xffff;

/** Extracts every entry, keyed by its UTF-8 path. */
export function unzip(archive: Buffer): Map<string, Buffer> {
  const eocd = findEndOfCentralDirectory(archive);
  const entryCount = archive.readUInt16LE(eocd + 10);
  const centralSize = archive.readUInt32LE(eocd + 12);
  const centralOffset = archive.readUInt32LE(eocd + 16);

  if (centralOffset + centralSize > archive.length) {
    throw new Error('Central directory points past the end of the archive.');
  }

  const files = new Map<string, Buffer>();
  let cursor = centralOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (archive.readUInt32LE(cursor) !== CENTRAL_HEADER_SIGNATURE) {
      throw new Error(`Entry ${index}: missing central directory signature.`);
    }

    const method = archive.readUInt16LE(cursor + 10);
    const expectedCrc = archive.readUInt32LE(cursor + 16);
    const compressedBytes = archive.readUInt32LE(cursor + 20);
    const bytes = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');

    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const payload = archive.subarray(dataStart, dataStart + compressedBytes);

    let content: Buffer;
    if (method === METHOD_STORE) content = Buffer.from(payload);
    else if (method === METHOD_DEFLATE) content = inflateRawSync(payload);
    else throw new Error(`Entry ${name}: unsupported compression method ${method}.`);

    if (content.length !== bytes) {
      throw new Error(`Entry ${name}: expected ${bytes} bytes, inflated ${content.length}.`);
    }
    if (crc32(content) !== expectedCrc) {
      throw new Error(`Entry ${name}: CRC-32 mismatch.`);
    }

    files.set(name, content);
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return files;
}

function findEndOfCentralDirectory(archive: Buffer): number {
  const earliest = Math.max(0, archive.length - 22 - MAX_UINT16);
  for (let offset = archive.length - 22; offset >= earliest; offset -= 1) {
    if (archive.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY_SIGNATURE) return offset;
  }
  throw new Error('No end-of-central-directory record found.');
}
