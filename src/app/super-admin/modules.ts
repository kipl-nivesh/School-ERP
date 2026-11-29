import { Activity, BarChart3, Building2, ClipboardList, CreditCard, LayoutDashboard, Settings, UsersRound } from 'lucide-react';

export const modules = {
  overview: { title: 'Overview', icon: LayoutDashboard, description: 'Platform health, subscription activity, and verified collections.' },
  schools: { title: 'Schools', icon: Building2, description: 'School directory and entitlement statistics.' },
  students: { title: 'Students', icon: UsersRound, description: 'Student account and subscription records across schools.' },
  subscriptions: { title: 'Subscriptions', icon: Activity, description: 'Trials, paid access, expiry, and verified renewal history.' },
  transactions: { title: 'Transactions', icon: CreditCard, description: 'Subscription orders and verified payment events.' },
  analytics: { title: 'Revenue & Analytics', icon: BarChart3, description: 'Verified BRIGHTCAMP subscription collections and refunds.' },
  audit: { title: 'Audit Logs', icon: ClipboardList, description: 'Platform security events and privileged access history.' },
  settings: { title: 'Settings', icon: Settings, description: 'Platform configuration and account security.' },
};

export type PlatformModule = keyof typeof modules;
export const isModule = (name: string): name is PlatformModule => Object.hasOwn(modules, name);
