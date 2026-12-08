-- 1/10: reminder to the operations team when no Codemax report has been uploaded today (worker remindUploads).
alter table grn_chaser.chase_log drop constraint if exists chase_log_level_check;
alter table grn_chaser.chase_log add constraint chase_log_level_check
  check (level in ('reminder', 'chase', 'escalation', 'summary', 'upload_reminder'));
