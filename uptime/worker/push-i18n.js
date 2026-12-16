// Push notification wording per language (the user's hub language setting, profiles.preferred_language).
// Key = the English template used in core.js; English is the key itself, so English output never changes.
// Placeholders like {name} must stay as they are.
export const LANGS = ['en', 'ms', 'zh', 'my'];
export const pickLang = (l) => (LANGS.includes(l) ? l : 'en');

const ms = {
  "🕒 {name} · OPENED LATE · {what} NOT ON YET": "🕒 {name} · BUKA LEWAT · {what} BELUM DIHIDUPKAN",
  "🕒 {what} NOT ON YET": "🕒 {what} BELUM DIHIDUPKAN",
  "✅ {name} · {back} BACK UP": "✅ {name} · {back} PULIH",
  "🕒 OPENED LATE: {name} has not opened yet -- {systems} not switched on since opening time.": "🕒 BUKA LEWAT: {name} belum dibuka — {systems} belum dihidupkan sejak waktu buka.",
  "🕒 Opened late: {systems} not switched on since opening time.": "🕒 Buka lewat: {systems} belum dihidupkan sejak waktu buka.",
  '📹 {name} · ALL CCTV DOWN ({n} devices)': '📹 {name} · SEMUA CCTV ROSAK ({n} peranti)',
  '{name}: NVR and all cameras not replying for {min} min. Check power, cable and network at the outlet.': '{name}: NVR dan semua kamera tiada respons selama {min} minit. Semak kuasa, kabel dan rangkaian di cawangan.',
  '✅ {name} · ALL CCTV BACK ({n} devices)': '✅ {name} · SEMUA CCTV PULIH ({n} peranti)',
  '{name}: NVR and all cameras are replying again.': '{name}: NVR dan semua kamera sudah memberi respons semula.',
  '📹 {name} · LAN {what} NOT RESPONDING': '📹 {name} · LAN {what} TIADA RESPONS',
  '{name}: no reply from {what} for {min} min. Check power, cable and network at the outlet.': '{name}: tiada respons daripada {what} selama {min} minit. Semak kuasa, kabel dan rangkaian di cawangan.',
  '✅ {name} · LAN {what} BACK': '✅ {name} · LAN {what} PULIH',
  '{name}: {what} is replying again.': '{name}: {what} sudah memberi respons semula.',
  '✅ {name} · {back} BACK UP · {icon} {closed} APP CLOSED': '✅ {name} · {back} PULIH · {icon} {closed} APL DITUTUP',
  '{icon} {name} · {what} APP CLOSED': '{icon} {name} · {what} APL DITUTUP',
  '{icon} {name} · {what} DOWN · {closed} APP CLOSED': '{icon} {name} · {what} ROSAK · {closed} APL DITUTUP',
  '📴 App closed (device is on): {systems}. Please contact the outlet staff to open it.': '📴 Apl ditutup (peranti hidup): {systems}. Sila hubungi kakitangan cawangan untuk membukanya.',
  '🚨 CRITICAL: {name} cannot take any orders -- the POS app is closed.': '🚨 KRITIKAL: {name} tidak boleh menerima pesanan — apl POS ditutup.',
  '🚨 CRITICAL: {name} has apps closed on several channels.': '🚨 KRITIKAL: {name} mempunyai apl yang ditutup pada beberapa saluran.',
  '✅ {name} · BACK ONLINE': '✅ {name} · KEMBALI DALAM TALIAN',
  '🚨 {name} · ALL SYSTEMS DOWN (NO SIGNAL)': '🚨 {name} · SEMUA SISTEM ROSAK (TIADA ISYARAT)',
  '✅ {name} · {back} BACK UP · {icon} {still} STILL DOWN': '✅ {name} · {back} PULIH · {icon} {still} MASIH ROSAK',
  '✅ {name} · {back} BACK UP · {icon} {status}': '✅ {name} · {back} PULIH · {icon} {status}',
  '🚨 {name} · ALL SYSTEMS DOWN': '🚨 {name} · SEMUA SISTEM ROSAK',
  '{icon} {name} · {what} DOWN': '{icon} {name} · {what} ROSAK',
  'CRITICAL DOWN': 'GANGGUAN KRITIKAL', DEGRADED: 'TERJEJAS', HEALTHY: 'SIHAT', UNMONITORED: 'TIDAK DIPANTAU',
  'Unknown Outlet': 'Cawangan tidak diketahui',
  '✅ {systems} back online. ': '✅ {systems} kembali dalam talian. ',
  '🚨 CRITICAL OUTAGE: {name} cannot take any orders -- POS is completely down ({systems}). Dispatch immediately to restore service.':
    '🚨 GANGGUAN KRITIKAL: {name} tidak boleh menerima pesanan — POS rosak sepenuhnya ({systems}). Hantar bantuan segera untuk memulihkan perkhidmatan.',
  '🚨 CRITICAL OUTAGE: {name} has multiple channels completely down: {systems}. Dispatch immediately to restore service.':
    '🚨 GANGGUAN KRITIKAL: {name} mempunyai beberapa saluran yang rosak sepenuhnya: {systems}. Hantar bantuan segera untuk memulihkan perkhidmatan.',
  '⚠️ DEGRADED SERVICE: {name} is operating at reduced capacity.': '⚠️ PERKHIDMATAN TERJEJAS: {name} beroperasi pada kapasiti berkurang.',
  'Still fully down': 'Masih rosak sepenuhnya', 'Fully down': 'Rosak sepenuhnya', 'Still partially down': 'Masih rosak sebahagian', 'Partially down': 'Rosak sebahagian',
  '✅ RESOLVED: {name} has recovered to normal operations. All channels online.': '✅ SELESAI: {name} telah pulih seperti biasa. Semua saluran dalam talian.',
  'INFO: {name} status is {status}': 'INFO: status {name} ialah {status}',
};

