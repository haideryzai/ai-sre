import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';

const nav = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/chat', label: 'AI Chat', end: false },
  { to: '/metrics', label: 'Metrics', end: false },
  { to: '/incidents', label: 'Incidents', end: false },
  { to: '/approvals', label: 'Approvals', end: false },
  { to: '/audit', label: 'Audit log', end: false },
  { to: '/settings', label: 'Settings', end: false },
];

export default function Layout() {
  const { user, org, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="flex h-full">
      <aside className="w-56 shrink-0 border-r border-white/10 bg-[#0d1117] flex flex-col">
        <div className="px-4 py-4 border-b border-white/10">
          <div className="text-sm font-semibold tracking-tight">AI SRE Copilot</div>
          <div className="text-xs text-white/40 mono">{org?.role ?? '—'}</div>
        </div>
        <nav className="flex-1 p-2 space-y-1">
          {nav.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `block rounded-md px-3 py-2 text-sm ${
                  isActive ? 'bg-cyan-500/15 text-cyan-300' : 'text-white/70 hover:bg-white/5'
                }`
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="p-3 border-t border-white/10 text-xs">
          <div className="truncate text-white/50 mb-2">{user?.email}</div>
          <button
            onClick={() => {
              logout();
              navigate('/login');
            }}
            className="w-full rounded-md border border-white/10 px-3 py-1.5 text-white/70 hover:bg-white/5"
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 overflow-auto">
        <Outlet />
      </main>
    </div>
  );
}
