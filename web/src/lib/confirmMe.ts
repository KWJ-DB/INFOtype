/**
 * Before handing in (finishing a sitting, a 단어 round, a scan): the passkey confirms it is me.
 * (The camera face check is gone; the passkey is the only check.)
 */
import { passkeyFailure, verifyPasskey } from './api';

export async function confirmMe(): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await verifyPasskey();
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: passkeyFailure(error, '제출하지') };
  }
}
