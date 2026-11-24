-- Feature: Automatically remove superseded old shop price records when importing a new survey / price list.
-- Supports three modes passed via p_job->>'replace_mode':
--   'duplicates' (default): remove old records for the SAME shop matching any imported product_id, source_key, or normalized title,
--                           keeping non-duplicate items from previous surveys untouched.
--   'all':                  remove all prior price_records for the SAME shop before inserting the new survey.
--   'none':                 append without removing older records.
-- Idempotent & safe for both admin and partner workspace members.

create or replace function public.cleanup_superseded_shop_records(
  p_ws uuid,
  p_shop uuid,
  p_exclude_job uuid,
  p_mode text,
  p_prod_ids uuid[],
  p_source_keys text[],
  p_norm_titles text[]
) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_mode text := coalesce(nullif(lower(trim(p_mode)), ''), 'duplicates');
  v_deleted int := 0;
begin
  if p_ws is null or p_ws is distinct from public.current_ws() or not public.is_member(p_ws) then
    raise exception 'Not a workspace member';
  end if;
  if v_mode = 'none' then
    return 0;
  end if;

  if v_mode = 'all' then
    delete from public.price_records pr
    where pr.workspace_id = p_ws
      and pr.shop_id = p_shop
      and pr.import_job_id is distinct from p_exclude_job;
    get diagnostics v_deleted = row_count;
    return v_deleted;
  end if;

  -- Default 'duplicates': remove old records at this shop matching any imported product_id, source_key, or normalized title
  delete from public.price_records pr
  where pr.workspace_id = p_ws
    and pr.shop_id = p_shop
    and pr.import_job_id is distinct from p_exclude_job
    and (
      (pr.product_id is not null and cardinality(p_prod_ids) > 0 and pr.product_id = any(p_prod_ids))
      or (
        cardinality(p_norm_titles) > 0
        and trim(regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(lower(coalesce(pr.original_title, '')), '[^a-z0-9]+', ' ', 'g'),
              '([0-9])([a-z])', '\1 \2', 'g'
            ),
            '([a-z])([0-9])', '\1 \2', 'g'
          ),
          '\s+', ' ', 'g'
        )) = any(p_norm_titles)
      )
      or (
        cardinality(p_source_keys) > 0
        and (
          (
            pr.original_code is not null
            and length(trim(pr.original_code)) > 0
            and ('code:' || lower(trim(pr.original_code))) = any(p_source_keys)
          )
          or ('title:' || regexp_replace(lower(trim(coalesce(pr.original_title, ''))), '\s+', ' ', 'g')) = any(p_source_keys)
        )
      )
    );
  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;

revoke all on function public.cleanup_superseded_shop_records(uuid, uuid, uuid, text, uuid[], text[], text[]) from public;
grant execute on function public.cleanup_superseded_shop_records(uuid, uuid, uuid, text, uuid[], text[], text[]) to authenticated;

create or replace function public.commit_import(
  p_job jsonb, p_rows jsonb, p_new_products jsonb, p_decisions jsonb default '[]'::jsonb
) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  ws uuid := public.current_ws();
  v_job uuid; v_survey uuid := (p_job->>'survey_id')::uuid; v_shop uuid := (p_job->>'shop_id')::uuid;
  v_obs date;
  v_replace_mode text := coalesce(nullif(lower(trim(p_job->>'replace_mode')), ''), 'duplicates');
  pmap jsonb := '{}'::jsonb; np jsonb; pid uuid;
  r jsonb; md jsonb; v_rowid uuid; v_prod uuid;
  n_imp int := 0; n_skip int := 0; n_err int := 0; n_replaced int := 0;
  v_imp_prods uuid[] := array[]::uuid[];
  v_imp_keys text[] := array[]::text[];
  v_imp_titles text[] := array[]::text[];
  v_sk text; v_nt text;
