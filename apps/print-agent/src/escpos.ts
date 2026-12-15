import { formatUgx, type PrintReceiptJob } from '@barpos/shared';

const ESC = 0x1b;
const GS = 0x1d;

type Alignment = 'left' | 'center' | 'right';

const ALIGNMENT: Record<Alignment, number> = {
  left: 0,
  center: 1,
  right: 2,
};

class EscPosBuilder {
  private readonly chunks: Buffer[] = [];

  raw(...values: number[]): this {
    this.chunks.push(Buffer.from(values));
    return this;
  }

  text(value: string): this {
    this.chunks.push(Buffer.from(sanitizeText(value), 'latin1'));
    return this;
  }

  line(value = ''): this {
    return this.text(value).raw(0x0a);
  }

  init(): this {
    return this.raw(ESC, 0x40);
  }

  align(value: Alignment): this {
    return this.raw(ESC, 0x61, ALIGNMENT[value]);
  }

  bold(value: boolean): this {
    return this.raw(ESC, 0x45, value ? 1 : 0);
  }

  doubleSize(value: boolean): this {
    return this.raw(GS, 0x21, value ? 0x11 : 0x00);
  }

  feed(lines: number): this {
    return this.raw(ESC, 0x64, Math.max(0, Math.min(255, lines)));
  }

  cut(): this {
    return this.raw(GS, 0x56, 0x42, 0x00);
  }

  build(): Uint8Array {
    return Buffer.concat(this.chunks);
  }
}

export function sanitizeText(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
}

export function wrapText(value: string, width: number): string[] {
  const max = Math.max(1, width);
  const text = sanitizeText(value).trim();
  if (text.length === 0) {
    return [''];
  }

  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/)) {
    if (word.length > max) {
      if (current.length > 0) {
        lines.push(current);
      }
      let rest = word;
      while (rest.length > max) {
        lines.push(rest.slice(0, max));
        rest = rest.slice(max);
      }
      current = rest;
      continue;
    }
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (candidate.length <= max) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0 || lines.length === 0) {
    lines.push(current);
  }
  return lines;
}

export function twoColumns(left: string, right: string, width: number): string[] {
  const safeLeft = sanitizeText(left);
  const safeRight = sanitizeText(right);
  if (safeLeft.length + safeRight.length + 1 <= width) {
    return [safeLeft + ' '.repeat(width - safeLeft.length - safeRight.length) + safeRight];
  }

  const lines = wrapText(safeLeft, width);
  const last = lines.pop() ?? '';
  if (last.length + safeRight.length + 1 <= width) {
    lines.push(last + ' '.repeat(width - last.length - safeRight.length) + safeRight);
    return lines;
  }
  lines.push(last);
  lines.push(safeRight.padStart(width));
  return lines;
}

function divider(width: number): string {
  return '-'.repeat(width);
}

function formatDateTime(value: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return sanitizeText(value);
  }
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString('en-GB');
  }
}

function titleFor(job: PrintReceiptJob): string {
  if (job.kind === 'refund') {
    return 'REFUND RECEIPT';
  }
  if (job.kind === 'test') {
    return 'PRINTER TEST';
  }
  return job.is_queued ? 'SALE RECEIPT - QUEUED' : 'SALE RECEIPT';
}

function writeHeader(builder: EscPosBuilder, job: PrintReceiptJob, width: number): void {
  const heading = job.business.receipt_header ?? job.business.name;
  builder.align('center').bold(true).doubleSize(true);
  for (const line of wrapText(heading, Math.max(8, Math.floor(width / 2)))) {
    builder.line(line);
  }
  builder.doubleSize(false).bold(false);
  for (const line of wrapText(job.business.name, width)) {
    if (line !== heading) {
      builder.line(line);
    }
  }
  if (job.business.address !== null) {
    for (const line of wrapText(job.business.address, width)) {
      builder.line(line);
    }
  }
  if (job.business.phone !== null) {
    builder.line(`Tel: ${job.business.phone}`);
  }
  if (job.business.tin !== null) {
    builder.line(`TIN: ${job.business.tin}`);
  }
  builder.line(divider(width));
}

