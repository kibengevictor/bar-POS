import type { ChangeEvent } from 'react';

export function nullableText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function wholeNumberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function wholeNumberOrDefault(value: string, fallback: number): number {
  return wholeNumberOrNull(value) ?? fallback;
}

export function checkboxValue(event: ChangeEvent<HTMLInputElement>): boolean {
  return event.target.checked;
}
