'use client';

import type { ReactNode } from 'react';
import { useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LockKeyhole, LogOut, Menu, ShieldCheck } from 'lucide-react';
import { isModule, modules } from './modules';
import { platformLogout } from './actions';
import styles from './platform.module.css';

export function PlatformShell({ permissions, email, children }: { permissions: string[]; email: string; children: ReactNode }) {
  const pathname = usePathname();
  const drawer = useRef<HTMLDetailsElement>(null);
  const navigation = (
    <nav aria-label="Platform modules">
      {Object.keys(modules).filter(isModule).filter(key => key === 'settings' || permissions.includes(key)).map(key => {
        const { title, icon: Icon } = modules[key];
        const href = `/super-admin/${key}`;
        return <Link key={key} href={href} prefetch={false} aria-current={pathname === href ? 'page' : undefined}
          onClick={() => { if (drawer.current) drawer.current.open = false; }}><Icon size={18} aria-hidden="true" />{title}</Link>;
      })}
    </nav>
  );
  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}><ShieldCheck size={26} aria-hidden="true" /><div>BRIGHTCAMP <small>Platform</small></div></div>
        {navigation}
        <form action={platformLogout}><button><LogOut size={17} aria-hidden="true" />Sign out</button></form>
      </aside>
      <div className={styles.workspace}>
        <header className={styles.topbar}>
          <strong>BRIGHTCAMP Platform</strong>
          <div className={styles.account}><LockKeyhole size={15} aria-hidden="true" /><span>{email}</span></div>
          <form className={styles.mobileSignout} action={platformLogout}><button>Sign out</button></form>
        </header>
        <details className={styles.mobile} ref={drawer}>
          <summary><Menu size={19} aria-hidden="true" /> Platform navigation</summary>
          {navigation}
        </details>
        <main className={styles.content}>{children}</main>
      </div>
    </div>
  );
}
