# BRIGHTCAMP master roadmap

This roadmap records the confirmed release order. The existing implementation and security requirements remain in the [architecture roadmap](architecture/IMPLEMENTATION-ROADMAP.md).

## Completed and deployed

| Capability | Verification scope |
| --- | --- |
| Core five ERP portals | Disposable authentication for all roles and production anonymous route health |
| Student registration ID | Deployed school-scoped registration and legacy lookup |
| Student and Parent PIN authentication | Disposable Student and Parent browser sign-in |
| School timezone | Deployed school-scoped timezone and date derivation |
| Additional School Admin management | Disposable invitation, AAL2, recovery, delegation and suspension. Production migration 058 and scoped bootstrap verified |

## Confirmed release order

1. Student Subscription Backend — completed and deployed in PR #21. Production enforcement remains off.
2. Subscription UI Redesign — completed and deployed in PR #22.
3. BRIGHTCAMP Super Admin Portal — deployed in PR #23.
4. New School Onboarding — deployed in PR #27. Free self-service activation requires verified primary Admin email, password setup, and native TOTP. See the [onboarding runbook](BRIGHTCAMP_SELF_SERVICE_ONBOARDING_RUNBOOK.md).
5. School Lifecycle Management — see the [operations runbook](BRIGHTCAMP_SCHOOL_LIFECYCLE_RUNBOOK.md).
6. Razorpay UPI Payment Gateway Integration.
7. Final ERP Integration & Security Testing.
8. Commercial Launch.

## Future platform account administration

- Add Super Admin account management with explicit platform permissions, native TOTP, fresh password and MFA checks for sensitive changes, session revocation, and audit records.
- Support verified email changes with proof of control of the new address, notification to the previous address, and revocation of older sessions.
- Support additional platform administrators through individually approved grants and least-privilege roles. Keep platform roles separate from school memberships.
- Support ownership transfer with explicit approval, a verified and MFA-enrolled successor, an atomic handover that preserves an active owner, and a complete audit trail.

These are follow-up capabilities. The confirmed release order above still governs New School Onboarding and Razorpay.

## Phase 1 terms and rollout

Each newly admitted Student receives one 240-hour trial. The Student pays ₹1 (100 paise) for 24 hours or ₹30 (3000 paise) for 720 hours. A Student subscription covers authorized linked Parents. Renewals are manual. Future UPI payments use an app on mobile and a dynamic QR on desktop. BRIGHTCAMP owns subscription revenue, which stays separate from school fees and accounting.

The gateway phase must verify the UPI event, order, currency and exact amount server-side. Apply each verified payment once in a single transaction. Extend a current subscription from its expiry and start an expired subscription from verified activation time. A pending, failed or refunded payment cannot unlock content.

Proposed existing-Student rollout, subject to explicit owner approval. Give Students admitted before commercial activation a separate one-time 240-hour launch entitlement from activation. Preserve their original trial timestamps and grant records. Keep enforcement off until the selected UPI gateway supports ₹1 transactions, server-side verification and entitlement security tests pass, and the owner approves activation.
