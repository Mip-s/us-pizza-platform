// Maintenance chaser — the rules, as pure functions (tested in test/rules.test.mjs).
// No approval step (7/10): the database assigns a technician as soon as a fault is reported
// (maintenance_tracker.pick_technician); the only human step is the outlet confirming the fix.
//   oven / fridge / freezer fault (urgent) -> chase the technician
//                                          -> Central Kitchen: "stock at risk"
//   everything else                        -> one "new job" push to the technician, no chasing
// Busy technicians (a job assigned / in progress): urgent faults still go to them; normal faults wait in the
// queue and are picked up when a technician is free (maintenance_tracker.assign_waiting, every run).
//   no technician covers the outlet at all -> operations told once (they assign by hand)
//
// Chasing the technician (urgent faults with a technician assigned, not on hold):
//   - as soon as they're assigned (or re-assigned to someone else, or the outlet reopens it): first push
//   - not arrived yet ("assigned"): again every CHASE_EVERY_MIN
//   - arrived ("in_progress"): only once the fix-by time has passed, then every CHASE_EVERY_MIN until fixed
// Central Kitchen: once per fault, when an urgent fault of a "notify_supply_chain" type (oven, fridge, freezer) is open.

export const CHASE_EVERY_MIN = 30;
export const STALE_DAYS = 3; // older open faults are left to ops (no pushes from a forgotten test fault)
const MIN = 60 * 1000;
export const LANGS = ['en', 'ms', 'zh', 'my'];

export function decide(fault, type, now = Date.now()) {
  const none = { chaseTech: false, notifyCk: false, notifyOps: false, kind: null };
  // stale = reported (or, for a queued fault, assigned) more than STALE_DAYS ago
  if (Date.parse(fault.assigned_at || fault.reported_at) < now - STALE_DAYS * 24 * 60 * MIN) return none;
  const urgent = fault.urgency === 'urgent';
  const open = !['fixed', 'resolved', 'cancelled'].includes(fault.status);
  const notifyCk = urgent && open && Boolean(type?.notify_supply_chain) && !fault.notified_supply_chain_at;
  // no technician covers the outlet at all (fault.uncovered, from maintenance_tracker.uncovered_faults): tell ops once.
  // Faults merely queued for a busy technician don't need ops.
  const notifyOps = Boolean(fault.uncovered) && !fault.technician_id && ['reported', 'approved'].includes(fault.status) && !fault.last_chased_at;

  let chaseTech = false;
  let kind = null;
  if (fault.technician_id && (fault.status === 'assigned' || fault.status === 'in_progress')) {
    // a (re-)assignment after the last chase starts over with a first push to the new technician
    const last = fault.last_chased_at && (!fault.assigned_at || Date.parse(fault.last_chased_at) >= Date.parse(fault.assigned_at)) ? Date.parse(fault.last_chased_at) : null;
    const gapOk = last === null || now - last >= CHASE_EVERY_MIN * MIN - MIN;
    // reopened by the outlet ("No, still broken"): the database clears last_chased_at, so the first push says so
    const reopened = last === null && fault.reopened_count > 0;
    if (!urgent) {
      // normal priority: just tell them about the job once (and again if the outlet reopens it)
      if (fault.status === 'assigned' && last === null) {
        chaseTech = true;
        kind = reopened ? 'reopened' : 'job';
      }
    } else if (fault.status === 'assigned') {
      chaseTech = gapOk;
      kind = last === null ? (reopened ? 'reopened' : 'assigned') : 'not_arrived';
    } else if (fault.sla_due_at && now > Date.parse(fault.sla_due_at)) {
      chaseTech = gapOk;
      kind = 'overdue';
    }
  }
  return { chaseTech, notifyCk, notifyOps, kind: chaseTech ? kind : null };
}

// Message text per language. vars: no, asset, code, outlet, desc, due (d/m hh:mm)
const T = {
  job: {
    en: ['New repair #{no}: {asset} at {code} {outlet}', '{desc}. Normal priority, no fix-by time. Tap "I\'ve arrived" when you get there.'],
    ms: ['Pembaikan baharu #{no}: {asset} di {code} {outlet}', '{desc}. Keutamaan biasa, tiada masa siap. Tekan "Saya sudah sampai" apabila tiba.'],
    zh: ['新维修 #{no}：{code} {outlet} 的{asset}', '{desc}。普通优先级，无截止时间。到达后请点“我已到达”。'],
    my: ['ပြုပြင်ရန် အသစ် #{no}: {code} {outlet} ရှိ {asset}', '{desc}။ ပုံမှန် ဦးစားပေး၊ ပြီးရမည့်အချိန် မရှိပါ။ ရောက်လျှင် "ရောက်ပြီ" ကို နှိပ်ပါ။'],
  },
  reopened: {
    en: ['Not fixed — repair #{no} reopened: {asset} at {code} {outlet}', 'The outlet says it is still broken: {desc}. Please go back. Tap "I\'ve arrived" when you get there.'],
    ms: ['Belum baik — pembaikan #{no} dibuka semula: {asset} di {code} {outlet}', 'Cawangan kata masih rosak: {desc}. Sila kembali. Tekan "Saya sudah sampai" apabila tiba.'],
    zh: ['未修好 — 维修 #{no} 已重新打开：{code} {outlet} 的{asset}', '分店表示仍然故障：{desc}。请返回处理。到达后请点“我已到达”。'],
    my: ['မပြင်ရသေး — ပြုပြင်ရန် #{no} ပြန်ဖွင့်ပြီ: {code} {outlet} ရှိ {asset}', 'ဆိုင်ခွဲက ပျက်နေဆဲဟု ဆိုသည်: {desc}။ ပြန်သွားပါ။ ရောက်လျှင် "ရောက်ပြီ" ကို နှိပ်ပါ။'],
  },
  no_tech: {
    en: ['No technician for fault #{no}: {asset} at {code} {outlet}', '{desc}. No available technician covers this outlet. Assign one on the Maintenance board.'],
    ms: ['Tiada juruteknik untuk kerosakan #{no}: {asset} di {code} {outlet}', '{desc}. Tiada juruteknik tersedia untuk outlet ini. Tetapkan seorang di papan Penyelenggaraan.'],
    zh: ['故障 #{no} 无技术员：{code} {outlet} 的{asset}', '{desc}。没有可用的技术员负责此分店。请在维修看板上指派一名。'],
    my: ['ချို့ယွင်းချက် #{no} အတွက် နည်းပညာရှင် မရှိပါ: {code} {outlet} ရှိ {asset}', '{desc}။ ဤဆိုင်ခွဲအတွက် အားလပ်သော နည်းပညာရှင် မရှိပါ။ Maintenance ဘုတ်တွင် တစ်ဦး တာဝန်ပေးပါ။'],
  },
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
