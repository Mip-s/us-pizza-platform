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
// Central Kitchen: once per fault, when an urgent fault of a "notify_supply_chain" type (oven, fridge, freezer) is open,
//   and again ("back working") once it is fixed.
//
// 15/10 follow-ups (one-off notices are remembered in faults.chaser_notices, cleared when the outlet reopens it):
//   - quiet hours: reminders (technician, on hold, outlet "is it fixed?", ops follow-ups) wait while the outlet is
//     closed (outlets.operating_hours, can run past midnight); the next one goes out when it opens.
//     Not paused: first pushes for a new / reassigned / reopened job, Central Kitchen, "no technician".
//   - not arrived and past the fix-by time: the reminder says it's overdue
//   - urgent on hold: technician reminded every HOLD_EVERY_H; ops told once after OPS_HOLD_H
//   - waiting in the queue (technicians busy) for QUEUE_H: ops told once
//   - urgent and still open STALE_DAYS after it was reported: ops told once (faults up to STALE_TELL_DAYS old)
//   - fixed but the outlet hasn't confirmed: outlet reminded after CONFIRM_H, closed automatically after AUTO_CLOSE_DAYS

export const CHASE_EVERY_MIN = 30;
export const STALE_DAYS = 3; // older open faults are left to ops (no pushes from a forgotten test fault)
export const STALE_TELL_DAYS = 14; // ...but ops are told once about urgent ones; older than this: never (old test faults)
export const HOLD_EVERY_H = 2;
export const OPS_HOLD_H = 4;
export const QUEUE_H = 24;
export const CONFIRM_H = 24;
export const AUTO_CLOSE_DAYS = 3;
const MIN = 60 * 1000;
const H = 60 * MIN;
const DAY = 24 * H;
const OPEN_STATUSES = ['reported', 'approved', 'assigned', 'in_progress', 'on_hold'];
export const LANGS = ['en', 'ms', 'zh', 'my'];

// opts.open: is the outlet open now (isOpen below); reminders wait while it's closed.
// Returns what to send this run. notifyOps + opsKind: one operations notice (no_tech | ops_stale | ops_hold | ops_queue).
export function decide(fault, type, now = Date.now(), { open = true } = {}) {
  const act = { chaseTech: false, notifyCk: false, notifyOps: false, kind: null, opsKind: null, ckBack: false, notifyOutlet: false, autoClose: false };
  const notices = fault.chaser_notices || {};
  const urgent = fault.urgency === 'urgent';
  const ago = (iso) => (iso ? now - Date.parse(iso) : -Infinity);
  const setOps = (kind) => {
    if (!act.opsKind) Object.assign(act, { notifyOps: true, opsKind: kind });
  };

  // ---- fixed: Central Kitchen "back working" (straight away), outlet "is it fixed?", auto-close
  if (fault.status === 'fixed' || fault.status === 'resolved') {
    act.ckBack = Boolean(fault.notified_supply_chain_at) && !notices.ck_back && ago(fault.fixed_at) < STALE_DAYS * DAY;
    if (fault.status === 'fixed') {
      if (ago(fault.fixed_at) >= AUTO_CLOSE_DAYS * DAY) act.autoClose = true;
      else act.notifyOutlet = open && !notices.confirm && ago(fault.fixed_at) >= CONFIRM_H * H;
    }
    return act;
  }
  if (!OPEN_STATUSES.includes(fault.status)) return act;

  // ---- urgent and still open days later: ops told once (reminders below have stopped by then)
  const age = ago(fault.reported_at);
  if (urgent && age >= STALE_DAYS * DAY && age < STALE_TELL_DAYS * DAY && !notices.ops_stale && open) setOps('ops_stale');

  // stale = reported (or, for a queued fault, assigned) more than STALE_DAYS ago: no more technician reminders
  if (Date.parse(fault.assigned_at || fault.reported_at) < now - STALE_DAYS * DAY) return act;
  act.notifyCk = urgent && Boolean(type?.notify_supply_chain) && !fault.notified_supply_chain_at;
  // no technician covers the outlet at all (fault.uncovered, from maintenance_tracker.uncovered_faults): tell ops once
  // (not paused at night: someone has to assign it by hand).
  const waiting = !fault.technician_id && ['reported', 'approved'].includes(fault.status);
  if (waiting && fault.uncovered && !fault.last_chased_at) {
    act.opsKind = null; // "no technician" comes first
    setOps('no_tech');
  }
  // queued for a busy technician too long: ops told once
  if (waiting && !fault.uncovered && age >= QUEUE_H * H && !notices.ops_queue && open) setOps('ops_queue');

  if (!fault.technician_id) return act;
  // a (re-)assignment after the last chase starts over with a first push to the new technician
  const last = fault.last_chased_at && (!fault.assigned_at || Date.parse(fault.last_chased_at) >= Date.parse(fault.assigned_at)) ? Date.parse(fault.last_chased_at) : null;
  const gapOk = last === null || now - last >= CHASE_EVERY_MIN * MIN - MIN;
  // reopened by the outlet ("No, still broken"): the database clears last_chased_at, so the first push says so
  const reopened = last === null && fault.reopened_count > 0;
  const overdue = fault.sla_due_at && now > Date.parse(fault.sla_due_at);
  let chase = false;
  let kind = null;
  if (fault.status === 'on_hold') {
    if (urgent && fault.held_at) {
      const since = Math.max(Date.parse(fault.held_at), last || 0);
      chase = open && now - since >= HOLD_EVERY_H * H - MIN;
      kind = 'hold';
      // ops: once per hold (remembered by when that hold started)
      if (ago(fault.held_at) >= OPS_HOLD_H * H && notices.ops_hold !== fault.held_at && open) setOps('ops_hold');
    }
  } else if (!urgent) {
    // normal priority: just tell them about the job once (and again if the outlet reopens it)
    if (fault.status === 'assigned' && last === null) {
      chase = true;
      kind = reopened ? 'reopened' : 'job';
    }
  } else if (fault.status === 'assigned') {
    // first push straight away (even at night); reminders only while the outlet is open
    chase = last === null || (gapOk && open);
    kind = last === null ? (reopened ? 'reopened' : 'assigned') : overdue ? 'not_arrived_late' : 'not_arrived';
  } else if (fault.status === 'in_progress' && overdue) {
    chase = gapOk && open;
    kind = 'overdue';
  }
  if (chase) Object.assign(act, { chaseTech: true, kind });
  return act;
}

