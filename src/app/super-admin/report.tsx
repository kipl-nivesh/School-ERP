import type { ReactNode } from 'react';
import Form from 'next/form';
import Link from 'next/link';
import { ArrowRight, FileSearch, LockKeyhole, ShieldCheck } from 'lucide-react';
import { SUBSCRIPTION_PLANS } from '@/lib/subscription/contracts';
import { PlatformSessionControls } from './auth-forms';
import { SchoolLifecycleForm } from './school-lifecycle-form';
import type { PlatformModule } from './modules';
import styles from './platform.module.css';

type Row = Record<string, unknown>;
export type ReportQuery = { q: string; status: string; school: string; id: string; page: number; from: string | null; to: string | null };
type Column = readonly [key: string, title: string];
const zone = 'Asia/Kolkata';
const entitlement = ['trial_active', 'subscription_active', 'expired', 'unregistered', 'suspended'];
const statusText: Record<string, string> = {
  trial_active: 'Free trial', subscription_active: 'Active paid', unregistered: 'Uninitialized',
  daily: 'Daily Access', monthly: 'Monthly Access',
};
const prettify = (value: string) => statusText[value] ?? value.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
const str = (value: unknown) => typeof value === 'string' ? value : '';
const rows = (value: unknown): Row[] => Array.isArray(value) ? value : [];
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const paise = (value: unknown) => /^\d+$/.test(String(value)) ? BigInt(String(value)) : null;
const amount = (value: unknown) => {
  const n = paise(value);
  if (n === null) return 'Unavailable';
  const whole = (n / BigInt(100)).toLocaleString('en-IN');
  return '₹' + whole + (n % BigInt(100) ? '.' + (n % BigInt(100)).toString().padStart(2, '0') : '');
};
const cell = (value: unknown) => typeof value === 'number' ? value.toLocaleString('en-IN') :
  typeof value === 'string' && value ? value : 'Unavailable';
function date(value: unknown, timeZone = zone) {
  const timestamp = new Date(str(value));
  if (!Number.isFinite(timestamp.getTime())) return 'Unavailable';
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(timestamp);
}

const schoolColumns: Column[] = [['name','School'],['code','Code'],['location','Location'],['timezone','Timezone'],['created_at','Created'],['status','Status'],['students','Students'],['staff','Staff'],['admins','Admins'],['entitled','Trial or paid']];
const studentColumns: Column[] = [['student','Student'],['registration','Registration ID'],['school','School'],['class','Class'],['account_status','Account'],['status','Subscription'],['trial_ends_at','Trial expiry'],['paid_until','Paid expiry']];
const subscriptionColumns: Column[] = [['student','Student'],['registration','Registration ID'],['school','School'],['status','Status'],['trial_started_at','Trial start'],['trial_ends_at','Trial expiry'],['paid_until','Paid expiry']];
const transactionColumns: Column[] = [['transaction_id','Transaction'],['order_id','Order'],['student','Student'],['school','School'],['plan_id','Plan'],['amount_paise','Amount'],['status','Status'],['created_at','Created'],['verified_at','Verified'],['gateway_reference','Gateway reference']];
const auditColumns: Column[] = [['occurred_at','Timestamp'],['actor','Actor'],['action','Action'],['target','Target'],['detail','Details']];
const renewalColumns: Column[] = [['plan_id','Plan'],['amount_paise','Amount'],['verified_at','Verified'],['refunded_at','Refunded'],['previous_expiry','Previous expiry'],['new_expiry','New expiry']];
const schoolRevenueColumns: Column[] = [['school','School'],['collected','Collected'],['refunded','Refunded']];
const dateFields = new Set(['created_at','verified_at','occurred_at','trial_started_at','trial_ends_at','paid_until','refunded_at','previous_expiry','new_expiry']);

function valueOf(row: Row, key: string): ReactNode {
  const value = row[key];
  if (key === 'status' || key === 'account_status') return value ? <span data-tone={value} className={styles.pill}>{prettify(String(value))}</span> : 'Unavailable';
  if (key === 'plan_id') return value ? prettify(String(value)) : 'Unavailable';
  if (key === 'amount_paise' || key === 'collected' || key === 'refunded') return amount(value);
  if (dateFields.has(key)) return date(value, key.startsWith('trial_') || key === 'paid_until' ? str(row.timezone) || 'UTC' : zone);
  return cell(value);
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <section className={styles.card}><h2>{title}</h2>{children}</section>;
}

