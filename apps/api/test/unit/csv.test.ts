// Unit tests for the RFC 4180 CSV writer used by the audit export. The export
// contains user-controlled text (actor names, record values), so quoting and the
// spreadsheet formula guard are treated as correctness, not formatting.
import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from '../../src/lib/csv.ts';

describe('csvCell', () => {
  it('leaves a plain value untouched', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell(42)).toBe('42');
    expect(csvCell(false)).toBe('false');
  });

  it('renders null and undefined as an empty field', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('quotes values containing a comma, quote or newline', () => {
    expect(csvCell('Doe, Jane')).toBe('"Doe, Jane"');
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell('line one\nline two')).toBe('"line one\nline two"');
    expect(csvCell('line one\r\nline two')).toBe('"line one\r\nline two"');
  });

  it('serializes objects as JSON and quotes the result', () => {
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });

  it('prefixes spreadsheet formulas so an export cannot execute them', () => {
    expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@handle')).toBe("'@handle");
    expect(csvCell('\tstart')).toBe("'\tstart");
    // A formula that also needs quoting gets both treatments.
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
  });
});

describe('toCsv', () => {
  it('writes a header row and CRLF line endings', () => {
    const csv = toCsv(
      ['a', 'b'],
      [
        ['1', '2'],
        ['3', '4'],
      ],
    );
    expect(csv).toBe('a,b\r\n1,2\r\n3,4\r\n');
  });

  it('omits the header line when none is supplied (streaming batches)', () => {
    expect(toCsv([], [['1', '2']])).toBe('1,2\r\n');
  });

  it('returns an empty string for an empty batch', () => {
    expect(toCsv([], [])).toBe('');
  });
});
