'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ADMIN_NAV_GROUPS } from './admin-shell';
import './admin-shell.css';

/** Left navigation of the admin area. On narrow screens it moves above the content. */
export function AdminSidebar() {
  const pathname = usePathname();
  return (
    <aside className="admin-sidebar" aria-label="管理端导航">
      <div className="admin-sidebar-brand">
        <Link href="/">Eva 数据运营</Link>
      </div>
      <nav>
        {ADMIN_NAV_GROUPS.map((group) => (
          <div key={group.id}>
            <p className="admin-side-group">{group.label}</p>
            {group.items.map((item) => {
              const active = pathname === item.href || pathname.startsWith(item.href + '/');
              return (
                <Link
                  key={item.href + item.label}
                  href={item.href}
                  className="admin-side-link"
                  aria-current={active ? 'page' : undefined}
                >
                  <span className="admin-side-dot" aria-hidden="true" />
                  {item.label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
    </aside>
  );
}
