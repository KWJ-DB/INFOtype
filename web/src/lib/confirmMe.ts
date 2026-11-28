/**
 * Before handing in (finishing a sitting, a 단어 round, a scan): the passkey confirms it is me.
 * (The camera face check is gone; the passkey is the only check.)
 */
import { verifyPasskey } from './api';

export async function confirmMe(): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await verifyPasskey();
    return { ok: true };
  } catch {
    return { ok: false, reason: '패스키로 확인하지 못해서 제출하지 않았어요.' };
  }
}
