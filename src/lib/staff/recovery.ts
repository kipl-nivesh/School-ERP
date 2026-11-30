export const RECOVERY_FAILURE = 'Recovery could not be completed. Request a new recovery email or contact your administrator.';
export function recoveryOrigin(value: string | undefined, production: boolean): string | null {
  if (!value || value !== value.trim()) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    if (url.protocol !== 'https:' && (production || url.protocol !== 'http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname))) return null;
    return url.origin;
  } catch { return null; }
}
export interface RecoveryDependencies {
  recoveryIdentity(): Promise<string | null>;
  confirmedUser(): Promise<string | null>;
  staffScope(): Promise<{ requiresMfa: boolean } | null>;
  factors(): Promise<readonly { id: string; type: string; verified: boolean }[]>;
  verifyFactor(id: string, code: string): Promise<boolean>;
  updatePassword(password: string): Promise<boolean>;
  signOut(scope: 'local' | 'global'): Promise<boolean>;
}
/** Require signed native recovery evidence from the dedicated browser session. */
export async function completeRecovery(
  input: { password: string; confirmation: string; totp: string },
  deps: RecoveryDependencies,
  passwordLength: { min: number; max: number } = { min: 12, max: 1024 },
) {
  if (input.password.length < passwordLength.min || input.password.length > passwordLength.max ||
    /[\x00\r\n]/.test(input.password) || input.password !== input.confirmation) return { ok: false, message: RECOVERY_FAILURE };
  let recoverySession = false;
  let retryMfa = false;
  let updated = false;
  try {
    const identity = await deps.recoveryIdentity();
    recoverySession = !!identity;
    if (!identity || await deps.confirmedUser() !== identity) return { ok: false, message: RECOVERY_FAILURE };
    const scope = await deps.staffScope();
    if (!scope) return { ok: false, message: RECOVERY_FAILURE };
    const verified = (await deps.factors()).filter(f => f.verified);
    if (scope.requiresMfa && !verified.length) return { ok: false, message: RECOVERY_FAILURE };
    if (verified.length) {
      const factor = verified.find(f => f.type === 'totp');
      if (!factor) return { ok: false, message: RECOVERY_FAILURE };
      if (!/^[0-9]{6}$/.test(input.totp) || !await deps.verifyFactor(factor.id, input.totp)) {
        retryMfa = true;
        return { ok: false, message: 'Enter a current authenticator code and try again.' };
      }
    }
    if (!await deps.updatePassword(input.password)) return { ok: false, message: RECOVERY_FAILURE };
    updated = true;
    if (!await deps.signOut('global')) return { ok: false, message: 'Password changed, but session revocation could not be confirmed. Contact your administrator.' };
    return { ok: true, message: 'Password changed. Sign in again. Existing school restrictions still apply.' };
  } catch {
    return { ok: false, message: updated ? 'Password changed, but session revocation could not be confirmed. Contact your administrator.' : RECOVERY_FAILURE };
  } finally {
    if (recoverySession && !retryMfa) { try { await deps.signOut('local'); } catch { /* Never report a provider error detail. */ } }
  }
}
