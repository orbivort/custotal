// RFC 4180 CSV serialisation for the audit export.
//
// Cells are user-controlled (actor names, record values), so quoting alone is not
// enough: a spreadsheet treats a cell starting with = + - @ (or a leading tab /
// carriage return) as a formula. Such cells are prefixed with a single quote,
// the conventional spreadsheet escape, so an exported trail cannot become an
// injection vector when an administrator opens it.

/** Leading characters Excel/LibreOffice interpret as the start of a formula. */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** One CSV field: null-safe, quoted when necessary, formula-guarded. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw =
    typeof value === 'string'
      ? value
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const guarded = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/**
 * Serialises rows with CRLF line endings. Pass headers to emit a header row;
 * pass none to append body rows to an already-started stream.
 */
export function toCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines: string[] = [];
  if (headers.length > 0) lines.push(headers.map(csvCell).join(','));
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '';
}
