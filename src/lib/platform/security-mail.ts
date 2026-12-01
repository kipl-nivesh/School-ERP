import 'server-only';

export async function sendPlatformSecurityMail(email: string, subject: string, textContent: string) {
  const key = process.env.PLATFORM_SECURITY_BREVO_API_KEY ?? process.env.ADDITIONAL_ADMIN_BREVO_API_KEY;
  const sender = process.env.PLATFORM_SECURITY_FROM_EMAIL ?? process.env.ADDITIONAL_ADMIN_FROM_EMAIL;
  if (!key || !sender) return false;
  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sender: { email: sender, name: 'BRIGHTCAMP' },
        to: [{ email }],
        subject: 'BRIGHTCAMP - ' + subject,
        textContent,
        tags: ['platform-security'],
      }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return false;
    const receipt: unknown = await response.json();
    return !!receipt && typeof receipt === 'object' && 'messageId' in receipt && typeof receipt.messageId === 'string';
  } catch {
    return false;
  }
}
