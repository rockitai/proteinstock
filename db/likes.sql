-- Product hearts (1.12.2026): public like counter per product, shown on the product cards.
-- Run once in the Supabase SQL editor (and in the new database after the move). Idempotent.
create table if not exists public.product_likes (
  product_id text primary key,
  n integer not null default 0 check (n >= 0),
  updated_at timestamptz not null default now()
);
alter table public.product_likes enable row level security;   -- no direct table access; only the functions below

-- +1 / -1 for one product (the browser remembers which hearts this visitor pressed)
create or replace function public.ps_like(p_id text, p_on boolean)
returns integer language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  if p_id is null or p_id !~ '^[a-z0-9]{4,12}$' then raise exception 'bad_id'; end if;
  insert into product_likes(product_id, n) values (p_id, case when p_on then 1 else 0 end)
  on conflict (product_id) do update
    set n = greatest(0, product_likes.n + case when p_on then 1 else -1 end), updated_at = now()
  returning n into v;
  return v;
end $$;

-- all counts as {"<product id>": n, ...}
create or replace function public.ps_like_counts()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(product_id, n), '{}'::jsonb) from product_likes where n > 0;
$$;

grant execute on function public.ps_like(text, boolean) to anon, authenticated;
grant execute on function public.ps_like_counts() to anon, authenticated;
