// The dashboards shown on the hub.
//  - url: set it when a dashboard goes live; null = "Coming soon" placeholder page at /<key>
//  - allowedRoles: which roles see the card (null = every signed-in role).
//    Roles: operations_team, area_manager, outlet_manager

const Icon = ({ children }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

export const MODULES = [
  {
    key: 'uptime',
    name: 'POS Uptime Monitor',
    desc: 'Live POS, KDS, kiosk and ODS status for every outlet, with downtime alerts.',
    url: '/uptime', // served inside the hub (forwarded to the uptime Worker)
    allowedRoles: null,
    icon: <Icon><path d="M3 12h4l3-8 4 16 3-8h4" /></Icon>,
  },
  {
    key: 'review',
    name: 'Review Watcher',
    desc: 'Customer reviews from every platform, auto-categorised with complaint alerts and weekly trends.',
    url: null,
    allowedRoles: ['operations_team', 'area_manager'],
    icon: <Icon><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></Icon>,
  },
  {
    key: 'maintenance',
    name: 'Maintenance Tracker',
    desc: 'Report equipment faults, dispatch technicians and track SLA escalations.',
    url: null,
    allowedRoles: null,
    icon: <Icon><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" /></Icon>,
  },
  {
    key: 'grn',
    name: 'GRN & Stock Chaser',
    desc: 'Track goods received notes and chase missing or late stock deliveries.',
    url: null,
    allowedRoles: null,
    icon: (
      <Icon>
        <path d="M21 8l-9-5-9 5 9 5 9-5z" />
        <path d="M3 8v8l9 5 9-5V8" />
        <path d="M12 13v8" />
      </Icon>
    ),
  },
];

export const findModule = (key) => MODULES.find((m) => m.key === key);
