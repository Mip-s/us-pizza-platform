import { render, screen } from '@testing-library/react';
import OutletCard from './OutletCard';

const props = (outlet, stations) => ({
  outlet: { outlet_id: 'o1', outlet_name: 'US Pizza SS15', overall_status: 'HEALTHY', lan: [], ...outlet },
  channelsByOutlet: { o1: { pos: stations || [{ outlet_id: 'o1', channel: 'pos', station: 'POS-1', status: 'normal' }] } },
  expandedChannels: new Set(),
  toggleChannel: () => {},
  openDevices: new Set(),
  toggleDevice: () => {},
});

test('closed outlet -> grey card with when it opens', () => {
  const opens = new Date();
  opens.setHours(opens.getHours() + 3);
  const { container } = render(<OutletCard {...props({ is_open: false, opens_at: opens.getTime() })} />);
  expect(container.firstChild).toHaveClass('outlet-closed');
  expect(screen.getAllByText(/Closed · opens/).length).toBe(1); // only under the name, no second banner
  expect(screen.queryByText(/operational/)).toBeNull();
});

test('closed outlet with a device still down shows as closed (no down badge), dot stays red', () => {
  const { container } = render(
    <OutletCard
      {...props({ is_open: false, opens_at: null, overall_status: 'CRITICAL_DOWN', active_downtime_count: 1, alert_message: 'POS DOWN' }, [
        { outlet_id: 'o1', channel: 'pos', station: 'POS-1', status: 'confirmed', cause: 'down' },
      ])}
    />
  );
  expect(container.firstChild).toHaveClass('outlet-closed');
  expect(container.querySelector('.channel-down')).not.toBeNull(); // device dot keeps its real colour
  expect(screen.queryByText('1 down')).toBeNull();
  expect(screen.queryByText('POS DOWN')).toBeNull();
  expect(screen.getAllByText('Closed').length).toBeGreaterThan(0);
});

test('closed outlet that closed early keeps the blue closed-early banner', () => {
  const { container } = render(
    <OutletCard
      {...props({ is_open: false, opens_at: null }, [
        { outlet_id: 'o1', channel: 'pos', station: 'POS-1', status: 'closed_early', last_ok_at: Date.now() - 3600000 },
      ])}
    />
  );
  expect(container.firstChild).toHaveClass('outlet-closed');
  expect(container.querySelector('.alert-early')).not.toBeNull();
  expect(screen.getByText(/Closed early: POS-1 switched off/)).toBeInTheDocument();
  expect(container.querySelector('.channel-early')).not.toBeNull();
});

test('closed outlet that closed early says so on the one-line row', () => {
  const opens = new Date();
  opens.setHours(opens.getHours() + 3);
  const { container } = render(
    <OutletCard
      compact
      {...props({ is_open: false, opens_at: opens.getTime() }, [
        { outlet_id: 'o1', channel: 'pos', station: 'POS-1', status: 'closed_early', last_ok_at: Date.now() - 3600000 },
      ])}
    />
  );
  expect(container.firstChild).toHaveClass('closed-after-early');
  expect(screen.getByText(/Closed early .* · opens/)).toBeInTheDocument();
  expect(screen.getByText('🌙')).toBeInTheDocument();
});

test('closed outlet without closed early keeps the plain closed row', () => {
  const { container } = render(<OutletCard compact {...props({ is_open: false, opens_at: null })} />);
  expect(container.firstChild).not.toHaveClass('closed-after-early');
  expect(screen.getByText('💤')).toBeInTheDocument();
});

test('open outlet -> normal colours', () => {
  const { container } = render(<OutletCard {...props({ is_open: true })} />);
  expect(container.firstChild).toHaveClass('outlet-healthy');
});

test('POS offline -> LAN devices grey "no data · POS offline", not down', () => {
  const lan = [
    { device: 'NVR-1', kind: 'nvr', state: 'pos_offline' },
    { device: 'CCTV-1', kind: 'camera', state: 'pos_offline' },
    { device: 'KDS-1', kind: 'kds', state: 'pos_offline' },
  ];
  const { container } = render(
    <OutletCard
      {...props({ is_open: true, overall_status: 'CRITICAL_DOWN', active_downtime_count: 1, lan }, [
        { outlet_id: 'o1', channel: 'pos', station: 'POS-1', status: 'confirmed', cause: 'down' },
      ])}
    />
  );
  expect(screen.getAllByText('no data · POS offline').length).toBe(2); // NVR + CCTV chips
  expect(screen.queryByText(/1\/1 down/)).not.toBeNull(); // only the POS itself
  expect(screen.queryByText(/LAN device/)).toBeNull();
  expect(container.querySelectorAll('.channel-down').length).toBe(1);
});

test('compact healthy outlet -> one short line with a dot per device type, tap opens it', () => {
  let opened = false;
  const { container } = render(<OutletCard {...props({})} compact onToggleCompact={() => { opened = true; }} />);
  const row = container.firstChild;
  expect(row.tagName).toBe('BUTTON');
  expect(row).toHaveClass('outlet-compact', 'outlet-healthy');
  expect(container.querySelector('.compact-dot.channel-ok')).not.toBeNull();
  expect(screen.queryByText(/operational/)).toBeNull(); // no banner on the short line
  row.click();
  expect(opened).toBe(true);
});

test('opened from the short line -> full card with a Show less button', () => {
  render(<OutletCard {...props({})} onToggleCompact={() => {}} />);
  expect(screen.getByText(/Show less/)).toBeInTheDocument();
});
