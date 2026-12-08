create table public.admin_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://[^[:space:]]+$' and char_length(endpoint) <= 2048),
  p256dh text not null check (char_length(p256dh) between 20 and 256),
  auth text not null check (char_length(auth) between 10 and 256),
  user_agent text not null default '' check (char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index admin_push_subscriptions_profile_idx
  on public.admin_push_subscriptions(profile_id);

alter table public.admin_push_subscriptions enable row level security;
revoke all on public.admin_push_subscriptions from public, anon, authenticated;
grant all on public.admin_push_subscriptions to service_role;

create or replace function public.get_admin_push_vapid_private_key()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select decrypted_secret
  from vault.decrypted_secrets
  where name = 'admin_push_vapid_private_key'
  limit 1;
$$;

revoke all on function public.get_admin_push_vapid_private_key() from public, anon, authenticated;
grant execute on function public.get_admin_push_vapid_private_key() to service_role;