const zh = {
  "🕒 {name} · OPENED LATE · {what} NOT ON YET": "🕒 {name} · 延迟开店 · {what} 尚未开机",
  "🕒 {what} NOT ON YET": "🕒 {what} 尚未开机",
  "✅ {name} · {back} BACK UP": "✅ {name} · {back} 已恢复",
  "🕒 OPENED LATE: {name} has not opened yet -- {systems} not switched on since opening time.": "🕒 延迟开店：{name} 尚未开店 — 自营业时间起 {systems} 尚未开机。",
  "🕒 Opened late: {systems} not switched on since opening time.": "🕒 延迟开店：自营业时间起 {systems} 尚未开机。",
  '📹 {name} · ALL CCTV DOWN ({n} devices)': '📹 {name} · 所有监控摄像头离线（{n} 台设备）',
  '{name}: NVR and all cameras not replying for {min} min. Check power, cable and network at the outlet.': '{name}：NVR 和所有摄像头已 {min} 分钟无响应。请检查门店的电源、线缆和网络。',
  '✅ {name} · ALL CCTV BACK ({n} devices)': '✅ {name} · 所有监控摄像头已恢复（{n} 台设备）',
  '{name}: NVR and all cameras are replying again.': '{name}：NVR 和所有摄像头已恢复响应。',
  '📹 {name} · LAN {what} NOT RESPONDING': '📹 {name} · 局域网 {what} 无响应',
  '{name}: no reply from {what} for {min} min. Check power, cable and network at the outlet.': '{name}：{what} 已 {min} 分钟无响应。请检查分店的电源、网线和网络。',
  '✅ {name} · LAN {what} BACK': '✅ {name} · 局域网 {what} 已恢复',
  '{name}: {what} is replying again.': '{name}：{what} 已恢复响应。',
  '✅ {name} · {back} BACK UP · {icon} {closed} APP CLOSED': '✅ {name} · {back} 已恢复 · {icon} {closed} 应用已关闭',
  '{icon} {name} · {what} APP CLOSED': '{icon} {name} · {what} 应用已关闭',
  '{icon} {name} · {what} DOWN · {closed} APP CLOSED': '{icon} {name} · {what} 故障 · {closed} 应用已关闭',
  '📴 App closed (device is on): {systems}. Please contact the outlet staff to open it.': '📴 应用已关闭（设备开机）：{systems}。请联系分店员工重新打开。',
  '🚨 CRITICAL: {name} cannot take any orders -- the POS app is closed.': '🚨 严重：{name} 无法接单 —— POS 应用已关闭。',
  '🚨 CRITICAL: {name} has apps closed on several channels.': '🚨 严重：{name} 多个渠道的应用已关闭。',
  '✅ {name} · BACK ONLINE': '✅ {name} · 已恢复在线',
  '🚨 {name} · ALL SYSTEMS DOWN (NO SIGNAL)': '🚨 {name} · 所有系统故障（无信号）',
  '✅ {name} · {back} BACK UP · {icon} {still} STILL DOWN': '✅ {name} · {back} 已恢复 · {icon} {still} 仍故障',
  '✅ {name} · {back} BACK UP · {icon} {status}': '✅ {name} · {back} 已恢复 · {icon} {status}',
  '🚨 {name} · ALL SYSTEMS DOWN': '🚨 {name} · 所有系统故障',
  '{icon} {name} · {what} DOWN': '{icon} {name} · {what} 故障',
  'CRITICAL DOWN': '严重故障', DEGRADED: '部分受影响', HEALTHY: '正常', UNMONITORED: '未监控',
  'Unknown Outlet': '未知分店',
  '✅ {systems} back online. ': '✅ {systems} 已恢复在线。',
  '🚨 CRITICAL OUTAGE: {name} cannot take any orders -- POS is completely down ({systems}). Dispatch immediately to restore service.':
    '🚨 严重故障：{name} 无法接单 —— POS 完全故障（{systems}）。请立即派人恢复服务。',
  '🚨 CRITICAL OUTAGE: {name} has multiple channels completely down: {systems}. Dispatch immediately to restore service.':
    '🚨 严重故障：{name} 多个渠道完全故障：{systems}。请立即派人恢复服务。',
  '⚠️ DEGRADED SERVICE: {name} is operating at reduced capacity.': '⚠️ 服务受影响：{name} 运营能力下降。',
  'Still fully down': '仍完全故障', 'Fully down': '完全故障', 'Still partially down': '仍部分故障', 'Partially down': '部分故障',
  '✅ RESOLVED: {name} has recovered to normal operations. All channels online.': '✅ 已解决：{name} 已恢复正常运营，所有渠道在线。',
  'INFO: {name} status is {status}': '信息：{name} 状态为 {status}',
};

