// The dashboards shown on the hub.
//  - url: set it when a dashboard goes live; null = "Coming soon" placeholder page at /<key>
//  - allowedRoles: which roles see the card. Always list them — a new role sees nothing until added here.
//    (keep in sync with CAN in worker/stats.js)
//  - hidden: true = not shown on the hub at all (e.g. not started yet)
//    Roles: operations_team, area_manager, outlet_manager, customer_service, technician

// Operations staff. Customer Service only uses Review Watcher; technicians only the Maintenance Tracker.
const OPS_STAFF = ['operations_team', 'area_manager', 'outlet_manager'];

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
    allowedRoles: OPS_STAFF,
    icon: <Icon><path d="M3 12h4l3-8 4 16 3-8h4" /></Icon>,
  },
  {
    key: 'review',
    name: 'Review Watcher',
    desc: 'Customer reviews from every platform, auto-categorised with complaint alerts and weekly trends.',
    url: '/review', // served inside the hub (forwarded to the review-watcher Worker)
    allowedRoles: [...OPS_STAFF, 'customer_service'],
    icon: <Icon><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></Icon>,
  },
  {
    key: 'maintenance',
    name: 'Maintenance Tracker',
    desc: 'Report equipment faults; a technician is assigned and chased automatically, the outlet confirms the fix.',
    url: '/maintenance', // served inside the hub (forwarded to the maintenance-tracker Worker)
    allowedRoles: [...OPS_STAFF, 'technician', 'central_kitchen'],
    icon: <Icon><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" /></Icon>,
  },
  {
    key: 'grn',
    name: 'GRN & Stock Chaser',
    desc: 'Checks every purchase order from Codemax has a GRN; chases outlets in their language, flags repeat offenders.',
    url: '/grn', // served inside the hub (forwarded to the grn-chaser Worker)
    allowedRoles: OPS_STAFF,
    icon: (
      <Icon>
        <path d="M21 8l-9-5-9 5 9 5 9-5z" />
        <path d="M3 8v8l9 5 9-5V8" />
        <path d="M12 13v8" />
      </Icon>
    ),
  },
  {
    key: 'exception',
    name: 'Exception Agent',
    desc: 'Flags outlets whose sales fall far below what an AI model expected, or whose discounts or voids jump above their usual; a ranked list goes to area managers and HOD after each upload.',
    url: '/exception', // served inside the hub (forwarded to the us-pizza-exception Worker)
    allowedRoles: OPS_STAFF,
    icon: (
      <Icon>
        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </Icon>
    ),
  },
];

export const findModule = (key) => MODULES.find((m) => m.key === key);