function writeMetadata(builder: EscPosBuilder, job: PrintReceiptJob, width: number): void {
  builder.align('left').bold(true).line(titleFor(job)).bold(false);
  builder.line(`Receipt : ${job.receipt_no ?? '-'}`);
  builder.line(`Date    : ${formatDateTime(job.created_at, job.business.timezone)}`);
  builder.line(`Cashier : ${job.cashier_name}`);
  builder.line(`Register: ${job.register_name}`);
  if (job.table_label !== null) {
    builder.line(`Table   : ${job.table_label}`);
  }
  if (job.original_receipt_no !== null) {
    builder.line(`Original: ${job.original_receipt_no}`);
  }
  if (job.is_queued) {
    builder.line('LOCAL RECEIPT - NOT YET SYNCED');
  }
  builder.line(divider(width));
}

function writeLines(builder: EscPosBuilder, job: PrintReceiptJob, width: number): void {
  if (job.lines.length === 0) {
    return;
  }
  for (const line of job.lines) {
    for (const textLine of wrapText(line.name, width)) {
      builder.line(textLine);
    }
    const quantity = `  ${line.qty} x ${formatUgx(line.unit_price)}`;
    for (const row of twoColumns(quantity, formatUgx(line.line_total), width)) {
      builder.line(row);
    }
    if (line.note !== null) {
      for (const noteLine of wrapText(`  note: ${line.note}`, width)) {
        builder.line(noteLine);
      }
    }
  }
  builder.line(divider(width));
}

function writeTotals(builder: EscPosBuilder, job: PrintReceiptJob, width: number): void {
  if (job.totals.discount_total > 0) {
    for (const row of twoColumns('Discount', `-${formatUgx(job.totals.discount_total)}`, width)) {
      builder.line(row);
    }
  }
  builder.bold(true);
  for (const row of twoColumns(
    job.kind === 'refund' ? 'Refund total' : 'Total',
    formatUgx(job.totals.total),
    width,
  )) {
    builder.line(row);
  }
  builder.bold(false);
  for (const row of twoColumns('Tax included', formatUgx(job.totals.tax_total), width)) {
    builder.line(row);
  }
  if (job.kind !== 'refund') {
    for (const row of twoColumns('Paid', formatUgx(job.totals.paid_total), width)) {
      builder.line(row);
    }
    for (const row of twoColumns('Change', formatUgx(job.totals.change_total), width)) {
      builder.line(row);
    }
  }
}

function writePayments(builder: EscPosBuilder, job: PrintReceiptJob, width: number): void {
  if (job.payments.length === 0) {
    return;
  }
  builder.line(divider(width)).bold(true).line('Payments').bold(false);
  for (const payment of job.payments) {
    const label =
      payment.reference === null
        ? payment.is_change
          ? 'Change'
          : payment.method_name
        : `${payment.is_change ? 'Change' : payment.method_name} (${payment.reference})`;
    for (const row of twoColumns(label, formatUgx(payment.amount), width)) {
      builder.line(row);
    }
  }
}

function writeFooter(builder: EscPosBuilder, job: PrintReceiptJob, width: number): void {
  if (job.refund_reason !== null) {
    builder.line(divider(width));
    for (const line of wrapText(`Refund reason: ${job.refund_reason}`, width)) {
      builder.line(line);
    }
  }
  builder.line(divider(width)).align('center');
  for (const line of wrapText(job.business.receipt_footer ?? 'Thank you.', width)) {
    builder.line(line);
  }
  if (job.is_queued) {
    for (const line of wrapText('Official receipt follows after sync.', width)) {
      builder.line(line);
    }
  }
  if (job.receipt_no !== null) {
    builder.line(job.receipt_no);
  }
  builder.align('left');
}

export function buildReceipt(job: PrintReceiptJob, width = 48): Uint8Array {
  const builder = new EscPosBuilder().init();
  writeHeader(builder, job, width);
  if (job.kind === 'test') {
    builder.align('center').bold(true).line('PRINTER TEST').bold(false);
    for (const line of wrapText('If you can read this, the printer is working.', width)) {
      builder.line(line);
    }
    for (const line of wrapText(`Paper width: ${width} characters`, width)) {
      builder.line(line);
    }
  } else {
    writeMetadata(builder, job, width);
    writeLines(builder, job, width);
    writeTotals(builder, job, width);
    writePayments(builder, job, width);
    writeFooter(builder, job, width);
  }
  builder.feed(4).cut();
  return builder.build();
}

export function buildDrawerKick(pin: 0 | 1 = 0, onMs = 25, offMs = 250): Uint8Array {
  const on = Math.max(1, Math.min(255, Math.round(onMs / 2)));
  const off = Math.max(1, Math.min(255, Math.round(offMs / 2)));
  return new EscPosBuilder().init().raw(ESC, 0x70, pin, on, off).build();
}
