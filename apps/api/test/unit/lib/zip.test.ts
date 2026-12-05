// Unit tests for the in-repo ZIP writer. The custody export is only as
// trustworthy as the container it ships in, so these assert the things a plain
// `unzip` run would catch: readable central directory, correct CRC-32 and sizes,
// UTF-8 names, and a refusal to emit an archive beyond the 32-bit limits.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ZipArchiveOverflowError, ZipWriter } from '../../../src/lib/zip.ts';
import { unzip } from '../../support/unzip.ts';

function collector(): { chunks: Buffer[]; write: (chunk: Uint8Array) => Promise<void> } {
  const chunks: Buffer[] = [];
  return {
    chunks,
    write: async (chunk) => {
      chunks.push(Buffer.from(chunk));
    },
  };
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

async function* chunksOf(value: string, size = 7): AsyncGenerator<Uint8Array> {
  const bytes = text(value);
  for (let offset = 0; offset < bytes.length; offset += size) {
    yield bytes.subarray(offset, offset + size);
  }
}

describe('ZipWriter', () => {
  it('round trips entries with correct names, contents, sizes and checksums', async () => {
    const sink = collector();
    const zip = new ZipWriter({ write: sink.write });

    const json = '{"items":[1,2,3]}';
    const csv = 'id,name\r\n1,Alpha\r\n';
    const jsonEntry = await zip.addFile('entities/a.json', [text(json)]);
    const csvEntry = await zip.addFile('entities/a.csv', [text(csv)]);
    await zip.close();

    expect(jsonEntry.bytes).toBe(Buffer.byteLength(json));
    expect(jsonEntry.sha256).toBe(createHash('sha256').update(json).digest('hex'));
    expect(jsonEntry.compressedBytes).toBeLessThan(jsonEntry.bytes + 32);

    const archive = Buffer.concat(sink.chunks);
    const files = unzip(archive);
    expect([...files.keys()]).toEqual(['entities/a.json', 'entities/a.csv']);
    expect(files.get('entities/a.json')?.toString('utf8')).toBe(json);
    expect(files.get('entities/a.csv')?.toString('utf8')).toBe(csv);
    expect(csvEntry.bytes).toBe(Buffer.byteLength(csv));
  });

  it('streams an entry through multiple producer chunks', async () => {
    const sink = collector();
    const zip = new ZipWriter({ write: sink.write });
    const payload = 'x'.repeat(4096);

    await zip.addFile('big.txt', chunksOf(payload, 13));
    await zip.close();

    expect(unzip(Buffer.concat(sink.chunks)).get('big.txt')?.toString('utf8')).toBe(payload);
  });

  it('keeps UTF-8 entry names intact', async () => {
    const sink = collector();
    const zip = new ZipWriter({ write: sink.write });
    await zip.addFile('entities/überblick-日本.csv', [text('ok')]);
    await zip.close();

    expect([...unzip(Buffer.concat(sink.chunks)).keys()]).toEqual(['entities/überblick-日本.csv']);
  });

  it('writes an empty entry correctly', async () => {
    const sink = collector();
    const zip = new ZipWriter({ write: sink.write });
    const entry = await zip.addFile('empty.json', []);
    await zip.close();

    expect(entry.bytes).toBe(0);
    expect(entry.crc32).toBe(0);
    expect(unzip(Buffer.concat(sink.chunks)).get('empty.json')?.length).toBe(0);
  });

  it('refuses to exceed the configured ceiling instead of truncating silently', async () => {
    const sink = collector();
    const zip = new ZipWriter({ write: sink.write, maxBytes: 64 });

    await expect(zip.addFile('too-big.json', [text('y'.repeat(1024))])).rejects.toBeInstanceOf(
      ZipArchiveOverflowError,
    );
  });

  it('does not allow writing after close', async () => {
    const sink = collector();
    const zip = new ZipWriter({ write: sink.write });
    await zip.addFile('one.txt', [text('one')]);
    await zip.close();

    await expect(zip.addFile('two.txt', [text('two')])).rejects.toThrow(/closed/i);
  });
});
