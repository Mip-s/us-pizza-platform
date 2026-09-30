// Maintenance chaser — the rules, as pure functions (tested in test/rules.test.mjs).
// Only the flow agreed with ops (30/9):
//   oven / fridge / freezer fault (urgent) -> chase the technician
//                                          -> Central Kitchen: "stock at risk"
//   everything else                        -> normal queue: no pushes
//
// Chasing the technician (urgent faults with a technician assigned, not on hold):
//   - as soon as they're assigned (or re-assigned to someone else): first push
//   - not arrived yet ("assigned"): again every CHASE_EVERY_MIN
//   - arrived ("in_progress"): only once the fix-by time has passed, then every CHASE_EVERY_MIN until fixed
// Central Kitchen: once per fault, when an urgent fault of a "notify_supply_chain" type (oven, fridge, freezer) is open.

export const CHASE_EVERY_MIN = 30;
export const STALE_DAYS = 3; // older open faults are left to ops (no pushes from a forgotten test fault)
const MIN = 60 * 1000;
export const LANGS = ['en', 'ms', 'zh', 'my'];

export function decide(fault, type, now = Date.now()) {
  const none = { chaseTech: false, notifyCk: false, kind: null };
  if (fault.urgency !== 'urgent') return none;
  if (Date.parse(fault.reported_at) < now - STALE_DAYS * 24 * 60 * MIN) return none;
  const open = !['fixed', 'resolved', 'cancelled'].includes(fault.status);
  const notifyCk = open && Boolean(type?.notify_supply_chain) && !fault.notified_supply_chain_at;

  let chaseTech = false;
  let kind = null;
  if (fault.technician_id && (fault.status === 'assigned' || fault.status === 'in_progress')) {
    // a (re-)assignment after the last chase starts over with a first push to the new technician
    const last = fault.last_chased_at && (!fault.assigned_at || Date.parse(fault.last_chased_at) >= Date.parse(fault.assigned_at)) ? Date.parse(fault.last_chased_at) : null;
    const gapOk = last === null || now - last >= CHASE_EVERY_MIN * MIN - MIN;
    if (fault.status === 'assigned') {
      chaseTech = gapOk;
      kind = last === null ? 'assigned' : 'not_arrived';
    } else if (fault.sla_due_at && now > Date.parse(fault.sla_due_at)) {
      chaseTech = gapOk;
      kind = 'overdue';
    }
  }
  return { chaseTech, notifyCk, kind: chaseTech ? kind : null };
}

// Message text per language. vars: no, asset, code, outlet, desc, due (d/m hh:mm)
const T = {
  assigned: {
    en: ['Urgent repair #{no}: {asset} at {code} {outlet}', '{desc}. Fix by {due}. Tap "I\'ve arrived" when you get there.'],
    ms: ['Pembaikan segera #{no}: {asset} di {code} {outlet}', '{desc}. Siapkan sebelum {due}. Tekan "Saya sudah sampai" apabila tiba.'],
    zh: ['紧急维修 #{no}：{code} {outlet} 的{asset}', '{desc}。请于 {due} 前修好。到达后请点“我已到达”。'],
    my: ['အရေးပေါ် ပြုပြင်ရန် #{no}: {code} {outlet} ရှိ {asset}', '{desc}။ {due} မတိုင်မီ ပြင်ပါ။ ရောက်လျှင် "ရောက်ပြီ" ကို နှိပ်ပါ။'],
  },
  not_arrived: {
    en: ['Reminder: urgent repair #{no} — {code} {outlet}', '{asset}: you haven\'t checked in yet. Fix by {due}.'],
    ms: ['Peringatan: pembaikan segera #{no} — {code} {outlet}', '{asset}: anda belum daftar masuk. Siapkan sebelum {due}.'],
    zh: ['提醒：紧急维修 #{no} — {code} {outlet}', '{asset}：您还没有签到。请于 {due} 前修好。'],
    my: ['သတိပေးချက်- အရေးပေါ် ပြုပြင်ရန် #{no} — {code} {outlet}', '{asset}: သင် မရောက်သေးပါ။ {due} မတိုင်မီ ပြင်ပါ။'],
  },
  overdue: {
    en: ['Overdue: repair #{no} — {code} {outlet}', '{asset} was due to be fixed by {due}. Mark it fixed when done, or put it on hold with a reason.'],
    ms: ['Lewat: pembaikan #{no} — {code} {outlet}', '{asset} sepatutnya siap sebelum {due}. Tandakan siap apabila selesai, atau tangguhkan dengan sebab.'],
    zh: ['已逾期：维修 #{no} — {code} {outlet}', '{asset} 应于 {due} 前修好。完成后请标记已修好，或说明原因暂停。'],
    my: ['နောက်ကျ- ပြုပြင်ရန် #{no} — {code} {outlet}', '{asset} ကို {due} မတိုင်မီ ပြင်ရမည်။ ပြီးလျှင် ပြင်ပြီးဟု မှတ်ပါ၊ သို့မဟုတ် အကြောင်းပြချက်ဖြင့် ခဏရပ်ပါ။'],
  },
  ck: {
    en: ['Stock at risk: {asset} down at {code} {outlet}', 'Fault #{no}: {desc}. Urgent repair under way (fix by {due}).'],
    ms: ['Stok berisiko: {asset} rosak di {code} {outlet}', 'Kerosakan #{no}: {desc}. Pembaikan segera sedang dijalankan (siap sebelum {due}).'],
    zh: ['库存有风险：{code} {outlet} 的{asset}故障', '故障 #{no}：{desc}。正在紧急维修（{due} 前修好）。'],
    my: ['စတော့ အန္တရာယ်ရှိ- {code} {outlet} ရှိ {asset} ပျက်နေ', 'ချို့ယွင်းချက် #{no}: {desc}။ အရေးပေါ် ပြုပြင်နေသည် ({due} မတိုင်မီ)။'],
  },
};

export const pickLanguage = (lang) => (LANGS.includes(lang) ? lang : 'en');
export const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
const TZ = 8 * 60 * MIN;
export const dmhm = (iso) => {
  if (!iso) return '–';
  const t = new Date(Date.parse(iso) + TZ);
  return `${t.getUTCDate()}/${t.getUTCMonth() + 1} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
};

export function compose(kind, lang, { fault, assetLabel, outlet }) {
  const [title, body] = (T[kind] || T.assigned)[pickLanguage(lang)];
  const desc = String(fault.description || '').replace(/\s+/g, ' ').trim();
  const vars = {
    no: fault.fault_no,
    asset: assetLabel,
    code: outlet?.code || '',
    outlet: String(outlet?.name || '').replace(/^US Pizza /, ''),
    desc: desc.length > 90 ? `${desc.slice(0, 87)}…` : desc,
    due: dmhm(fault.sla_due_at),
  };
  return { title: fill(title, vars), body: fill(body, vars) };
}
