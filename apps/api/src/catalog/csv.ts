import { AppError } from '../errors.js';

export interface CsvRecord {
  row: number;
  values: Record<string, string>;
}

export interface ParsedCsv {
  headers: string[];
  records: CsvRecord[];
}

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

export function parseCsv(text: string): ParsedCsv {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;

  const finishField = (): void => {
    row.push(field.trim());
    field = '';
  };

  const finishRecord = (): void => {
    finishField();
    const hasContent = row.some((value) => value.length > 0);
    if (hasContent) {
      rows.push(row);
    }
    row = [];
    recordStartLine = line;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (character === '\n') {
          line += 1;
        }
        field += character;
      }
      continue;
    }

    if (character === '"') {
      inQuotes = true;
      continue;
    }
    if (character === ',') {
      finishField();
      continue;
    }
    if (character === '\r') {
      if (text[index + 1] === '\n') {
        index += 1;
      }
      line += 1;
      finishRecord();
      continue;
    }
    if (character === '\n') {
      line += 1;
      finishRecord();
      continue;
    }
    field += character;
  }

  if (inQuotes) {
    throw new AppError('VALIDATION_FAILED', {
      message: `Unclosed quoted field starting on line ${recordStartLine}.`,
      details: { line: recordStartLine },
    });
  }

  if (field.length > 0 || row.length > 0) {
    finishRecord();
  }

  const headerRow = rows.shift();
  if (headerRow === undefined) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'The CSV file is empty.',
    });
  }

  const headers = headerRow.map(normalizeHeader);
  if (headers.some((header) => header.length === 0)) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'Every CSV column must have a header.',
    });
  }
  if (new Set(headers).size !== headers.length) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'CSV headers must be unique.',
    });
  }

  const records = rows.map((values, index) => {
    const mapped: Record<string, string> = {};
    for (let column = 0; column < headers.length; column += 1) {
      const header = headers[column];
      if (header !== undefined) {
        mapped[header] = values[column] ?? '';
      }
    }
    return { row: index + 2, values: mapped };
  });

  return { headers, records };
}
