# BRIGHTCAMP School Lifecycle Management

In Super Admin → Schools, open a school from the directory and verify its permanent school code. Under School access, enter an operational reason of 3 to 500 characters, your current platform password, and a fresh authenticator code. Confirm the change and select Suspend school or Reactivate school. Keep personal information and secrets out of the reason. The reason is visible in the school’s status history and platform audit.

The `schools.lifecycle` grant authorizes status changes. The Schools reporting grant provides the directory and detail views. Migration `20261201006200_school_lifecycle.sql` assigns the lifecycle grant to the separately provisioned platform owner. Keep this grant limited to authorized operators.

Suspension blocks access through the Admin, Teacher, Accountant, Student, and Parent portals. The database revokes the school’s role contexts and matching native sessions. Other schools’ sessions on the same identity remain available. Reactivation requires a new sign-in and retains the existing state of suspended individual accounts and memberships.

The detail view shows the latest 50 lifecycle events. The platform Audit module retains the complete event trail. For legacy schools, the Primary Admin indicator is available when the original registration records identify one. A manager designation shows separately when the membership has permission to manage school Admins.

Suspension preserves academic, financial and subscription records. Trial and paid entitlement clocks continue to run. Any future policy for billing pauses, credits or payment acceptance during suspension requires separate approval. Subscription enforcement remains off, and Razorpay remains disconnected.

Previously downloaded information remains on the recipient’s device. A request already authorized when suspension commits may finish returning its response.
