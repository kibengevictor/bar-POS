import { promises as fs } from 'node:fs';
import net from 'node:net';
import type { PrinterConfig } from './config.js';

export interface Printer {
  readonly configured: boolean;
  readonly transport: 'network' | 'file' | 'none';
  readonly description: string;
  print(data: Uint8Array): Promise<void>;
}

function networkPrinter(config: Extract<PrinterConfig, { transport: 'network' }>): Printer {
  return {
    configured: true,
    transport: 'network',
    description: `${config.host}:${config.port}`,
    print: (data) =>
      new Promise<void>((resolve, reject) => {
        const socket = net.createConnection({ host: config.host, port: config.port });
        let settled = false;
        const finish = (error?: Error): void => {
          if (settled) {
            return;
          }
          settled = true;
          socket.destroy();
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        };

        socket.setTimeout(config.timeout_ms);
        socket.once('timeout', () => {
          finish(
            new Error(`Timed out connecting to the printer at ${config.host}:${config.port}.`),
          );
        });
        socket.once('error', (error) => {
          finish(error);
        });
        socket.once('connect', () => {
          socket.end(Buffer.from(data), () => {
            finish();
          });
        });
      }),
  };
}

function filePrinter(config: Extract<PrinterConfig, { transport: 'file' }>): Printer {
  return {
    configured: true,
    transport: 'file',
    description: config.path,
    print: async (data) => {
      await fs.writeFile(config.path, Buffer.from(data));
    },
  };
}

function missingPrinter(): Printer {
  return {
    configured: false,
    transport: 'none',
    description: 'not configured',
    print: async () => {
      throw new Error('No printer is configured for the print agent.');
    },
  };
}

export function createPrinter(config: PrinterConfig): Printer {
  if (config.transport === 'network') {
    return networkPrinter(config);
  }
  if (config.transport === 'file') {
    return filePrinter(config);
  }
  return missingPrinter();
}

export class SerialPrinter implements Printer {
  readonly configured: boolean;
  readonly transport: 'network' | 'file' | 'none';
  readonly description: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly inner: Printer) {
    this.configured = inner.configured;
    this.transport = inner.transport;
    this.description = inner.description;
  }

  print(data: Uint8Array): Promise<void> {
    const next = this.queue.then(
      () => this.inner.print(data),
      () => this.inner.print(data),
    );
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}