const my = {
  "🕒 {name} · OPENED LATE · {what} NOT ON YET": "🕒 {name} · ဆိုင်ဖွင့်နောက်ကျ · {what} မဖွင့်ရသေး",
  "🕒 {what} NOT ON YET": "🕒 {what} မဖွင့်ရသေး",
  "✅ {name} · {back} BACK UP": "✅ {name} · {back} ပြန်ကောင်းပြီ",
  "🕒 OPENED LATE: {name} has not opened yet -- {systems} not switched on since opening time.": "🕒 ဆိုင်ဖွင့်နောက်ကျ: {name} မဖွင့်ရသေးပါ — ဆိုင်ဖွင့်ချိန်ကတည်းက {systems} ကို မဖွင့်ရသေးပါ။",
  "🕒 Opened late: {systems} not switched on since opening time.": "🕒 ဆိုင်ဖွင့်နောက်ကျ: ဆိုင်ဖွင့်ချိန်ကတည်းက {systems} ကို မဖွင့်ရသေးပါ။",
  '📹 {name} · ALL CCTV DOWN ({n} devices)': '📹 {name} · CCTV အားလုံး ပျက်နေ (စက် {n} လုံး)',
  '{name}: NVR and all cameras not replying for {min} min. Check power, cable and network at the outlet.': '{name}: NVR နှင့် ကင်မရာအားလုံး {min} မိနစ် တုံ့ပြန်မှု မရှိ။ ဆိုင်ရှိ လျှပ်စစ်၊ ကြိုးနှင့် ကွန်ရက်ကို စစ်ဆေးပါ။',
  '✅ {name} · ALL CCTV BACK ({n} devices)': '✅ {name} · CCTV အားလုံး ပြန်ကောင်းသွား (စက် {n} လုံး)',
  '{name}: NVR and all cameras are replying again.': '{name}: NVR နှင့် ကင်မရာအားလုံး ပြန်လည်တုံ့ပြန်နေပါပြီ။',
  '📹 {name} · LAN {what} NOT RESPONDING': '📹 {name} · LAN {what} တုံ့ပြန်မှု မရှိ',
  '{name}: no reply from {what} for {min} min. Check power, cable and network at the outlet.': '{name}: {what} မှ {min} မိနစ် တုံ့ပြန်မှု မရှိပါ။ ဆိုင်ခွဲရှိ မီးလိုင်း၊ ကေဘယ်နှင့် ကွန်ရက်ကို စစ်ဆေးပါ။',
  '✅ {name} · LAN {what} BACK': '✅ {name} · LAN {what} ပြန်ကောင်းသွား',
  '{name}: {what} is replying again.': '{name}: {what} ပြန်လည် တုံ့ပြန်နေပါပြီ။',
  '✅ {name} · {back} BACK UP · {icon} {closed} APP CLOSED': '✅ {name} · {back} ပြန်ကောင်းပြီ · {icon} {closed} အက်ပ် ပိတ်ထား',
  '{icon} {name} · {what} APP CLOSED': '{icon} {name} · {what} အက်ပ် ပိတ်ထား',
  '{icon} {name} · {what} DOWN · {closed} APP CLOSED': '{icon} {name} · {what} ပျက်နေ · {closed} အက်ပ် ပိတ်ထား',
  '📴 App closed (device is on): {systems}. Please contact the outlet staff to open it.': '📴 အက်ပ် ပိတ်ထားသည် (စက် ဖွင့်ထား): {systems}။ ပြန်ဖွင့်ရန် ဆိုင်ဝန်ထမ်းကို ဆက်သွယ်ပါ။',
  '🚨 CRITICAL: {name} cannot take any orders -- the POS app is closed.': '🚨 အရေးကြီး- {name} သည် အော်ဒါ မလက်ခံနိုင်ပါ — POS အက်ပ် ပိတ်ထားသည်။',
  '🚨 CRITICAL: {name} has apps closed on several channels.': '🚨 အရေးကြီး- {name} တွင် ချန်နယ်များစွာ၌ အက်ပ် ပိတ်ထားသည်။',
  '✅ {name} · BACK ONLINE': '✅ {name} · ပြန်လည် အွန်လိုင်း',
  '🚨 {name} · ALL SYSTEMS DOWN (NO SIGNAL)': '🚨 {name} · စနစ်အားလုံး ပျက်နေ (အချက်ပြမှု မရှိ)',
  '✅ {name} · {back} BACK UP · {icon} {still} STILL DOWN': '✅ {name} · {back} ပြန်ကောင်းပြီ · {icon} {still} ပျက်နေဆဲ',
  '✅ {name} · {back} BACK UP · {icon} {status}': '✅ {name} · {back} ပြန်ကောင်းပြီ · {icon} {status}',
  '🚨 {name} · ALL SYSTEMS DOWN': '🚨 {name} · စနစ်အားလုံး ပျက်နေ',
  '{icon} {name} · {what} DOWN': '{icon} {name} · {what} ပျက်နေ',
  'CRITICAL DOWN': 'အရေးကြီး ပျက်နေ', DEGRADED: 'တစ်စိတ်တစ်ပိုင်း ထိခိုက်', HEALTHY: 'ကောင်းမွန်', UNMONITORED: 'မစောင့်ကြည့်ရသေး',
  'Unknown Outlet': 'အမည်မသိ ဆိုင်ခွဲ',
  '✅ {systems} back online. ': '✅ {systems} ပြန်လည် အွန်လိုင်းဖြစ်ပြီ။ ',
  '🚨 CRITICAL OUTAGE: {name} cannot take any orders -- POS is completely down ({systems}). Dispatch immediately to restore service.':
    '🚨 အရေးကြီး ပျက်ယွင်းမှု- {name} သည် အော်ဒါ မလက်ခံနိုင်ပါ — POS လုံးဝ ပျက်နေသည် ({systems})။ ဝန်ဆောင်မှု ပြန်ရရန် ချက်ချင်း လူလွှတ်ပါ။',
  '🚨 CRITICAL OUTAGE: {name} has multiple channels completely down: {systems}. Dispatch immediately to restore service.':
    '🚨 အရေးကြီး ပျက်ယွင်းမှု- {name} တွင် ချန်နယ်များစွာ လုံးဝ ပျက်နေသည်- {systems}။ ဝန်ဆောင်မှု ပြန်ရရန် ချက်ချင်း လူလွှတ်ပါ။',
  '⚠️ DEGRADED SERVICE: {name} is operating at reduced capacity.': '⚠️ ဝန်ဆောင်မှု ထိခိုက်- {name} သည် စွမ်းဆောင်ရည် လျော့နည်းစွာ လည်ပတ်နေသည်။',
  'Still fully down': 'လုံးဝ ပျက်နေဆဲ', 'Fully down': 'လုံးဝ ပျက်နေ', 'Still partially down': 'တစ်စိတ်တစ်ပိုင်း ပျက်နေဆဲ', 'Partially down': 'တစ်စိတ်တစ်ပိုင်း ပျက်နေ',
  '✅ RESOLVED: {name} has recovered to normal operations. All channels online.': '✅ ဖြေရှင်းပြီး- {name} ပုံမှန်အတိုင်း ပြန်လည်လည်ပတ်နေပြီ။ ချန်နယ်အားလုံး အွန်လိုင်း။',
  'INFO: {name} status is {status}': 'အချက်အလက်- {name} ၏ အခြေအနေမှာ {status}',
};

const STRINGS = { ms, zh, my };

export function tr(lang, en, vars) {
  let s = (lang !== 'en' && STRINGS[lang]?.[en]) || en;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}
