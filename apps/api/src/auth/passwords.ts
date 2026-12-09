import { hash, verify, type Options } from '@node-rs/argon2';

const ARGON2_OPTIONS: Options = {
  algorithm: 2, // Argon2id (the enum is ambient and cannot be imported under verbatimModuleSyntax)
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

// Used only when the username does not exist, so a missing account and a wrong
// password take the same rough amount of work (prevents easy enumeration).
const DUMMY_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$cfwIuAXVRKy94h5N8J8tIA$D/I7aURmu/OcihD8BjJERNXdSzmT7j+K/RsfUAbKD+I';

export function hashSecret(secret: string): Promise<string> {
  return hash(secret, ARGON2_OPTIONS);
}

export async function verifySecret(
  hashedSecret: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (hashedSecret === null || hashedSecret === undefined) {
    await verify(DUMMY_HASH, secret).catch(() => false);
    return false;
  }

  try {
    return await verify(hashedSecret, secret);
  } catch {
    return false;
  }
}
