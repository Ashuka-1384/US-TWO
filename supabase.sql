-- این رو فقط یک‌بار توی Supabase → SQL Editor اجرا کن (فقط اگه از Supabase استفاده می‌کنی)
create table if not exists subs (
  endpoint text primary key,
  user_name text not null,
  subscription jsonb not null
);