function DataTable({ title, items, columns, detail }: { title: string; items: Row[]; columns: Column[]; detail?: (row: Row) => string }) {
  return <Card title={title}>
    {items.length ? <div className={styles.tableWrap} tabIndex={0} aria-label={title + ' table'}>
      <table aria-label={title}>
        <thead><tr>{columns.map(([key, label]) => <th key={key} scope="col">{label}</th>)}</tr></thead>
        <tbody>{items.map((row, index) => <tr key={String(row.id ?? row.order_id ?? row.verified_at ?? index)}>
          {columns.map(([key], column) => <td key={key}>{detail && column === 0
            ? <Link href={detail(row)} prefetch={false}>{valueOf(row, key)}</Link> : valueOf(row, key)}</td>)}
        </tr>)}</tbody>
      </table>
    </div> : <div className={styles.empty}><FileSearch size={24} aria-hidden="true" />No matching records</div>}
  </Card>;
}

function RecordDetail({ title, row, columns }: { title: string; row: Row; columns: Column[] }) {
  return <Card title={title}><dl className={styles.details}>
    {columns.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{valueOf(row, key)}</dd></div>)}
  </dl></Card>;
}

function MetricGrid({ cards }: { cards: [string, string][] }) {
  return <div className={styles.metrics}>{cards.map(([label, value]) => <div key={label} className={styles.metric}><span>{label}</span><strong>{value}</strong></div>)}</div>;
}

function Bars({ title, points, money = false }: { title: string; points: { label: string; value: unknown; refund?: unknown }[]; money?: boolean }) {
  const parsed = points.map(p => ({ ...p, n: paise(p.value) ?? BigInt(0), r: paise(p.refund) ?? BigInt(0) }));
  const max = parsed.reduce((largest, item) => item.n > largest ? item.n : largest, BigInt(0)) || BigInt(1);
  if (parsed.length === 0) return <Card title={title}><p className={styles.muted}>No data in this period.</p></Card>;
  return <Card title={title}><ol className={styles.bars}>
    {parsed.map(({ label, n, r }) => <li key={label}>
      <span className={styles.barLabel}>{label}</span>
      <span className={styles.track} aria-hidden="true"><span style={{ width: Number(n * BigInt(10000) / max) / 100 + '%' }} /></span>
      <span>{money ? amount(n) : n.toLocaleString('en-IN')}{r > BigInt(0) && <small>{amount(r)} refunded</small>}</span>
    </li>)}
  </ol></Card>;
}

function revenueBars(revenue: Row, period: 'daily' | 'monthly') {
  return rows(revenue.series).filter(row => row.period === period).map(row => ({
    label: str(row.date).slice(period === 'daily' ? 5 : 0, period === 'daily' ? 10 : 7),
    value: row.collected, refund: row.refunded,
  }));
}

function Overview({ data }: { data: Row }) {
  const m = record(data.metrics);
  const r = record(data.revenue);
  return <>
    <MetricGrid cards={[
      ['Total schools',cell(m.schools)],['Active schools',cell(m.active_schools)],['Suspended schools',cell(m.suspended_schools)],
      ['Total students',cell(m.students)],['Free trial',cell(m.trial)],['Active paid subscriptions',cell(m.paid)],
      ['Expired subscriptions',cell(m.expired)],['Uninitialized entitlements',cell(m.uninitialized)],
      ['Verified collections',amount(r.collected)],['Collected today',amount(r.today)],['Collected this month',amount(r.month)],
    ]} />
    <div className={styles.chartGrid}>
      <Bars title="School growth" points={rows(data.growth).map(row => ({ label: str(row.month), value: row.schools }))} />
      <Bars title="Subscription distribution" points={[[ 'Free trial',m.trial],['Active paid',m.paid],['Expired',m.expired],
        ['Uninitialized',m.uninitialized],['Suspended',m.suspended]].map(([label,value]) => ({ label: String(label), value }))} />
      <Bars title="Revenue trend · last 7 days" points={revenueBars(r, 'daily').slice(-7)} money />
    </div>
    {Array.isArray(data.transactions) && <DataTable title="Recent subscription transactions" items={rows(data.transactions)} columns={transactionColumns} />}
    {Array.isArray(data.activities) && <DataTable title="Recent platform activity" items={rows(data.activities)} columns={auditColumns} />}
  </>;
}

