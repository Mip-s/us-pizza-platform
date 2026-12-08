// MAC of each LAN device by outlet code, then device name. The table is generated from hub/lan/lan_devices.csv
// (scripts/gen-lan-macs.mjs, runs before every build). Used when a ping arrives without a lan_mac tag (an outlet
// still on the older telegraf.conf), so the device dropdown can still show its MAC.
import { LAN_MAC_BY_DEVICE } from './lan-macs.generated.js';

export { LAN_MAC_BY_DEVICE };

// pings: parseLanPings() output (after applyLanNames). Fills mac from the table where the ping has none.
export function fillLanMacs(code, pings) {
  const macs = LAN_MAC_BY_DEVICE[code];
  if (!macs) return pings;
  return pings.map((p) => (p.mac || !macs[p.device] ? p : { ...p, mac: macs[p.device] }));
}
