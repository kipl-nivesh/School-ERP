import { registrationClient, registrationOrigin } from '@/lib/onboarding/registration-server';
import { RegistrationSetup } from './registration-setup';
import LegacyRegistrationStatus from './legacy-status';

export const dynamic = 'force-dynamic';

export default async function RegistrationStatus({ searchParams }: {
  searchParams: Promise<{ id?: string; notice?: string }>;
}) {
  const query = await searchParams;
  if (query.id) return <LegacyRegistrationStatus searchParams={Promise.resolve(query)} />;
  let view: 'resume' | 'password' | 'totp' | 'active' = 'resume';
  let code: string | undefined;
  let name: string | undefined;
  let contactEmail: string | undefined;
  let hasVerifiedFactor = false;
  let hasAal2 = false;
  if (registrationOrigin()) {
    try {
      const client = await registrationClient();
      const claims = (await client.auth.getClaims()).data?.claims;
      if (claims) {
        const recovery = (await client.rpc('self_service_school_status', { p_proof: 'recovery' })).data;
        if (recovery) {
          view = 'password';
          name = recovery.name;
          contactEmail = recovery.contactEmail;
          hasVerifiedFactor = (await client.auth.mfa.listFactors()).data?.totp.some(f => f.status === 'verified') ?? false;
        } else {
          const setup = (await client.rpc('self_service_school_status', { p_proof: 'password' })).data;
          if (setup) {
            view = setup.code ? 'active' : 'totp';
            code = setup.code ?? undefined;
            hasAal2 = claims.aal === 'aal2';
            if (view === 'totp' && setup.factor) {
              hasVerifiedFactor = (await client.auth.mfa.listFactors()).data?.totp.some(f => f.id === setup.factor && f.status === 'verified') ?? false;
            }
          }
        }
      }
    } catch { /* Public status renders a neutral resume form on unavailable sessions. */ }
  }
  return <RegistrationSetup view={view} code={code} name={name} contactEmail={contactEmail}
    hasVerifiedFactor={hasVerifiedFactor} hasAal2={hasAal2} expired={query.notice === 'expired'} />;
}