begin
  if ws is null then raise exception 'Not a workspace member'; end if;
  if v_replace_mode not in ('duplicates', 'all', 'none') then
    v_replace_mode := 'duplicates';
  end if;
  if v_survey is null then
    insert into surveys(workspace_id, shop_id, survey_date, notes)
    values (ws, v_shop, coalesce(nullif(p_job->>'survey_date','')::date, current_date), p_job->>'survey_notes')
    returning id, survey_date into v_survey, v_obs;
  else
    select survey_date into v_obs from surveys where id = v_survey and shop_id = v_shop and workspace_id = ws;
    if v_obs is null then raise exception 'Survey not found for this shop'; end if;
  end if;
  if not exists (select 1 from shops where id = v_shop and workspace_id = ws) then raise exception 'Shop not found'; end if;

  select count(*) filter (where e->>'status' = 'import'), count(*) filter (where e->>'status' = 'error'),
         count(*) filter (where e->>'status' not in ('import','error'))
    into n_imp, n_err, n_skip from jsonb_array_elements(p_rows) e;

  insert into import_jobs(workspace_id, survey_id, shop_id, filename, file_hash, file_size, mapping, options,
                          row_total, row_imported, row_skipped, row_errors)
  values (ws, v_survey, v_shop, p_job->>'filename', p_job->>'file_hash', nullif(p_job->>'file_size','')::bigint,
          p_job->'mapping', p_job->'options', jsonb_array_length(p_rows), n_imp, n_skip, n_err)
  returning id into v_job;

  -- Upsert new products safely on identity_key to prevent duplicate product creation under concurrent imports
  for np in select * from jsonb_array_elements(p_new_products) loop
    insert into products(workspace_id, name, normalized_name, brand, manufacturer, active_ingredient,
        strength_value, strength_unit, weight_value, weight_unit, pack_size, dosage_form, variant,
        barcode, mfr_code, country_of_origin, identity_key)
    values (ws, np->>'name', np->>'normalized_name', nullif(np->>'brand',''), nullif(np->>'manufacturer',''), nullif(np->>'active_ingredient',''),
        nullif(np->>'strength_value','')::numeric, nullif(np->>'strength_unit',''),
        nullif(np->>'weight_value','')::numeric, nullif(np->>'weight_unit',''),
        nullif(np->>'pack_size','')::int, nullif(np->>'dosage_form',''), nullif(np->>'variant',''),
        nullif(np->>'barcode',''), nullif(np->>'mfr_code',''), nullif(np->>'country_of_origin',''), nullif(np->>'identity_key',''))
    on conflict (workspace_id, identity_key) where identity_key is not null and archived = false
    do update set
      manufacturer = coalesce(products.manufacturer, excluded.manufacturer),
      country_of_origin = coalesce(products.country_of_origin, excluded.country_of_origin),
      brand = coalesce(products.brand, excluded.brand)
    returning id into pid;
    pmap := pmap || jsonb_build_object(np->>'temp_key', pid::text);
  end loop;

  -- Collect resolved product IDs, source keys, and normalized titles for rows being imported
  for r in select * from jsonb_array_elements(p_rows) loop
    if r->>'status' = 'import' then
      v_prod := coalesce(nullif(r->>'product_id','')::uuid, nullif(pmap->>(r->>'temp_key'),'')::uuid);
      if v_prod is not null then
        v_imp_prods := array_append(v_imp_prods, v_prod);
      end if;
      v_sk := nullif(trim(coalesce(r->>'source_key', '')), '');
      if v_sk is not null then
        v_imp_keys := array_append(v_imp_keys, v_sk);
      end if;
      if coalesce(trim(r->>'original_code'), '') <> '' then
        v_imp_keys := array_append(v_imp_keys, 'code:' || lower(trim(r->>'original_code')));
      end if;
      v_nt := trim(regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(lower(coalesce(r->>'original_title', '')), '[^a-z0-9]+', ' ', 'g'),
            '([0-9])([a-z])', '\1 \2', 'g'
          ),
          '([a-z])([0-9])', '\1 \2', 'g'
        ),
        '\s+', ' ', 'g'
      ));
      if v_nt <> '' then
        v_imp_titles := array_append(v_imp_titles, v_nt);
        v_imp_keys := array_append(v_imp_keys, 'title:' || regexp_replace(lower(trim(r->>'original_title')), '\s+', ' ', 'g'));
      end if;
    end if;
  end loop;

  -- Remove superseded old shop price_records before inserting the new survey's items
  if v_replace_mode <> 'none' then
    n_replaced := public.cleanup_superseded_shop_records(
      ws,
      v_shop,
      v_job,
      v_replace_mode,
      (select coalesce(array_agg(distinct x), array[]::uuid[]) from unnest(v_imp_prods) x),
      (select coalesce(array_agg(distinct x), array[]::text[]) from unnest(v_imp_keys) x),
      (select coalesce(array_agg(distinct x), array[]::text[]) from unnest(v_imp_titles) x)
    );
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    insert into import_rows(workspace_id, import_job_id, row_number, raw, status, error)
    values (ws, v_job, (r->>'row_number')::int, coalesce(r->'raw','{}'::jsonb),
            case r->>'status' when 'import' then 'imported' when 'error' then 'error' else 'skipped' end, r->>'error')
    returning id into v_rowid;

    if r->>'status' = 'import' then
      v_prod := coalesce(nullif(r->>'product_id','')::uuid, nullif(pmap->>(r->>'temp_key'),'')::uuid);
      insert into price_records(workspace_id, product_id, shop_id, survey_id, import_job_id, import_row_id, observed_on,
          original_title, original_code, base_price, mrp, discount_pct, flat_discount, scheme_text, bonus_buy, bonus_free,
          min_order_qty, pack_size, availability, expiry, valid_until, tax_included, price_is_net, combine_discounts,
          effective_cost, scheme_status, calc_notes, match_status, match_candidates, source_attrs, notes)
      values (ws, v_prod, v_shop, v_survey, v_job, v_rowid, v_obs,
          r->>'original_title', r->>'original_code', nullif(r->>'base_price','')::numeric, nullif(r->>'mrp','')::numeric,
          nullif(r->>'discount_pct','')::numeric, nullif(r->>'flat_discount','')::numeric, r->>'scheme_text',
          nullif(r->>'bonus_buy','')::numeric, nullif(r->>'bonus_free','')::numeric, nullif(r->>'min_order_qty','')::numeric,
          nullif(r->>'pack_size','')::int, r->>'availability', r->>'expiry', nullif(r->>'valid_until','')::date,
          nullif(r->>'tax_included','')::boolean, coalesce((r->>'price_is_net')::boolean, false),
          coalesce((r->>'combine_discounts')::boolean, false),
          nullif(r->>'effective_cost','')::numeric, coalesce(r->>'scheme_status','ok'), r->>'calc_notes',
          case when v_prod is null and r->>'match_status' in ('exact','high','manual') then 'unmatched' else coalesce(r->>'match_status','unmatched') end,
          r->'match_candidates', r->'source_attrs', r->>'notes');

      if v_prod is not null then
        insert into product_aliases(workspace_id, product_id, shop_id, title)
          values (ws, v_prod, v_shop, r->>'original_title') on conflict do nothing;
        if coalesce(r->>'original_code','') <> '' then
          insert into product_identifiers(workspace_id, product_id, kind, value, shop_id)
            values (ws, v_prod, 'supplier_code', r->>'original_code', v_shop) on conflict do nothing;
        end if;
        if coalesce(r->>'enrich_manufacturer','') <> '' or coalesce(r->>'enrich_country','') <> '' then
          update products
          set
            manufacturer = coalesce(manufacturer, nullif(r->>'enrich_manufacturer','')),
            country_of_origin = coalesce(country_of_origin, nullif(r->>'enrich_country',''))
          where id = v_prod and workspace_id = ws
            and ((manufacturer is null and coalesce(r->>'enrich_manufacturer','') <> '')
              or (country_of_origin is null and coalesce(r->>'enrich_country','') <> ''));
        end if;
        if coalesce((r->>'save_decision')::boolean, false) and coalesce(r->>'source_key','') <> '' then
          insert into match_decisions(workspace_id, shop_id, source_key, product_id)
            values (ws, v_shop, r->>'source_key', v_prod)
            on conflict (workspace_id, shop_id, source_key) do update set product_id = excluded.product_id;
        end if;
      end if;
    end if;
  end loop;

  -- Save confirmed product-to-manufacturer / origin mappings for automatic reuse on future imports
  for md in select * from jsonb_array_elements(coalesce(p_decisions, '[]'::jsonb)) loop
    v_prod := coalesce(nullif(md->>'product_id','')::uuid, nullif(pmap->>(md->>'temp_key'),'')::uuid);
    if coalesce(md->>'pattern_key','') <> '' and coalesce(md->>'manufacturer','') <> '' then
      insert into manufacturer_mappings(workspace_id, pattern_key, raw_name, manufacturer, country_of_origin, product_id)
      values (ws, md->>'pattern_key', coalesce(md->>'raw_name', md->>'pattern_key'), md->>'manufacturer', nullif(md->>'country_of_origin',''), v_prod)
      on conflict (workspace_id, pattern_key) do update set
        manufacturer = excluded.manufacturer,
        country_of_origin = coalesce(excluded.country_of_origin, manufacturer_mappings.country_of_origin),
        product_id = coalesce(excluded.product_id, manufacturer_mappings.product_id),
        confirmed_count = manufacturer_mappings.confirmed_count + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'import_job_id', v_job,
    'survey_id', v_survey,
    'imported', n_imp,
    'skipped', n_skip,
    'errors', n_err,
    'new_products', jsonb_array_length(p_new_products),
    'replaced_old', n_replaced
  );
end $$;
