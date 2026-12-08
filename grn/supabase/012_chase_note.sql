-- 1/10: GRN chases no longer say "reminder n of 3" (a GRN can turn missing before the 3rd reminder since 009).
-- {note} = "counted as missing after <date> if not keyed" / "now marked missing" (stock counts: reminder n of max),
-- filled in worker/rules.js compose().
update grn_chaser.message_templates set body = replace(body, '(reminder {reminder} of {max})', '({note})') where template_key = 'chase' and language = 'en';
update grn_chaser.message_templates set body = replace(body, '(peringatan {reminder} daripada {max})', '({note})') where template_key = 'chase' and language = 'ms';
update grn_chaser.message_templates set body = replace(body, '（第 {reminder}/{max} 次提醒）', '（{note}）') where template_key = 'chase' and language = 'zh';
update grn_chaser.message_templates set body = replace(body, '(သတိပေးချက် {reminder}/{max})', '({note})') where template_key = 'chase' and language = 'my';
