import { NavLink, useLocation } from 'react-router-dom';
import './Sidebar.css';

const ADMIN_NAV = [
  { label: 'Dashboard',  icon: '⊞', to: '/' },
  {
    label: 'Complaints', icon: '📋',
    children: [
      { label: 'Log New Case', to: '/complaints/add'    },
      { label: 'Search',       to: '/complaints/search' },
      { label: 'Email Inbox',  to: '/complaints/email'  },
    ],
  },
  { label: 'NTR Requests',    icon: '📦', to: '/ntr'           },
  { label: 'NTR Flow',        icon: '🔀', to: '/ntr-flow'      },
  { label: 'Follow-up',       icon: '🔁', to: '/followup'      },
  { label: 'Follow-up Flow',  icon: '🔀', to: '/followup-flow' },
  { label: 'Bulk Close',      icon: '✅', to: '/bulk-close'    },
  { label: 'Call Logs',        icon: '📞', to: '/call-logs'     },
  { label: 'AMC Vendors',     icon: '🏭', to: '/amc-vendors'   },
  { label: 'Reports',         icon: '📊', to: '/reports'       },
  { label: 'User Management', icon: '👥', to: '/users'         },
  { label: 'Vendor Master',   icon: '🏭', to: '/vendors'       },
  { label: 'Process Flow',    icon: '🔀', to: '/flow',             superadminOnly: true },
  { label: 'Email Flow',      icon: '📬', to: '/email-flow',       superadminOnly: true },
  { label: 'Master Data SQL', icon: '🗄️', to: '/master-data-flow', superadminOnly: true },
  { label: 'Settings',        icon: '⚙️', to: '/settings',         superadminOnly: true },
];

const USER_NAV = [
  {
    label: 'Complaints', icon: '📋',
    children: [
      { label: 'Log New Case', to: '/complaints/add'    },
      { label: 'Email Inbox',  to: '/complaints/email'  },
      { label: 'Search',       to: '/complaints/search' },
    ],
  },
  { label: 'Follow-up', icon: '🔁', to: '/followup' },
];

export default function Sidebar({ collapsed, onToggle, role, userType }) {
  const location = useLocation();
  const baseNav  = role === 'admin' ? ADMIN_NAV : USER_NAV;
  const NAV      = baseNav.filter(item => !item.superadminOnly || userType === 'superadmin');

  const isParentActive = (children) =>
    children?.some(c => location.pathname.startsWith(c.to));

  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sidebar-logo">
        <div className="sidebar-logo-mark">OM</div>
        {!collapsed && (
          <div className="sidebar-logo-text">
            <div className="sidebar-logo-name">Open Mind</div>
            <div className="sidebar-logo-sub">VMM CRM</div>
          </div>
        )}
      </div>

      <nav className="sidebar-nav">
        {NAV.map(item =>
          item.children ? (
            <div key={item.label} className="nav-group">
              <div className={`nav-group-label ${isParentActive(item.children) ? 'active' : ''}`}>
                <span className="nav-icon">{item.icon}</span>
                {!collapsed && <span>{item.label}</span>}
              </div>
              {!collapsed && (
                <div className="nav-children">
                  {item.children.map(child => (
                    <NavLink
                      key={child.to}
                      to={child.to}
                      className={({ isActive }) => `nav-child ${isActive ? 'active' : ''}`}
                    >
                      → {child.label}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <NavLink
              key={item.to}
              to={item.to}
              end
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            >
              <span className="nav-icon">{item.icon}</span>
              {!collapsed && <span>{item.label}</span>}
            </NavLink>
          )
        )}
      </nav>

      <button className="sidebar-toggle" onClick={onToggle} title="Toggle sidebar">
        {collapsed ? '›' : '‹'}
      </button>
    </aside>
  );
}
