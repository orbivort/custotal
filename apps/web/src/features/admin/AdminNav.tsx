import { NavLink } from 'react-router';

// Labels are shared verbatim with the rail's Admin group (components/Sidebar),
// so the same destination is never named twice differently. The selected state
// here is an underline rather than the rail's tinted row on purpose: these are
// peer tabs within one section, and the system reserves the tinted row plus
// marker for "which section of the app am I in".
const adminTabs = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/users', label: 'Users & roles' },
  { to: '/admin/stages', label: 'Pipeline stages' },
  { to: '/admin/import', label: 'CSV import' },
  { to: '/admin/recover', label: 'Recovery' },
  { to: '/admin/audit', label: 'Audit trail' },
];

export function AdminNav() {
  return (
    <nav className="flex gap-1 overflow-x-auto border-b hairline" aria-label="Admin sections">
      {adminTabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) =>
            `whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${
              isActive
                ? 'border-forest font-medium text-forest'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`
          }
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