function Analytics({ data }: { data: Row }) {
  const trial = paise(data.trial_students);
  const converted = paise(data.converted_trials);
  const conversion = trial === null || converted === null ? 'Unavailable' : trial === BigInt(0) ? '0 of 0' :
    `${converted} of ${trial} · ${Number(converted * BigInt(1000) / trial) / 10}%`;
  return <>
    <MetricGrid cards={[
      ['Today',amount(data.today)],['This month',amount(data.month)],['This year',amount(data.year)],
      ['All-time collected',amount(data.collected)],['All-time refunded',amount(data.refunded)],
      ['Trial-to-paid conversion',conversion],['Repeat verified payments',cell(data.repeat_payments)],
      ['Daily plan payments',cell(data.daily_orders)],['Monthly plan payments',cell(data.monthly_orders)],
    ]} />
    <p className={styles.notice}>Report timezone: Asia/Kolkata. Collected revenue is gross verified subscription payments. Refunds are shown separately. Gateway fees and bank settlement are unavailable.</p>
    <div className={styles.chartGrid}>
      <Bars title="Daily collections · 30 days" points={revenueBars(data, 'daily')} money />
      <Bars title="Monthly collections · 12 months" points={revenueBars(data, 'monthly')} money />
    </div>
    <DataTable title="Schools by verified collections · top 25" items={rows(data.schools)} columns={schoolRevenueColumns} />
  </>;
}

function href(module: PlatformModule, query: Partial<ReportQuery>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, String(value));
  return '/super-admin/' + module + (params.size ? '?' + params : '');
}

