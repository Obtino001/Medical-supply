-- Remove login/admin authentication requirement so opening the app goes straight into the workspace.
-- Safe & non-destructive: preserves all existing shops, surveys, products, price_records, orders, and mappings.
-- Security note: enabling `anon` workspace access allows anyone who has your Supabase URL/anon key or app URL
-- to read and modify workspace data without signing in. Run this only if you intentionally want no-login direct access.

-- 1. Resolve workspace without requiring auth.uid()
create or replace function public.current_ws() returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select workspace_id from public.workspace_members where user_id = auth.uid() limit 1),
    (select id from public.workspaces order by created_at limit 1)
  )
$$;

create or replace function public.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.workspaces where id = ws)
$$;

create or replace function public.is_admin(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.workspaces where id = ws)
$$;

-- 2. saved_views used user_id NOT NULL default auth.uid(); allow NULL in direct no-login mode
alter table public.saved_views alter column user_id drop not null;

-- 3. Grant table/view/RPC permissions to anon as well as authenticated
grant usage on schema public to anon, authenticated;
grant select, update on public.workspaces to anon, authenticated;
grant select on public.workspace_members to anon, authenticated;
grant select on public.audit_events to anon, authenticated;
grant select on public.current_offers to anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'shops','surveys','import_jobs','import_mapping_presets','import_rows',
    'products','product_identifiers','product_aliases','match_decisions',
    'price_records','opportunity_status','saved_views','export_profiles',
    'match_rejections','wishlist_items',
    'manufacturer_mappings','purchase_orders','purchase_order_items'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('grant select, insert, update, delete on public.%I to anon, authenticated', t);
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

drop policy if exists ws_select on public.workspaces;
create policy ws_select on public.workspaces for select to anon, authenticated using (public.is_member(id));
drop policy if exists ws_update on public.workspaces;
create policy ws_update on public.workspaces for update to anon, authenticated using (public.is_admin(id)) with check (public.is_admin(id));

drop policy if exists wm_select on public.workspace_members;
create policy wm_select on public.workspace_members for select to anon, authenticated using (public.is_member(workspace_id));

drop policy if exists audit_sel on public.audit_events;
create policy audit_sel on public.audit_events for select to anon, authenticated using (public.is_member(workspace_id));

-- 4. Grant RPC execution to anon & authenticated (preserving signature safety)
do $$
begin
  if to_regprocedure('public.commit_import(jsonb,jsonb,jsonb,jsonb)') is not null then
    grant execute on function public.commit_import(jsonb, jsonb, jsonb, jsonb) to anon, authenticated;
  end if;
  if to_regprocedure('public.rematch_price_record(uuid,uuid,boolean)') is not null then
    grant execute on function public.rematch_price_record(uuid, uuid, boolean) to anon, authenticated;
  end if;
  if to_regprocedure('public.undo_match_decision(uuid)') is not null then
    grant execute on function public.undo_match_decision(uuid) to anon, authenticated;
  end if;
  if to_regprocedure('public.reject_match(uuid,uuid)') is not null then
    grant execute on function public.reject_match(uuid, uuid) to anon, authenticated;
  end if;
  if to_regprocedure('public.cleanup_superseded_shop_records(uuid,uuid,uuid,text,uuid[],text[],text[])') is not null then
    grant execute on function public.cleanup_superseded_shop_records(uuid, uuid, uuid, text, uuid[], text[], text[]) to anon, authenticated;
  end if;
end $$;
