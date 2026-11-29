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

1. **Student Subscription & Free Trial System** — Phase 1 implementation and disposable trial, payment-boundary and portal checks completed. This release keeps production enforcement off. Production deployment and live route checks are tracked in the release pull request.
2. UPI Payment Gateway Integration.
3. BRIGHTCAMP Super Admin Portal.
4. New School Onboarding.
5. Final ERP Integration & Security Testing.
6. Commercial Launch.

## Phase 1 terms and rollout

Each newly admitted Student receives one 240-hour trial. The Student pays ₹1 (100 paise) for 24 hours or ₹30 (3000 paise) for 720 hours. A Student subscription covers authorized linked Parents. Renewals are manual. Future UPI payments use an app on mobile and a dynamic QR on desktop. BRIGHTCAMP owns subscription revenue, which stays separate from school fees and accounting.

The gateway phase must verify the UPI event, order, currency and exact amount server-side. Apply each verified payment once in a single transaction. Extend a current subscription from its expiry and start an expired subscription from verified activation time. A pending, failed or refunded payment cannot unlock content.

Proposed existing-Student rollout, subject to explicit owner approval. Give Students admitted before commercial activation a separate one-time 240-hour launch entitlement from activation. Preserve their original trial timestamps and grant records. Keep enforcement off until the selected UPI gateway supports ₹1 transactions, server-side verification and entitlement security tests pass, and the owner approves activation.
