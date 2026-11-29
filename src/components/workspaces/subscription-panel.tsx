'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, Check, Clock, LockKeyhole, ReceiptText, WalletCards } from 'lucide-react';
import { SUBSCRIPTION_PLANS, type SubscriptionPlanId } from '@/lib/subscription/contracts';
import type { PortalSubscription } from '@/lib/subscription/portal';
import styles from './subscription-panel.module.css';

const hour = 3_600_000;
// The entitlement schema fixes the window at exactly 240 hours from trial start.
const trialDuration = 240 * hour;
const statusLabels: Record<PortalSubscription['status'], string> = {
  trial_active: 'Free Trial',
  subscription_active: 'Active',
  expired: 'Expired',
  suspended: 'Suspended',
  unregistered: 'Unavailable',
};
const planLabels = { daily: 'Daily Access', monthly: 'Monthly Access' };
const benefits = [
  'Student portal access',
  'Authorized linked Parent portal access',
  'Manual renewal',
  'No automatic debit',
];
const formatAmount = (amount: number) => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: amount % 100 === 0 ? 0 : 2,
}).format(amount / 100);

function formatDate(value: string, timezone: string | null) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Unavailable';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: timezone ?? 'UTC', timeZoneName: 'short',
  }).format(date);
}

export function SubscriptionPanel({
  subscription,
  parent = false,
}: {
  subscription: PortalSubscription | null;
  parent?: boolean;
}) {
  const [selected, setSelected] = useState<SubscriptionPlanId>('daily');
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const status = subscription?.status ?? 'unregistered';
  const expiry = subscription?.expiresAt;
  const remaining = now !== null && expiry ? Math.max(0, Date.parse(expiry) - now) : NaN;
  const hoursLeft = Math.floor(remaining / hour);
  const remainingLabel = !Number.isFinite(hoursLeft) ? 'Unavailable'
    : remaining > 0 && hoursLeft === 0 ? 'Less than 1 hour'
      : `${Math.floor(hoursLeft / 24)}d ${hoursLeft % 24}h`;
  // An active trial has no later paid expiry, so the authorized expiry is its trial end.
  const trialEnd = Date.parse(expiry ?? '');
  const trialUsed = now !== null && status === 'trial_active' && Number.isFinite(trialEnd)
    ? Math.max(0, Math.min(trialDuration, now - (trialEnd - trialDuration))) : null;
  const plan = SUBSCRIPTION_PLANS[selected];
  const duration = (id: SubscriptionPlanId) => id === 'daily'
    ? `${SUBSCRIPTION_PLANS[id].durationHours} hours` : `${SUBSCRIPTION_PLANS[id].durationHours / 24} days`;

  return (
    <section className={styles.panel} aria-labelledby="subscription-title">
      <header className={styles.heading}>
        <h1 id="subscription-title">My Subscription</h1>
        <p>Manage your BRIGHTCAMP access and renewals.</p>
      </header>

      <section className={styles.statusCard} aria-labelledby="entitlement-title">
        <div className={styles.statusTop}>
          <div className={styles.student}>
            <span className={styles.statusIcon}><WalletCards size={24} aria-hidden="true" /></span>
            <div>
              <h2 id="entitlement-title">{subscription?.studentName ?? 'Subscription status'}</h2>
              {subscription && <p>Registration ID {subscription.registration}</p>}
            </div>
          </div>
          <span className={styles.badge} data-status={status}>{statusLabels[status]}</span>
        </div>
        <dl className={styles.metrics}>
          <div>
            <dt><Clock size={16} aria-hidden="true" /> Time remaining</dt>
            <dd>{remainingLabel}</dd>
          </div>
          <div>
            <dt><CalendarDays size={16} aria-hidden="true" /> Expiry</dt>
            <dd>{expiry ? <time dateTime={expiry}>{formatDate(expiry, subscription?.timezone ?? null)}</time> : 'Unavailable'}</dd>
          </div>
        </dl>
        {trialUsed !== null && (
          <div className={styles.progress}>
            <label htmlFor="trial-progress">Free trial used</label>
            <span>{Math.floor(trialUsed / trialDuration * 100)}%</span>
            <progress id="trial-progress" value={trialUsed} max={trialDuration} />
          </div>
        )}
        {subscription?.allowed === false && (
          <p className={styles.restricted}>
            <LockKeyhole size={16} aria-hidden="true" />
            Portal access is restricted for this Student. {parent ? 'You can switch to another linked child or sign out.' : 'For help with your account or PIN, contact your school office.'}
          </p>
        )}
        {subscription?.allowed && status === 'expired' && <p className={styles.restricted}>Your portal remains available.</p>}
        {!subscription && <p className={styles.restricted}>Subscription details are currently unavailable.</p>}
      </section>

      <div className={styles.renewal}>
        <fieldset className={styles.plans}>
          <legend>Renewal plans</legend>
          {parent && <p className={styles.planNote}>Linked Parent access is covered by the Student subscription.</p>}
          <div className={styles.planGrid}>
            {Object.values(SUBSCRIPTION_PLANS).map(option => (
              <label className={styles.plan} key={option.id}>
                <span className={styles.planTitle}>
                  <strong>{planLabels[option.id]}</strong>
                  <input type="radio" name="subscription-plan" value={option.id} checked={selected === option.id}
                    onChange={() => setSelected(option.id)} />
                </span>
                <span className={styles.price}>{formatAmount(option.amountPaise)}</span>
                <span className={styles.duration}>{duration(option.id)}</span>
                <span className={styles.benefits}>
                  {benefits.map(benefit => <span key={benefit}><Check size={14} aria-hidden="true" />{benefit}</span>)}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <section className={styles.checkout} aria-labelledby="order-title">
          <h2 id="order-title">Order summary</h2>
          <dl className={styles.summary} aria-live="polite">
            <div><dt>Selected plan</dt><dd>{planLabels[selected]}</dd></div>
            <div><dt>Duration</dt><dd>{duration(selected)}</dd></div>
            <div><dt>Total</dt><dd>{formatAmount(plan.amountPaise)}</dd></div>
          </dl>
          <div className={styles.payment}>
            <h3><LockKeyhole size={16} aria-hidden="true" /> UPI payment</h3>
            <p id="payment-availability">Online payments coming soon.</p>
            <button type="button" disabled aria-describedby="payment-availability">Pay {formatAmount(plan.amountPaise)} with UPI</button>
          </div>
        </section>
      </div>

      <section className={styles.history} aria-labelledby="history-title">
        <header>
          <h2 id="history-title">Payment history</h2>
          <p>BRIGHTCAMP subscription payments</p>
        </header>
        {subscription?.history.length ? (
          <table className={styles.historyTable} aria-labelledby="history-title">
            <thead><tr><th scope="col">Transaction reference</th><th scope="col">Date</th><th scope="col">Plan</th><th scope="col">Amount</th><th scope="col">Payment status</th></tr></thead>
            <tbody>
              {subscription.history.map(order => (
                <tr key={order.id}>
                  <td><span>Transaction reference</span>{order.id}</td>
                  <td><span>Date</span><time dateTime={order.createdAt}>{formatDate(order.createdAt, subscription.timezone)}</time></td>
                  <td><span>Plan</span>{planLabels[order.plan]}</td>
                  <td><span>Amount</span>{formatAmount(order.amountPaise)}</td>
                  <td className={styles.paymentStatus}><span>Payment status</span>{order.status.replaceAll('_', ' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className={styles.empty}>
            <ReceiptText size={24} aria-hidden="true" />
            <p>{subscription ? 'No subscription payments yet' : 'Payment history unavailable'}</p>
          </div>
        )}
      </section>
    </section>
  );
}
