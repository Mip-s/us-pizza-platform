// One monitoring pass + the Web Push for the alerts it raised.
// Used by the every-minute cron (index.js) and by heartbeat.js, which runs it straight away when a
// station that was down or suspected reports in again, so a recovery shows at once instead of
// waiting for the next cron tick.

import { runMonitor } from './core.js';
import { sendAlertPush } from './push.js';

export async function monitorAndPush(env, now = Date.now(), outlets = null, stationSeen = null) {
  const alerts = await runMonitor(env.DB, now, outlets, stationSeen);
  for (const a of alerts) {
    try {
      const sent = await sendAlertPush(env, a);
      await env.DB.prepare('UPDATE alerts SET push_sent = ? WHERE id = ?').bind(sent, a.id).run();
    } catch (err) {
      console.error(`push failed for alert ${a.id}:`, err.message);
    }
  }
  if (alerts.length) {
    console.log(`monitor: ${alerts.length} alert(s)`, alerts.map((a) => `${a.outlet.code} ${a.overall}`).join(', '));
  }
  return alerts;
}
