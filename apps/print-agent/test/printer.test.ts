import { promises as fs } from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPrinter, SerialPrinter, type Printer } from '../src/printer.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe('print transports', () => {
  it('writes a receipt to a file device', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'barpos-printer-'));
    const path = join(directory, 'receipt.bin');
    cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));

    const printer = createPrinter({ transport: 'file', path });
    expect(printer.configured).toBe(true);
    expect(printer.transport).toBe('file');
    await printer.print(Uint8Array.from([0x1b, 0x40, 0x41]));

    expect([...(await fs.readFile(path))]).toEqual([0x1b, 0x40, 0x41]);
  });

  it('sends bytes to a network printer', async () => {
    let receivedResolve: (data: Buffer) => void = () => undefined;
    const received = new Promise<Buffer>((resolve) => {
      receivedResolve = resolve;
    });
    const server = net.createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('end', () => receivedResolve(Buffer.concat(chunks)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () =>
        new Promise<void>((done) => {
          server.close(() => done());
        }),
    );

    const port = (server.address() as AddressInfo).port;
    const printer = createPrinter({
      transport: 'network',
      host: '127.0.0.1',
      port,
      timeout_ms: 2_000,
    });
    await printer.print(Uint8Array.from([0x1b, 0x40, 0x42]));

    expect([...(await received)]).toEqual([0x1b, 0x40, 0x42]);
  });

  it('serializes overlapping jobs', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner: Printer = {
      configured: true,
      transport: 'file',
      description: 'test',
      print: async (data) => {
        const value = data[0];
        order.push(`start-${value}`);
        if (value === 1) {
          await gate;
        }
        order.push(`end-${value}`);
      },
    };
    const printer = new SerialPrinter(inner);
    const first = printer.print(Uint8Array.from([1]));
    const second = printer.print(Uint8Array.from([2]));

    await Promise.resolve();
    expect(order).toEqual(['start-1']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
  });
});
