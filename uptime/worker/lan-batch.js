// "lanbatch" metric: one Automate flow on an Android POS pings several devices with a single shell loop and sends
// the results as one tag, e.g. results = "103=0,104=1,121=0," (last IP octet = ping exit code, 0 = answered).
// Android POS outlets can't run lan.ps1, and Automate's free edition allows only 30 running blocks, so one flow
// replaces a flow per device (Kota Damansara, 4/12/2026). The octet -> device map lives here, per outlet code.
// Expands into the usual metrics: KDS -> peer ping (KDS station status), everything else -> LAN ping (dashboard only).

export const LAN_BATCH = {
  '081': {
    net: '192.168.51.',
    devices: {
      103: { peer: 'kds', name: 'KDS-1' },
      104: { peer: 'kds', name: 'KDS-2' },
      105: { peer: 'kds', name: 'KDS-3' },
      121: { kind: 'printer', name: 'LBL-FOOD' },
      123: { kind: 'printer', name: 'LBL-WTR' },
      230: { kind: 'display', name: 'TV-LEFT' },
      231: { kind: 'display', name: 'TV-MIDDLE' },
      229: { kind: 'display', name: 'TV-RIGHT' },
      54: { kind: 'display', name: 'TV-43' },
      58: { kind: 'switch', name: 'SW01' },
      201: { kind: 'nvr', name: 'NVR' },
      202: { kind: 'camera', name: 'CCTV Side Door' },
      203: { kind: 'camera', name: 'CCTV Back Kitchen' },
      204: { kind: 'camera', name: 'CCTV Kiosk' },
      205: { kind: 'camera', name: 'CCTV Back Kitchen 2' },
      206: { kind: 'camera', name: 'CCTV Back Dining' },
      207: { kind: 'camera', name: 'CCTV Counter Customer View' },
      208: { kind: 'camera', name: 'CCTV Back Storage' },
      209: { kind: 'camera', name: 'CCTV Entrance' },
      210: { kind: 'camera', name: 'CCTV Back Door' },
      211: { kind: 'camera', name: 'CCTV USP Cashier' },
      212: { kind: 'camera', name: 'CCTV USP Saucing and Topping' },
      213: { kind: 'camera', name: 'CCTV USP Oven' },
      214: { kind: 'camera', name: 'CCTV MFM Cashier' },
      215: { kind: 'camera', name: 'CCTV MFM Fryer' },
    },
  },
};

export const hasLanBatch = (body) => metricsOf(body).some((m) => m && m.name === 'lanbatch');

function metricsOf(body) {
  return Array.isArray(body) ? body : Array.isArray(body?.metrics) ? body.metrics : body ? [body] : [];
}

// Returns a new body ({ metrics: [...] }) with each lanbatch metric followed by one ping metric per known device.
export function expandLanBatch(body, outletCode) {
  const map = LAN_BATCH[outletCode];
  const out = [];
  for (const m of metricsOf(body)) {
    out.push(m);
    if (!map || !m || m.name !== 'lanbatch') continue;
    const tags = m.tags || {};
    const base = { channel: tags.channel || 'pos', station: tags.station || tags.pos_station || 'POS-1' };
    for (const part of String(tags.results || '').split(/[,\s]+/)) {
      const hit = /^(\d{1,3})=(\d+)$/.exec(part);
      if (!hit) continue;
      const dev = map.devices[hit[1]];
      if (!dev) continue;
      const rc = Number(hit[2]) === 0 ? 0 : 1;
      const ip = map.net + hit[1];
      const t = dev.peer
        ? { ...base, peer_channel: dev.peer, peer_station: dev.name, url: ip }
        : { ...base, lan_device: dev.name, lan_kind: dev.kind, url: ip, src: 'lanbatch' };
      out.push({ name: 'ping', timestamp: m.timestamp, tags: t, fields: { result_code: rc, percent_packet_loss: rc ? 100 : 0 } });
    }
  }
  return { metrics: out };
}
