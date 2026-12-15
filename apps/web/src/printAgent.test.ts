import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PRINT_AGENT_SETTINGS,
  orderHasCashPayment,
  readPrintAgentSettings,
  validatePrintAgentUrl,
  writePrintAgentSettings,
} from './printAgent';

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: makeStorage() });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('print agent settings', () => {
  it('validates the local agent URL', () => {
    expect(validatePrintAgentUrl('')).not.toBeNull();
    expect(validatePrintAgentUrl('ftp://127.0.0.1')).not.toBeNull();
    expect(validatePrintAgentUrl('http://user:pass@127.0.0.1')).not.toBeNull();
    expect(validatePrintAgentUrl('http://127.0.0.1:9101')).toBeNull();
    expect(validatePrintAgentUrl('https://print.local')).toBeNull();
  });

  it('reads defaults, saves settings and falls back on corrupt storage', () => {
    expect(readPrintAgentSettings()).toEqual(DEFAULT_PRINT_AGENT_SETTINGS);

    const saved = {
      enabled: true,
      url: 'http://127.0.0.1:9102',
      token: 'secret',
      auto_print: true,
      open_drawer: false,
    };
    writePrintAgentSettings(saved);
    expect(readPrintAgentSettings()).toEqual(saved);

    window.localStorage.setItem('barpos.print-agent', '{bad json');
    expect(readPrintAgentSettings()).toEqual(DEFAULT_PRINT_AGENT_SETTINGS);
  });

  it('detects cash payments but ignores change rows', () => {
    expect(
      orderHasCashPayment({
        payments: [{ is_change: false, payment_method_kind: 'cash', amount: 5_000 }],
      }),
    ).toBe(true);
    expect(
      orderHasCashPayment({
        payments: [{ is_change: true, payment_method_kind: 'cash', amount: 500 }],
      }),
    ).toBe(false);
    expect(
      orderHasCashPayment({
        payments: [{ is_change: false, payment_method_kind: 'mobile_money', amount: 5_000 }],
      }),
    ).toBe(false);
  });
});
