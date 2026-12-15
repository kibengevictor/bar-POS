export type PrinterConfig =
  | { transport: 'network'; host: string; port: number; timeout_ms: number }
  | { transport: 'file'; path: string }
  | { transport: 'none' };

export interface DrawerConfig {
  pin: 0 | 1;
  on_ms: number;
  off_ms: number;
}

export interface AgentConfig {
  host: string;
  port: number;
  origins: string[];
  token: string | null;
  width: number;
  printer: PrinterConfig;
  drawer: DrawerConfig;
}

function integer(
  value: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  if (value === undefined || value.trim().length === 0) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  const host = env.PRINT_AGENT_HOST?.trim() || '127.0.0.1';
  const port = integer(env.PRINT_AGENT_PORT, 9101, 'PRINT_AGENT_PORT', 1, 65_535);
  const origins = (env.PRINT_AGENT_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  const token = env.PRINT_AGENT_TOKEN?.trim() || null;
  const width = integer(env.PRINT_AGENT_WIDTH, 48, 'PRINT_AGENT_WIDTH', 32, 64);
  const drawerPin = env.PRINT_AGENT_DRAWER_PIN?.trim() ?? '0';
  if (drawerPin !== '0' && drawerPin !== '1') {
    throw new Error('PRINT_AGENT_DRAWER_PIN must be 0 or 1.');
  }

  const printerPath = env.PRINT_AGENT_PRINTER_PATH?.trim();
  const printerHost = env.PRINT_AGENT_PRINTER_HOST?.trim();
  let printer: PrinterConfig;
  if (printerPath !== undefined && printerPath.length > 0) {
    printer = { transport: 'file', path: printerPath };
  } else if (printerHost !== undefined && printerHost.length > 0) {
    printer = {
      transport: 'network',
      host: printerHost,
      port: integer(env.PRINT_AGENT_PRINTER_PORT, 9100, 'PRINT_AGENT_PRINTER_PORT', 1, 65_535),
      timeout_ms: integer(
        env.PRINT_AGENT_PRINTER_TIMEOUT_MS,
        5_000,
        'PRINT_AGENT_PRINTER_TIMEOUT_MS',
        100,
        60_000,
      ),
    };
  } else {
    printer = { transport: 'none' };
  }

  return {
    host,
    port,
    origins,
    token,
    width,
    printer,
    drawer: {
      pin: drawerPin === '1' ? 1 : 0,
      on_ms: integer(env.PRINT_AGENT_DRAWER_ON_MS, 25, 'PRINT_AGENT_DRAWER_ON_MS', 2, 510),
      off_ms: integer(env.PRINT_AGENT_DRAWER_OFF_MS, 250, 'PRINT_AGENT_DRAWER_OFF_MS', 2, 510),
    },
  };
}