function Directory({ module, data, query, permissions, schoolDetail }: {
  module: PlatformModule; data: Row; query: ReportQuery; permissions: string[]; schoolDetail: Row;
}) {
  const schoolScoped = module === 'students' || module === 'subscriptions' || module === 'transactions';
  const columns = module === 'schools' ? schoolColumns : module === 'students' ? studentColumns :
    module === 'subscriptions' ? subscriptionColumns : module === 'transactions' ? transactionColumns : auditColumns;
  const statuses = module === 'schools' ? ['active', 'suspended', 'onboarding'] : module === 'transactions'
    ? ['pending', 'successful', 'failed', 'expired', 'refunded', 'unverified'] : entitlement;
  const base = href(module, {});
  if (query.id && ['schools','students','subscriptions'].includes(module)) return <>
    <Link className={styles.back} href={href(module, { ...query, id: '' })}>Back to directory</Link>
    <RecordDetail title={str(data.name) || str(data.student)}
      row={module === 'schools' ? { ...data, ...schoolDetail } : data}
      columns={module === 'schools' ? [...columns, ['email','Contact email'],['phone','Contact phone'],
        ['timezone_status','Timezone verification'],['teacher_count','Teachers'],['accountant_count','Accountants'],['parent_count','Parents']] : columns} />
    {module === 'schools' ? <>
      <Card title="Student subscription summary">
        <MetricGrid cards={entitlement.map(status => [prettify(status), cell(record(data.distribution)[status] ?? 0)])} />
      </Card>
      {schoolDetail.version ? <>
        <DataTable title={schoolDetail.staff_truncated ? 'Authorized staff · first 50' : 'Authorized staff'}
          items={rows(schoolDetail.staff_members).map(member => ({ ...member, designation: member.primary_admin === true
            ? 'Primary Admin' : member.admin_manager === true ? 'Manages school Admins' : '—' }))}
          columns={[[ 'name','Name'],['role','Role'],['designation','Designation']]} />
        <DataTable title="Status history · latest 50" items={rows(schoolDetail.history)}
          columns={[[ 'occurred_at','Time'],['actor_id','Platform actor ID'],['previous_status','Previous status'],['status','New status'],['reason','Reason']]} />
        {permissions.includes('schools.lifecycle') && (schoolDetail.status === 'active' || schoolDetail.status === 'suspended') &&
          <Card title="School access">
            <SchoolLifecycleForm school={query.id} name={str(data.name)} status={schoolDetail.status} version={str(schoolDetail.version)} />
          </Card>}
      </> : <p role="status">School contact, staff and lifecycle details are currently unavailable.</p>}
      {permissions.includes('students') && <Link className={styles.back} href={href('students', { school: str(data.id) })}>View this school’s students <ArrowRight size={16} /></Link>}
      {permissions.includes('transactions') && <Link className={styles.back} href={href('transactions', { school: str(data.id) })}>View this school’s transactions <ArrowRight size={16} /></Link>}
    </> : Array.isArray(data.renewals) &&
      <DataTable title="Verified renewal history · latest 25" items={rows(data.renewals)} columns={renewalColumns} />}
  </>;
  return <>
    {module === 'transactions' && <p className={styles.notice}><LockKeyhole size={16} aria-hidden="true" /> Payment gateway disconnected</p>}
    <Card title="Filters">
      <Form action={base} prefetch={false} className={styles.filters} key={JSON.stringify(query)}>
        {module !== 'transactions' && <label>Search<input name="q" defaultValue={query.q} placeholder={module === 'schools' ? 'Name or school code' : module === 'audit' ? 'Action or identity' : 'Name or registration ID'} maxLength={120} /></label>}
        {schoolScoped && <label>School<select aria-label="School" name="school" defaultValue={query.school}>
          <option value="">All schools</option>{rows(data.schoolOptions).map(s => <option key={str(s.id)} value={str(s.id)}>{cell(s.name)}</option>)}
        </select></label>}
        {module !== 'audit' && <label>Status<select aria-label="Status" name="status" defaultValue={query.status}><option value="">All statuses</option>
          {statuses.map(status => <option key={status} value={status}>{prettify(status)}</option>)}</select></label>}
        {module === 'transactions' && <>
          <label>From<input name="from" type="date" defaultValue={query.from ?? ''} /></label>
          <label>Through<input name="to" type="date" defaultValue={query.to ?? ''} /></label>
        </>}
        <button type="submit">Apply filters</button>
      </Form>
    </Card>
    <DataTable title={module === 'audit' ? 'Platform events' : module === 'schools' ? 'School directory' : module === 'transactions' ? 'Subscription transactions' : 'Student entitlement records'}
      items={rows(data.rows)} columns={columns}
      detail={['schools','students','subscriptions'].includes(module) ? row => href(module, { ...query, id: str(row.id), school: str(row.school_id) || query.school }) : undefined} />
    <nav className={styles.pagination} aria-label="Pagination">
      <span>Page {query.page}</span>
      {query.page > 1 && <Link prefetch={false} href={href(module, { ...query, page: query.page - 1 })}>Previous</Link>}
      {data.more === true && query.page < 10000 && <Link prefetch={false} href={href(module, { ...query, page: query.page + 1 })}>Next</Link>}
    </nav>
  </>;
}

export function PlatformReport({ module, data, query, email, permissions, schoolDetail }: {
  module: PlatformModule; data: Row; query: ReportQuery; email: string; permissions: string[]; schoolDetail?: unknown;
}) {
  if (module === 'overview') return <Overview data={data} />;
  if (module === 'analytics') return <Analytics data={data} />;
  if (module === 'settings') return <>
    <RecordDetail title="Platform configuration" row={{
      identity: 'BRIGHTCAMP Platform', timezone: data.timezone, gateway: 'Disconnected',
      enforcement: data.enforcement === false ? 'Off' : data.enforcement === true ? 'On' : 'Unavailable',
    }} columns={[[ 'identity','Platform identity'],['timezone','Reporting timezone'],['gateway','Payment gateway'],['enforcement','Subscription enforcement']]} />
    <Card title="Subscription plans">
      <MetricGrid cards={[[ 'Free trial','240 hours'], ...Object.values(SUBSCRIPTION_PLANS)
        .map(plan => [prettify(plan.id), `${amount(plan.amountPaise)} · ${plan.durationHours} hours`] as [string, string])]} />
      <p className={styles.muted}>Manual renewal. Each subscription covers the Student and authorized linked Parents.</p>
    </Card>
    <Card title="Account security">
      <p className={styles.securityStatus}><ShieldCheck size={19} aria-hidden="true" /> Active · Native AAL2 · Verified authenticator</p>
      <p className={styles.muted}>{email}</p>
      <PlatformSessionControls />
    </Card>
  </>;
  return <Directory module={module} data={data} query={query} permissions={permissions} schoolDetail={record(schoolDetail)} />;
}
