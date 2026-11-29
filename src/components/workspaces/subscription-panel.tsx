'use client';

import { useState } from 'react';
import { SUBSCRIPTION_PLANS, type SubscriptionPlanId } from '@/lib/subscription/contracts';
import type { PortalSubscription } from '@/lib/subscription/portal';
import styles from './subscription-panel.module.css';

const statusLabels: Record<PortalSubscription['status'], string> = {
  trial_active: 'Free trial', subscription_active: 'Active', expired: 'Expired',
  suspended: 'Suspended', unregistered: 'Trial pending',
};
const formatAmount = (amount: number) => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 0,
}).format(amount / 100);

function formatDate(value: string, timezone: string | null) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Unavailable';
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: timezone ?? 'UTC',
  }).format(date);
}

export function SubscriptionPanel({ subscription }: { subscription: PortalSubscription }) {
  const [selected, setSelected] = useState<SubscriptionPlanId>('daily');
  return (
    <section className={styles.panel} aria-labelledby="subscription-title">
      <h1 id="subscription-title">BRIGHTCAMP subscription</h1>
      <p>{subscription.studentName} · {subscription.registration}</p>
      <dl className={styles.identity}>
        <div><dt>Status</dt><dd>{statusLabels[subscription.status]}</dd></div>
        <div><dt>Expiry</dt><dd>{subscription.expiresAt
          ? formatDate(subscription.expiresAt, subscription.timezone) + ' (' + (subscription.timezone ?? 'UTC') + ')'
          : 'Unavailable'}</dd></div>
      </dl>
      <fieldset className={styles.plans}>
        <legend>Select subscription duration</legend>
        {Object.values(SUBSCRIPTION_PLANS).map(plan => (
          <label className={styles.plan} key={plan.id}>
            <input type="radio" name="subscription-plan" value={plan.id} checked={selected === plan.id}
              onChange={() => setSelected(plan.id)} />
            <strong>{plan.id === 'daily' ? '1 Day' : '30 Days'}</strong>
            <span>{formatAmount(plan.amountPaise)}</span>
          </label>
        ))}
      </fieldset>
      <p><strong>Pay using UPI</strong> · {formatAmount(SUBSCRIPTION_PLANS[selected].amountPaise)}</p>
      <p>Renewal is manual. Your subscription covers the student and all authorized linked parents.</p>
      <p className={styles.notice} role="status">Payment service is unavailable. No payment can be made here yet.</p>
      <h2>Payment history</h2>
      {subscription.history.length ? <ul>
        {subscription.history.map(order => (
          <li key={order.id}>{formatDate(order.createdAt, subscription.timezone)} · {formatAmount(order.amountPaise)} · {order.status}</li>
        ))}
      </ul> : <p>No payment orders yet.</p>}
    </section>
  );
}
