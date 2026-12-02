-- Enable Direct Open Workspace Access (No Login / No Password / No Email OTP Rate Limits).
-- Preserves all existing shops, surveys, products, price records, mappings, wishlists, and purchase orders
-- attached to your existing Hafsa Medicose workspace.
--
-- SECURITY NOTE: Once run, anyone who opens your app URL can read and update workspace data directly
-- without signing in. Use this only if your app URL is kept private or for single-business convenience.
-- Never use or expose Supabase service_role keys on the frontend.

-- 1. Ensure at least one workspace exists & resolve the active workspace even when `anon` (no login)
insert into public.workspaces (name)
select 'Hafsa Medicose'
where not exists (select 1 from public.workspaces);

create or replace function public.current_ws() returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select workspace_id from public.workspace_members where user_id = auth.uid() limit 1),
    (select id from public.workspaces order by created_at limit 1)
  )
$$;

create or replace function public.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select ws is not null and ws = public.current_ws()
$$;

create or replace function public.is_admin(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select ws is not null and ws = public.current_ws()
$$;

-- 2. Allow anonymous inserts into saved_views without auth.uid()
alter table public.saved_views
  alter column user_id drop not null;

-- 3. Grant table, sequence, view, and RPC privileges to both `anon` and `authenticated`
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
grant select on public.current_offers to anon, authenticated;

grant execute on function public.current_ws() to anon, authenticated;
grant execute on function public.is_member(uuid) to anon, authenticated;
grant execute on function public.is_admin(uuid) to anon, authenticated;
grant execute on function public.commit_import(jsonb, jsonb, jsonb, jsonb) to anon, authenticated;
grant execute on function public.rematch_price_record(uuid, uuid, boolean) to anon, authenticated;
grant execute on function public.undo_match_decision(uuid) to anon, authenticated;
grant execute on function public.reject_match(uuid, uuid) to anon, authenticated;

do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'cleanup_superseded_shop_records'
  ) then
    execute 'grant execute on function public.cleanup_superseded_shop_records(uuid, uuid, uuid, text, uuid[], text[], text[]) to anon, authenticated';
  end if;
end $$;

-- 4. Update RLS policies across all workspace tables so `anon` direct workspace access works cleanly
drop policy if exists ws_select on public.workspaces;
create policy ws_select on public.workspaces for select to anon, authenticated using (public.is_member(id));

drop policy if exists ws_update on public.workspaces;
create policy ws_update on public.workspaces for update to anon, authenticated using (public.is_admin(id)) with check (public.is_admin(id));

drop policy if exists wm_select on public.workspace_members;
create policy wm_select on public.workspace_members for select to anon, authenticated using (public.is_member(workspace_id));

drop policy if exists audit_sel on public.audit_events;
create policy audit_sel on public.audit_events for select to anon, authenticated using (public.is_member(workspace_id));

do $$
declare t text;
begin
  foreach t in array array[
    'shops','surveys','import_jobs','import_mapping_presets','import_rows','products',
    'product_identifiers','product_aliases','match_decisions','price_records',
    'opportunity_status','saved_views','export_profiles','match_rejections',
    'wishlist_items','manufacturer_mappings','purchase_orders','purchase_order_items'
  ] loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists %1$s_sel on public.%1$I', t);
      execute format('create policy %1$s_sel on public.%1$I for select to anon, authenticated using (public.is_member(workspace_id))', t);
      execute format('drop policy if exists %1$s_ins on public.%1$I', t);
      execute format('create policy %1$s_ins on public.%1$I for insert to anon, authenticated with check (public.is_member(workspace_id))', t);
      execute format('drop policy if exists %1$s_upd on public.%1$I', t);
      execute format('create policy %1$s_upd on public.%1$I for update to anon, authenticated using (public.is_member(workspace_id)) with check (public.is_member(workspace_id))', t);
      execute format('drop policy if exists %1$s_del on public.%1$I', t);
      execute format('create policy %1$s_del on public.%1$I for delete to anon, authenticated using (public.is_member(workspace_id))', t);
    end if;
  end loop;
end $$;
