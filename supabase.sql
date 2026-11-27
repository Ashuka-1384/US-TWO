-- این فایل رو فقط یک‌بار در Supabase → SQL Editor اجرا کن (Run).
-- اجرای دوباره‌اش ضرر نداره.

create table if not exists public.subs (
  endpoint     text primary key,
  user_name    text not null,
  subscription jsonb not null,
  created_at   timestamptz not null default now()
);

-- دسترسی از بیرون (anon / کلید public) بسته بمونه؛ فقط سرور ما با کلید secret کار می‌کنه
alter table public.subs enable row level security;

-- ⚠️ این خط، مهم‌ترین قسمته:
-- سوپابیس از ۳۰ می ۲۰۲۶ دیگه جدول‌های جدید رو خودکار در دسترس API نمی‌ذاره.
-- بدون این GRANT خطای "permission denied for table subs" (کد 42501) می‌گیری،
-- حتی با کلید service_role / secret.
grant select, insert, update, delete on public.subs to service_role;
