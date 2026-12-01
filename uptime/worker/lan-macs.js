// MAC of each LAN device by outlet code, then device name. Copied from us-pizza-operations lan/lan_devices.csv
// (mac column). Used when a ping arrives without a lan_mac tag (an outlet still on the older telegraf.conf),
// so the device dropdown can still show its MAC. Keep in step with that CSV.
export const LAN_MAC_BY_DEVICE = {
  "001": {
    "CCTV Backdoor": "EC-B9-31-FB-3F-1F",
    "CCTV Cashier": "60-15-6F-7E-62-A9",
    "CCTV Dining": "D4-D6-DF-F3-06-99",
    "CCTV Dining 2": "D4-D6-DF-F2-FD-70",
    "CCTV Packaging": "EC-B9-31-FB-40-57",
    "CCTV Slapping and Oven In": "60-15-6F-7E-62-7A",
    "CCTV Topping and Oven Out": "60-15-6F-7E-62-5C",
    "NVR": "D4-D6-DF-91-6A-58"
  },
  "002": {
    "CCTV Back Storage": "EC-B9-31-FB-47-34",
    "CCTV Cashier": "60-15-6F-7E-61-91",
    "CCTV Customer Side Cashier": "D4-D6-DF-F3-06-B2",
    "CCTV Dining": "D4-D6-DF-F3-03-4E",
    "CCTV Entrance": "D4-D6-DF-F3-04-C6",
    "CCTV Fridges": "EC-B9-31-FB-3D-B4",
    "CCTV Kitchen Hallway and Backdoor": "EC-B9-31-FB-3F-11",
    "CCTV Oven Out and Packaging": "60-15-6F-7E-62-1E",
    "CCTV Slapping and Topping": "60-15-6F-7E-62-39",
    "NVR": "EC-B9-31-63-AE-28"
  },
  "004": {
    "AI-BOX": "D4-7C-44-95-89-E0",
    "CCTV Back Store": "D4-D6-DF-F3-02-DC",
    "CCTV Cashier": "10-5A-95-9B-36-38",
    "CCTV Dining Area": "EC-B9-31-FB-32-FA",
    "CCTV Dining Area 2": "EC-B9-31-FB-32-7F",
    "CCTV Entrance": "C0-3A-55-9B-48-3A",
    "CCTV Fridge": "D4-D6-DF-F3-03-C5",
    "CCTV Hallway Kitchen": "D4-D6-DF-F3-03-40",
    "CCTV Packaging Area": "8C-86-DD-2C-FC-1A",
    "CCTV Slapping and Topping": "EC-B9-31-36-A7-B4",
    "KDS-1": "C8-FB-54-01-6F-41",
    "KDS-2": "C8-FB-54-02-BE-3C",
    "NVR": "EC-B9-31-63-AE-54"
  },
  "005": {
    "CCTV Back Door": "EC-B9-31-FB-32-21",
    "CCTV Back Store": "EC-B9-31-FB-37-90",
    "CCTV Cashier": "60-15-6F-7E-63-10",
    "CCTV Counter Customer View": "D4-D6-DF-F3-05-C6",
    "CCTV Dining 2": "D4-D6-DF-F3-06-C9",
    "CCTV Dining 3": "D4-D6-DF-F3-05-E1",
    "CCTV Entrance": "D4-D6-DF-F3-03-48",
    "CCTV Fryer and Fridge": "EC-B9-31-FB-32-F6",
    "CCTV Oven In": "60-15-6F-7E-62-1A",
    "CCTV Packaging": "60-15-6F-7E-62-C5",
    "CCTV Slapping and Topping": "EC-B9-31-FB-3E-D7",
    "NVR": "D4-D6-DF-91-6A-42"
  },
  "006": {
    "CCTV Back Door": "EC-B9-31-FB-3D-68",
    "CCTV Cashier": "60-15-6F-7E-63-77",
    "CCTV Cashier Customer Side": "D4-D6-DF-F3-02-EB",
    "CCTV Dining": "D4-D6-DF-F3-02-B5",
    "CCTV Entrance": "EC-B9-31-FB-3C-4E",
    "CCTV Kitchen": "60-15-6F-7E-62-91",
    "CCTV Oven In and Out": "60-15-6F-7E-62-52",
    "CCTV Slapping and Topping": "EC-B9-31-FB-31-1D",
    "CCTV Storage": "D4-D6-DF-F3-04-61",
    "NVR": "EC-B9-31-63-AE-3C"
  },
  "007": {
    "CCTV Back Door": "D4-D6-DF-F3-03-56",
    "CCTV Cashier": "60-15-6F-7E-61-9C",
    "CCTV Cashier Customer Side": "D4-D6-DF-F3-03-B1",
    "CCTV Dining": "D4-D6-DF-F3-05-35",
    "CCTV Fridge": "EC-B9-31-FB-3E-E1",
    "CCTV Oven In": "60-15-6F-7E-62-5A",
    "CCTV Packaging and Oven Out": "A8-29-DC-67-01-BF",
    "CCTV Slapping and Topping": "EC-B9-31-FB-3E-DA",
    "NVR": "EC-B9-31-63-AE-20"
  },
  "008": {
    "CCTV Backstore": "EC-B9-31-FB-3C-31",
    "CCTV Cashier": "60-15-6F-7E-62-16",
    "CCTV Dining": "D4-D6-DF-F3-04-6C",
    "CCTV Fridge": "EC-B9-31-FB-3D-F0",
    "CCTV Kitchen Hallway": "D4-D6-DF-F3-02-C5",
    "CCTV Oven In": "60-15-6F-7E-62-51",
    "CCTV Oven Out and Packaging": "60-15-6F-7E-62-A4",
    "CCTV Slapping and Topping": "EC-B9-31-FB-3E-1D",
    "NVR": "D4-D6-DF-91-6A-5E"
  },
  "010": {
    "CCTV Back Door": "EC-B9-31-FB-32-41",
    "CCTV Cashier": "60-15-6F-7E-62-25",
    "CCTV Customer View Counter": "D4-D6-DF-F3-06-5B",
    "CCTV Dining": "D4-D6-DF-F3-03-DD",
    "CCTV Entrance": "EC-B9-31-FB-32-CA",
    "CCTV Preparing and Packing Area": "A8-29-DC-67-00-BF",
    "CCTV Slapping and Topping": "60-15-6F-7E-62-F0",
    "NVR": "D4-D6-DF-91-6A-34"
  },
  "011": {
    "CCTV Back Kitchen": "EC-B9-31-FB-32-08",
    "CCTV Cashier": "60-15-6F-7E-62-68",
    "CCTV Dining": "D4-D6-DF-F3-04-0E",
    "CCTV Dining 2": "D4-D6-DF-F3-04-3D",
    "CCTV Entrance": "EC-B9-31-FB-31-3B",
    "CCTV Preparing Area": "60-15-6F-7E-62-00",
    "CCTV Slapping and Topping": "60-15-6F-7E-63-73",
    "NVR": "D4-D6-DF-91-6A-22"
  },
  "028": {
    "KDS-1": "C8-FB-54-01-6E-C4",
    "KDS-2": "C8-FB-54-01-6E-92"
  },
  "030": {
    "KDS-1": "C8-FB-54-00-05-AE",
    "KDS-2": "C8-FB-54-00-08-EA"
  },
  "032": {
    "KDS-1": "C8-FB-54-01-70-67",
    "KDS-2": "C8-FB-54-01-7A-63"
  },
  "033": {
    "KDS-1": "C8-FB-54-00-09-A4",
    "KDS-2": "C8-FB-54-00-05-BD"
  },
  "035": {
    "CCTV Back Hallway": "60-15-6F-7E-62-3F",
    "CCTV Cashier": "A8-29-DC-67-00-DA",
    "CCTV Customer Side Cashier": "60-15-6F-7E-61-AE",
    "CCTV Dining": "60-15-6F-7E-63-15",
    "CCTV Fridges": "A8-29-DC-67-02-44",
    "CCTV Packaging Oven In and Out": "60-15-6F-7E-62-DE",
    "CCTV Slapping and Topping": "60-15-6F-7E-62-53",
    "CCTV Store": "60-15-6F-7E-61-BF",
    "KDS-1": "C8-FB-54-00-09-6F",
    "KDS-2": "C8-FB-54-01-7A-46",
    "NVR": "D4-D6-DF-91-6A-50"
  },
  "036": {
    "CCTV Back Store and Fridge": "D4-D6-DF-F3-05-41",
    "CCTV Cashier and POS": "10-5A-95-9B-36-3F",
    "CCTV Dining Area": "EC-B9-31-FB-31-60",
    "CCTV Entrance and Kiosk": "EC-B9-31-36-A8-71",
    "CCTV Oven and Topping": "D4-D6-DF-F3-04-04",
    "CCTV Preparing Area": "D4-D6-DF-F3-05-E2",
    "CCTV Slapping and Topping": "D4-D6-DF-F3-04-11",
    "CCTV Store 2": "EC-B9-31-FB-32-30",
    "KDS-1": "C8-FB-54-01-70-74",
    "KDS-2": "C8-FB-54-01-70-6C",
    "NVR": "D4-D6-DF-91-6A-36"
  },
  "037": {
    "KDS-1": "C8-FB-54-01-7A-1E",
    "KDS-2": "C8-FB-54-01-7A-32"
  },
  "038": {
    "KDS-1": "C8-FB-54-01-7A-57",
    "KDS-2": "C8-FB-54-01-70-86"
  },
  "039": {
    "CCTV Back Kitchen": "D4-D6-DF-F3-03-25",
    "CCTV Cashier": "EC-B9-31-36-A8-C9",
    "CCTV Counter": "EC-B9-31-36-A6-E0",
    "CCTV Dining Area": "EC-B9-31-FB-32-42",
    "CCTV Slapping Oven and Preparing": "D4-D6-DF-B8-7F-E4",
    "CCTV Store": "D4-D6-DF-B8-7F-C6",
    "CCTV Topping": "D4-D6-DF-B8-80-51",
    "CCTV Topping and Oven Out": "D4-D6-DF-B8-80-AE",
    "NVR": "EC-B9-31-63-AE-2C"
  },
  "040": {
    "CCTV Cashier": "60-15-6F-7E-63-48",
    "CCTV Dining Area": "EC-B9-31-FB-31-4B",
    "CCTV Preparing Area": "60-15-6F-7E-62-67",
    "CCTV Slapping and Topping": "60-15-6F-7E-61-94",
    "CCTV Storage": "D4-D6-DF-F3-05-C0",
    "KDS-1": "C8-FB-54-01-70-4E",
    "KDS-2": "C8-FB-54-01-70-81",
    "NVR": "EC-B9-31-63-AE-30"
  },
  "041": {
    "CCTV Back Cashier": "EC-B9-31-FB-31-9F",
    "CCTV Cashier": "EC-B9-31-36-A8-CC",
    "CCTV Dining Area": "EC-B9-31-36-A9-FC",
    "CCTV Kitchen": "D4-D6-DF-F3-04-B6",
    "CCTV Oven In and Out": "D4-D6-DF-B8-80-0A",
    "CCTV Preparing Area": "D4-D6-DF-B8-80-7C",
    "CCTV Slapping and Topping": "D4-D6-DF-F3-02-63",
    "CCTV Store": "EC-B9-31-FB-32-C1",
    "KDS-1": "C8-FB-54-01-6F-AE",
    "KDS-2": "C8-FB-54-02-BE-47",
    "NVR": "EC-B9-31-63-AE-44"
  },
  "069": {
    "KDS-1": "C8-FB-54-00-09-49",
    "KDS-2": "C8-FB-54-00-09-69"
  },
  "070": {
    "KDS-1": "C8-FB-54-01-7A-19",
    "KDS-2": "C8-FB-54-01-70-75"
  },
  "071": {
    "KDS-1": "C8-FB-54-01-6E-B3",
    "KDS-2": "C8-FB-54-01-70-71"
  },
  "078": {
    "KDS-1": "C8-FB-54-02-BE-13",
    "KDS-2": "C8-FB-54-02-BE-4F"
  },
  "079": {
    "KDS-1": "C8-FB-54-09-20-48",
    "KDS-2": "C8-FB-54-01-70-EB"
  }
};

// pings: parseLanPings() output (after applyLanNames). Fills mac from the table where the ping has none.
export function fillLanMacs(code, pings) {
  const macs = LAN_MAC_BY_DEVICE[code];
  if (!macs) return pings;
  return pings.map((p) => (p.mac || !macs[p.device] ? p : { ...p, mac: macs[p.device] }));
}
