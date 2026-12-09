import { createHmac, randomBytes } from 'node:crypto';

export interface MintedToken {
  token: string;
  tokenHash: string;
}

export function hashToken(token: string, sessionSecret: string): string {
  return createHmac('sha256', sessionSecret).update(token).digest('hex');
}

export function mintToken(sessionSecret: string): MintedToken {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token, sessionSecret) };
}

export function extractBearerToken(header: string | undefined): string | null {
  if (header === undefined) {
    return null;
  }

  const match = /^Bearer ([A-Za-z0-9_-]{20,512})$/.exec(header);
  return match?.[1] ?? null;
}
