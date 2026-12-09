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
  expect(screen.getAllByText(/Closed · opens/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/operational/)).toBeNull();
});

test('closed outlet with a device still down keeps the red chip and down badge', () => {
  const { container } = render(
    <OutletCard
      {...props({ is_open: false, opens_at: null, overall_status: 'CRITICAL_DOWN', active_downtime_count: 1 }, [
        { outlet_id: 'o1', channel: 'pos', station: 'POS-1', status: 'confirmed', cause: 'down' },
      ])}
    />
  );
  expect(container.firstChild).toHaveClass('outlet-closed');
  expect(container.querySelector('.channel-down')).not.toBeNull();
  expect(screen.getByText('1 down')).toBeInTheDocument();
  expect(screen.getByText('Closed')).toBeInTheDocument();
});

test('open outlet -> normal colours', () => {
  const { container } = render(<OutletCard {...props({ is_open: true })} />);
  expect(container.firstChild).toHaveClass('outlet-healthy');
});