// Is the outlet open at `now`? outlets.operating_hours: { mon: [["10:30","02:00"]], ... } (Malaysia time; a closing
// time at or before the opening time means after midnight). Falls back to opening_time / closing_time; no hours: open.
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const mins = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
export function isOpen(outlet, now = Date.now()) {
  if (!outlet) return true;
  const local = new Date(now + 8 * H);
  const day = local.getUTCDay();
  const t = local.getUTCHours() * 60 + local.getUTCMinutes();
  const oh = outlet.operating_hours && typeof outlet.operating_hours === 'object' ? outlet.operating_hours : null;
  const fallback = mins(outlet.opening_time) !== null && mins(outlet.closing_time) !== null ? [[outlet.opening_time, outlet.closing_time]] : null;
  const ranges = (d) => {
    const key = DAYS[(d + 7) % 7];
    if (oh && Array.isArray(oh[key])) return oh[key];
    return fallback;
  };
  if (!ranges(day) && !ranges(day - 1)) return true; // no hours known
  for (const [a, b] of ranges(day) || []) {
    const s0 = mins(a);
    const e0 = mins(b);
    if (s0 === null || e0 === null) continue;
    if (e0 > s0 ? t >= s0 && t < e0 : t >= s0) return true;
  }
  // yesterday's hours running past midnight
  for (const [a, b] of ranges(day - 1) || []) {
    const s0 = mins(a);
    const e0 = mins(b);
    if (s0 === null || e0 === null) continue;
    if (e0 <= s0 && t < e0) return true;
  }
  return false;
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
  not_arrived_late: {
    en: ['Overdue: you haven\'t checked in — urgent repair #{no}, {code} {outlet}', '{asset} was due to be fixed by {due}. Tap "I\'ve arrived" when you get there, or put it on hold with a reason.'],
    ms: ['Lewat: anda belum daftar masuk — pembaikan segera #{no}, {code} {outlet}', '{asset} sepatutnya siap sebelum {due}. Tekan "Saya sudah sampai" apabila tiba, atau tangguhkan dengan sebab.'],
    zh: ['已逾期：您还没有签到 — 紧急维修 #{no}，{code} {outlet}', '{asset} 应于 {due} 前修好。到达后请点“我已到达”，或说明原因暂停。'],
    my: ['နောက်ကျ- သင် မရောက်သေးပါ — အရေးပေါ် ပြုပြင်ရန် #{no}၊ {code} {outlet}', '{asset} ကို {due} မတိုင်မီ ပြင်ရမည်။ ရောက်လျှင် "ရောက်ပြီ" ကို နှိပ်ပါ၊ သို့မဟုတ် အကြောင်းပြချက်ဖြင့် ခဏရပ်ပါ။'],
  },
  hold: {
    en: ['On hold: urgent repair #{no} — {code} {outlet}', '{asset} has been on hold since {held}. Carry on as soon as you can, or tell operations what is holding it up.'],
    ms: ['Ditangguhkan: pembaikan segera #{no} — {code} {outlet}', '{asset} ditangguhkan sejak {held}. Sambung secepat mungkin, atau beritahu pasukan operasi apa yang menghalang.'],
    zh: ['已暂停：紧急维修 #{no} — {code} {outlet}', '{asset} 自 {held} 起暂停。请尽快继续，或告诉营运团队是什么原因卡住。'],
    my: ['ခဏရပ်ထား- အရေးပေါ် ပြုပြင်ရန် #{no} — {code} {outlet}', '{asset} ကို {held} မှစ၍ ခဏရပ်ထားသည်။ တတ်နိုင်သမျှ မြန်မြန် ဆက်လုပ်ပါ၊ သို့မဟုတ် ဘာကြောင့် ရပ်နေသည်ကို operations သို့ ပြောပါ။'],
  },
  ops_hold: {
    en: ['On hold for 4h+: urgent repair #{no} — {code} {outlet}', '{asset} ({tech}) has been on hold since {held}: {desc}. Check whether it needs help (parts, another technician).'],
    ms: ['Ditangguhkan lebih 4 jam: pembaikan segera #{no} — {code} {outlet}', '{asset} ({tech}) ditangguhkan sejak {held}: {desc}. Semak sama ada perlu bantuan (alat ganti, juruteknik lain).'],
    zh: ['暂停超过 4 小时：紧急维修 #{no} — {code} {outlet}', '{asset}（{tech}）自 {held} 起暂停：{desc}。请确认是否需要协助（零件、其他技术员）。'],
    my: ['၄ နာရီကျော် ခဏရပ်ထား- အရေးပေါ် ပြုပြင်ရန် #{no} — {code} {outlet}', '{asset} ({tech}) ကို {held} မှစ၍ ခဏရပ်ထားသည်: {desc}။ အကူအညီ လိုမလို စစ်ပါ (အစိတ်အပိုင်း၊ နောက်ထပ် နည်းပညာရှင်)။'],
  },
  ops_queue: {
    en: ['Waiting 24h+: fault #{no} — {code} {outlet}', '{asset}: {desc}. Every technician for this outlet is busy, so it is still in the queue. Assign it on the Maintenance board if it can\'t wait.'],
    ms: ['Menunggu lebih 24 jam: kerosakan #{no} — {code} {outlet}', '{asset}: {desc}. Semua juruteknik untuk outlet ini sibuk, jadi ia masih dalam giliran. Tetapkan di papan Penyelenggaraan jika tidak boleh tunggu.'],
    zh: ['等待超过 24 小时：故障 #{no} — {code} {outlet}', '{asset}：{desc}。负责此分店的技术员都在忙，所以仍在排队。如不能等，请在维修看板上指派。'],
    my: ['၂၄ နာရီကျော် စောင့်နေ- ချို့ယွင်းချက် #{no} — {code} {outlet}', '{asset}: {desc}။ ဤဆိုင်ခွဲအတွက် နည်းပညာရှင်အားလုံး အလုပ်များနေသဖြင့် တန်းစီနေဆဲ။ မစောင့်နိုင်လျှင် Maintenance ဘုတ်တွင် တာဝန်ပေးပါ။'],
  },
  ops_stale: {
    en: ['Still open after 3 days: urgent fault #{no} — {code} {outlet}', '{asset}: {desc}. Now: {status}. Reminders to the technician have stopped, please follow up.'],
    ms: ['Masih terbuka selepas 3 hari: kerosakan segera #{no} — {code} {outlet}', '{asset}: {desc}. Sekarang: {status}. Peringatan kepada juruteknik telah berhenti, sila susuli.'],
    zh: ['3 天后仍未完成：紧急故障 #{no} — {code} {outlet}', '{asset}：{desc}。目前：{status}。已停止提醒技术员，请跟进。'],
    my: ['၃ ရက်ကြာ မပြီးသေး- အရေးပေါ် ချို့ယွင်းချက် #{no} — {code} {outlet}', '{asset}: {desc}။ ယခု- {status}။ နည်းပညာရှင်ထံ သတိပေးချက်များ ရပ်ပြီ၊ ဆက်လက် စစ်ဆေးပါ။'],
  },
  confirm: {
    en: ['Is it fixed? Repair #{no}: {asset}', '{tech} marked it fixed on {fixed}. On the Maintenance board tap "Yes, confirm fixed" or "No, still broken". It closes by itself on {close}.'],
    ms: ['Sudah baik? Pembaikan #{no}: {asset}', '{tech} menandakannya siap pada {fixed}. Di papan Penyelenggaraan tekan "Ya, sahkan dibaiki" atau "Tidak, masih rosak". Ia ditutup sendiri pada {close}.'],
    zh: ['修好了吗？维修 #{no}：{asset}', '{tech} 于 {fixed} 标记为已修好。请在维修看板上点“是，确认已修好”或“否，仍然故障”。{close} 将自动关闭。'],
    my: ['ပြင်ပြီးပြီလား။ ပြုပြင်ရန် #{no}: {asset}', '{tech} က {fixed} တွင် ပြင်ပြီးဟု မှတ်ထားသည်။ Maintenance ဘုတ်တွင် "ဟုတ်ကဲ့၊ ပြုပြင်ပြီးကြောင်း အတည်ပြုသည်" သို့မဟုတ် "မဟုတ်ပါ၊ ပျက်နေဆဲ" ကို နှိပ်ပါ။ {close} တွင် အလိုအလျောက် ပိတ်မည်။'],
  },
  ck_back: {
    en: ['Back working: {asset} at {code} {outlet}', 'Fault #{no} was marked fixed at {fixed}. Stock is no longer at risk.'],
    ms: ['Berfungsi semula: {asset} di {code} {outlet}', 'Kerosakan #{no} ditandakan siap pada {fixed}. Stok tidak lagi berisiko.'],
    zh: ['已恢复：{code} {outlet} 的{asset}', '故障 #{no} 已于 {fixed} 标记为修好。库存不再有风险。'],
    my: ['ပြန်အလုပ်လုပ်ပြီ- {code} {outlet} ရှိ {asset}', 'ချို့ယွင်းချက် #{no} ကို {fixed} တွင် ပြင်ပြီးဟု မှတ်ထားသည်။ စတော့ အန္တရာယ် မရှိတော့ပါ။'],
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

const STATUS = {
  reported: { en: 'waiting for a technician', ms: 'menunggu juruteknik', zh: '等待技术员', my: 'နည်းပညာရှင် စောင့်နေ' },
  approved: { en: 'waiting for a technician', ms: 'menunggu juruteknik', zh: '等待技术员', my: 'နည်းပညာရှင် စောင့်နေ' },
  assigned: { en: 'technician not arrived', ms: 'juruteknik belum tiba', zh: '技术员未到达', my: 'နည်းပညာရှင် မရောက်သေး' },
  in_progress: { en: 'being repaired', ms: 'sedang dibaiki', zh: '维修中', my: 'ပြုပြင်နေသည်' },
  on_hold: { en: 'on hold', ms: 'ditangguhkan', zh: '已暂停', my: 'ခဏရပ်ထား' },
};

// ctx: { fault, assetLabel, outlet, techName? }
export function compose(kind, lang, { fault, assetLabel, outlet, techName }) {
  const l = pickLanguage(lang);
  const [title, body] = (T[kind] || T.assigned)[l];
  const desc = String(fault.description || '').replace(/\s+/g, ' ').trim();
  const vars = {
    no: fault.fault_no,
    asset: assetLabel,
    code: outlet?.code || '',
    outlet: String(outlet?.name || '').replace(/^US Pizza /, ''),
    desc: desc.length > 90 ? `${desc.slice(0, 87)}…` : desc,
    due: dmhm(fault.sla_due_at),
    held: dmhm(fault.held_at),
    fixed: dmhm(fault.fixed_at),
    close: fault.fixed_at ? dmhm(new Date(Date.parse(fault.fixed_at) + AUTO_CLOSE_DAYS * DAY).toISOString()) : '–',
    tech: techName || '–',
    status: STATUS[fault.status]?.[l] || fault.status,
  };
  return { title: fill(title, vars), body: fill(body, vars) };
}
