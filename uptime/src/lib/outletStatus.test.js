import { isQuietOutlet } from './outletStatus';

const ok = [{ downCount: 0, closedCount: 0, lateCount: 0, closedEarlyCount: 0 }];

test('healthy outlet with nothing wrong is quiet', () => {
  expect(isQuietOutlet({ overall_status: 'HEALTHY', lan: [] }, ok)).toBe(true);
});
test('closed outlet is quiet even with a device down', () => {
  expect(isQuietOutlet({ is_open: false, overall_status: 'CRITICAL_DOWN' }, [{ ...ok[0], downCount: 1 }])).toBe(true);
});
test('down, degraded, LAN down, opened late or closed early are not quiet', () => {
  expect(isQuietOutlet({ overall_status: 'CRITICAL_DOWN' }, ok)).toBe(false);
  expect(isQuietOutlet({ overall_status: 'DEGRADED' }, ok)).toBe(false);
  expect(isQuietOutlet({ overall_status: 'HEALTHY', lan: [{ state: 'down' }] }, ok)).toBe(false);
  expect(isQuietOutlet({ overall_status: 'HEALTHY' }, [{ ...ok[0], lateCount: 1 }])).toBe(false);
  expect(isQuietOutlet({ overall_status: 'HEALTHY' }, [{ ...ok[0], closedEarlyCount: 1 }])).toBe(false);
});
