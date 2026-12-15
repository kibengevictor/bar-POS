import type { CatalogResponse } from '@barpos/shared';
import { useState, type ReactNode } from 'react';
import {
  checkPrintAgent,
  openCashDrawer,
  printReceiptToAgent,
  readPrintAgentSettings,
  validatePrintAgentUrl,
  writePrintAgentSettings,
  type PrintAgentSettings,
} from './printAgent';
import { buildTestPrintJob } from './printing';

type Busy = 'idle' | 'save' | 'check' | 'print' | 'drawer';

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'The print agent request failed.';
}

export function PrinterPanel({ catalog }: { catalog: CatalogResponse }): ReactNode {
  const [settings, setSettings] = useState<PrintAgentSettings>(readPrintAgentSettings);
  const [busy, setBusy] = useState<Busy>('idle');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function update(patch: Partial<PrintAgentSettings>): void {
    setSettings((current) => ({ ...current, ...patch }));
    setNotice(null);
    setError(null);
  }

  function candidate(): PrintAgentSettings {
    return { ...settings, url: settings.url.trim(), token: settings.token.trim() };
  }

  function save(): void {
    const value = candidate();
    const invalid = value.enabled ? validatePrintAgentUrl(value.url) : null;
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    writePrintAgentSettings(value);
    setSettings(value);
    setNotice('Printer settings saved on this device.');
    setError(null);
  }

  async function check(): Promise<void> {
    setBusy('check');
    setNotice(null);
    setError(null);
    try {
      const health = await checkPrintAgent({ ...candidate(), enabled: true });
      setNotice(
        health.printer.configured
          ? `Agent ${health.version} connected to ${health.printer.description}.`
          : 'Agent is reachable, but no printer is configured on it.',
      );
    } catch (checkError) {
      setError(messageFor(checkError));
    } finally {
      setBusy('idle');
    }
  }

  async function testPrint(): Promise<void> {
    setBusy('print');
    setNotice(null);
    setError(null);
    try {
      await printReceiptToAgent(buildTestPrintJob(catalog.settings), {
        ...candidate(),
        enabled: true,
      });
      setNotice('Test receipt sent to the printer.');
    } catch (printError) {
      setError(messageFor(printError));
    } finally {
      setBusy('idle');
    }
  }

  async function testDrawer(): Promise<void> {
    setBusy('drawer');
    setNotice(null);
    setError(null);
    try {
      await openCashDrawer('manual', null, { ...candidate(), enabled: true });
      setNotice('Drawer open command sent.');
    } catch (drawerError) {
      setError(messageFor(drawerError));
    } finally {
      setBusy('idle');
    }
  }

  return (
    <section className="panel form-panel printer-panel">
      <div className="panel-heading">
        <div>
          <h3>Esc/POS receipt printer</h3>
          <span className="muted">
            Optional local print agent for receipts and the cash drawer.
          </span>
        </div>
        <span className={settings.enabled ? 'pill pill-active' : 'pill pill-muted'}>
          {settings.enabled ? 'Enabled' : 'Off'}
        </span>
      </div>
      <div className="field-grid">
        <label className="field">
          <span>Agent address</span>
          <input
            type="url"
            value={settings.url}
            onChange={(event) => update({ url: event.target.value })}
            placeholder="http://127.0.0.1:9101"
          />
        </label>
        <label className="field">
          <span>Agent token (optional)</span>
          <input
            type="password"
            autoComplete="off"
            value={settings.token}
            onChange={(event) => update({ token: event.target.value })}
            placeholder="Bearer token"
          />
        </label>
      </div>
      <div className="printer-options">
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(event) => update({ enabled: event.target.checked })}
          />
          <span>Use the print agent</span>
        </label>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={settings.auto_print}
            onChange={(event) => update({ auto_print: event.target.checked })}
          />
          <span>Print receipt automatically after a sale</span>
        </label>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={settings.open_drawer}
            onChange={(event) => update({ open_drawer: event.target.checked })}
          />
          <span>Open drawer after cash sales</span>
        </label>
      </div>
      <div className="printer-actions">
        <button type="button" className="button" onClick={save} disabled={busy !== 'idle'}>
          Save printer settings
        </button>
        <button
          type="button"
          className="button"
          onClick={() => void check()}
          disabled={busy !== 'idle'}
        >
          {busy === 'check' ? 'Checking...' : 'Test connection'}
        </button>
        <button
          type="button"
          className="button"
          onClick={() => void testPrint()}
          disabled={busy !== 'idle'}
        >
          {busy === 'print' ? 'Printing...' : 'Test print'}
        </button>
        <button
          type="button"
          className="button"
          onClick={() => void testDrawer()}
          disabled={busy !== 'idle'}
        >
          {busy === 'drawer' ? 'Opening...' : 'Open drawer'}
        </button>
      </div>
      {error === null ? null : <div className="alert alert-error">{error}</div>}
      {notice === null ? null : <div className="alert alert-info">{notice}</div>}
    </section>
  );
}
