// Display names for LAN devices, by outlet code then IP. Applied when a heartbeat is saved, so an outlet whose
// POS still runs an older telegraf.conf (old device names) shows the right name without re-running install.cmd.
// Keep in step with us-pizza-operations lan/lan_devices.csv (a re-run install reports the same names anyway).
export const LAN_NAME_BY_IP = {
  '035': {
    '192.168.1.66': 'CCTV Cashier',
    '192.168.1.59': 'CCTV Fridges',
    '192.168.1.51': 'CCTV Customer Side Cashier',
    '192.168.1.77': 'CCTV Store',
    '192.168.1.50': 'CCTV Back Hallway',
    '192.168.1.88': 'CCTV Slapping and Topping',
    '192.168.1.44': 'CCTV Packaging Oven In and Out',
    '192.168.1.33': 'CCTV Dining',
  },
};
const ALL_IPS = new Set(Object.values(LAN_NAME_BY_IP).flatMap((m) => Object.keys(m)));

// pings: parseLanPings() output. Looks the outlet code up only when an override IP is present.
// getCode: optional () => Promise<code> (heartbeat.js shares one lookup per request)
export async function applyLanNames(db, outletId, pings, getCode = null) {
  if (!pings.some((p) => ALL_IPS.has(p.ip))) return pings;
  const code = getCode ? await getCode() : (await db.prepare('SELECT code FROM outlets WHERE outlet_id = ?').bind(outletId).first())?.code;
  const names = LAN_NAME_BY_IP[code];
  if (!names) return pings;
  return pings.map((p) => (names[p.ip] ? { ...p, device: names[p.ip] } : p));
}
