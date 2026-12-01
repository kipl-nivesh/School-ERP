import { notFound, redirect } from 'next/navigation';
import { isStaffUuid } from '@/lib/staff/contracts';
import { readPlatformAccess } from '@/lib/platform/server';
import { AccountSettings } from '../../account-settings';
import { isModule, modules } from '../../modules';
import { PlatformReport, type ReportQuery } from '../../report';
import styles from '../../platform.module.css';

function parseDate(value: string | string[] | undefined) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export default async function PlatformModulePage({
  params, searchParams,
}: {
  params: Promise<{ module: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await readPlatformAccess();
  if (!access) redirect('/super-admin/login');
  const { module } = await params;
  if (!isModule(module) || (module !== 'settings' && !access.identity.permissions.includes(module))) notFound();
  if (module === 'settings') {
    const account = await access.client.rpc('platform_account_settings');
    if (account.error || !account.data) return <section className={styles.card} role="alert">Account settings are unavailable.</section>;
    const invites = account.data.owner ? await access.client.rpc('platform_invitation_directory') : null;
    const settings = access.identity.permissions.includes('settings') ? await access.client.rpc('platform_read', { p_module: 'settings' }) : null;
    return <>
      <div className={styles.pageTitle}><h1>Settings</h1><p>{modules.settings.description}</p></div>
      {settings?.data && <PlatformReport module="settings" data={settings.data} query={{q:'',status:'',school:'',id:'',page:1,from:null,to:null}}
        permissions={access.identity.permissions} />}
      <AccountSettings data={account.data} invites={invites?.data ?? []} identity={access.identity} />
    </>;
  }
  const values = await searchParams;
  const query: ReportQuery = {
    q: typeof values.q === 'string' ? values.q.trim().slice(0, 120) : '',
    status: typeof values.status === 'string' ? values.status.slice(0, 32) : '',
    school: isStaffUuid(values.school) ? values.school : '',
    id: isStaffUuid(values.id) ? values.id : '',
    page: typeof values.page === 'string' && /^\d{1,5}$/.test(values.page) ? Math.max(1, Math.min(10000, Number(values.page))) : 1,
    from: parseDate(values.from),
    to: parseDate(values.to),
  };
  if (values.id !== undefined && !query.id) notFound();
  const { data, error } = await access.client.rpc('platform_read', {
    p_module: module, p_search: query.q, p_status: query.status || null, p_school: query.school || null,
    p_target: query.id || null, p_page: query.page, p_from: query.from, p_to: query.to,
  });
  if (error?.code === '42501') notFound();
  if (!error && !data && query.id) notFound();
  const schoolDetail = module === 'schools' && query.id && data && !error
    ? await access.client.rpc('platform_school_detail', { p_school: query.id })
    : null;
  return (
    <>
      <div className={styles.pageTitle}>
        <h1>{modules[module].title}</h1>
        <p>{modules[module].description}</p>
      </div>
      {error || !data ? <section className={styles.card} role="alert">Platform data is unavailable. Try refreshing the page.</section>
        : <PlatformReport module={module} data={data} query={query}
            permissions={access.identity.permissions} schoolDetail={schoolDetail?.data} />}
    </>
  );
}
