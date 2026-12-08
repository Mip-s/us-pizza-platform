-- MAC address the POS found each LAN device by (lan.ps1 sends it as the lan_mac tag). Shown in the device's dropdown.
-- Optional: the Worker keeps working without this column (the MAC is just not shown).
ALTER TABLE lan_state ADD COLUMN mac TEXT;
