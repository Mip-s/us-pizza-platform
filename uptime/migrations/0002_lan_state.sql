-- LAN devices at an outlet (CCTV NVR / cameras, printers, router ...), pinged by the POS Telegraf agent.
-- Separate from outlet status: never feeds stations, outlet status, the alerts table or downtime_log.
-- Has its own push alert (worker/lan.js).
CREATE TABLE IF NOT EXISTS lan_state (
  outlet_id     TEXT NOT NULL,
  device        TEXT NOT NULL,     -- e.g. NVR, CAM-01, PRT-1, RTR
  kind          TEXT,              -- nvr | camera | printer | router | switch | ap | other
  ip            TEXT,
  ok            INTEGER,           -- 1 reachable / 0 no reply
  last_seen_at  INTEGER,           -- epoch ms of the last report about this device
  last_ok_at    INTEGER,           -- epoch ms of the last successful ping
  changed_at    INTEGER,           -- epoch ms when ok last flipped
  by_station    TEXT,              -- which device pinged it (e.g. pos|POS-1)
  alerted       INTEGER NOT NULL DEFAULT 0,  -- 1 once a 'LAN device down' push was sent (cleared when it replies again)
  PRIMARY KEY (outlet_id, device)
);
