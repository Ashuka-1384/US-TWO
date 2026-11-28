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


-- تماس‌های صوتی Agora
create table if not exists public.calls (
  id          text primary key,
  channel     text not null unique,
  from_user   text not null check (from_user in ('benita', 'matin')),
  to_user     text not null check (to_user in ('benita', 'matin')),
  status      text not null default 'ringing' check (status in ('ringing', 'accepted', 'rejected', 'ended', 'missed')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  answered_at timestamptz,
  ended_at    timestamptz,
  from_seen_at timestamptz,
  to_seen_at   timestamptz
);

alter table public.calls enable row level security;
grant select, insert, update, delete on public.calls to service_role;

-- اضافه کردن ستون‌ها برای دیتابیس‌هایی که جدول calls را از نسخه قبلی ساخته‌اند
alter table public.calls add column if not exists from_seen_at timestamptz;
alter table public.calls add column if not exists to_seen_at timestamptz;


-- ایندکس‌ها: پرس‌وجوی تماس ورودی هر ۲ ثانیه اجرا می‌شود و باید سبک بماند (اجرای دوباره بی‌خطر است)
create index if not exists calls_to_status_idx   on public.calls (to_user, status, created_at desc);
create index if not exists calls_from_status_idx on public.calls (from_user, status, created_at desc);
create index if not exists calls_created_idx     on public.calls (created_at);
create index if not exists subs_user_idx         on public.subs (user_name);
