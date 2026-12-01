
# BRIGHTCAMP self-service school registration

Registration is free. The primary Admin proves control of the mailbox, chooses a unique password of at least 12 characters, and verifies a native TOTP factor. The school contact email is provided for communications. It carries no ownership assertion.

1. Open /register/school, submit the school and Admin details, and open the newest verification email in the same browser. The email uses the existing Supabase password-reset template to verify the address. The callback exchanges the email code with the matching browser PKCE verifier.
2. Review the school name and contact email. Set and confirm a password after verification. Continue to native authenticator enrollment and verify a code. The application activates the school after a successful challenge.
3. Save the permanent school code. Sign in as School Admin and use the existing onboarding wizard for academic year, classes and subsequent setup. The active school is immediately available in Super Admin reporting.

Use “Resume registration” after interruption. It accepts the previously set password or requests a new verification email for the existing application. Wait at least two minutes between requests. Reopening an expired registration requires fresh email proof. A confirmed user with a verified authenticator must also verify that authenticator before changing their password. Existing unrelated accounts receive no automatic membership.

## Deployment

- Require migration 060, a verified fresh production backup, and a complete disposable email and native MFA test. Confirm `AUTH_APP_ORIGIN`, the existing server-only service-role configuration, and the exact `/register/school/callback` Supabase redirect on the canonical application origin. Preserve the existing SMTP configuration and email templates.
- Apply migration 061 before deploying the application that uses the new RPCs. The old public registration form cannot submit during the brief interval after migration and before app deployment. Legacy registration records and authorized operator status and review remain available. Production smoke checks use read-only GET requests and anonymous authorization checks.
- The private application record expires after 24 hours. School codes are assigned only at activation. The server enforces two-minute resend spacing and hourly source and address limits. The public form has a honeypot. Vercel's trusted forwarded-IP header supplies the source bucket. Requests without a trusted source share a conservative fallback bucket.
- Operators may review old pending records and call `app_private.purge_abandoned_school_registration(uuid)` for eligible abandoned attempts. It removes only applications expired at least seven days with no verified email and no provisioned school. A candidate Auth user must be unconfirmed, marked by this registration, and have no profile, platform grant, session or factors. Confirmed and existing school accounts require separate review.
- Activation rejects identical normalized school name and contact-email pairs already present in school settings. Different contact details may describe the same institution. Verifying institutional ownership independently requires a separate business process.
- Approved Terms of Service and Privacy Policy documents are a commercial-launch dependency. The registration form currently links to no unpublished legal pages.
