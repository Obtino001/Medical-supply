// Mutations shared by several pages. All of them write to the shared database; RLS enforces who may do what.
import { extractCompanyFromTitle, resolveCanonicalCompany, type CompanySuggestion, type DuplicateProductGroup } from './companies'
import {
  extractImportedIdentitiesFromPayload,
  findSupersededRecordIds,
  type ShopPriceRecordLite,
  type SurveyReplaceMode,
} from './importPlan'
import { titlePatternKey } from './matching'
import { parseTitle, identityKey, normalizeCountryOfOrigin } from './productParse'
import { calculateEffectiveCost, parseOfferRateCell, type CostResult } from './scheme'
import { fetchAll, supabase, updateChecked } from './supabase'
import type { PriceRecord, Product, SourceAttrs, WishlistItem } from './types'

const must = <T extends { error: { message: string } | null }>(r: T): T => {
  if (r.error) throw new Error(r.error.message)
  return r
}

export async function addToWishlist(productId: string, priority: WishlistItem['priority'] = 'medium') {
  const { error } = await supabase.from('wishlist_items').insert({ product_id: productId, priority })
  // unique (workspace, product): the other partner may already have added it, which is fine
  if (error && !/duplicate key/i.test(error.message)) throw new Error(error.message)
}

export async function removeFromWishlist(id: string) {
  must(await supabase.from('wishlist_items').delete().eq('id', id))
}

export async function updateWishlist(item: WishlistItem, patch: Partial<Pick<WishlistItem, 'priority' | 'status' | 'notes' | 'last_checked_at'>>) {
  await updateChecked('wishlist_items', item.id, item.updated_at, patch)
}

export async function confirmMatch(recordId: string, productId: string) {
  must(await supabase.rpc('rematch_price_record', { p_record: recordId, p_product: productId, p_save_decision: true }))
}

export async function markUnmatched(recordId: string) {
  must(await supabase.rpc('rematch_price_record', { p_record: recordId, p_product: null, p_save_decision: false }))
}

export async function rejectMatch(recordId: string, productId: string) {
  must(await supabase.rpc('reject_match', { p_record: recordId, p_product: productId }))
}

export async function undoDecision(decisionId: string) {
  must(await supabase.rpc('undo_match_decision', { p_decision: decisionId }))
}

/** Create a canonical product from a supplier row's own attributes (never from another product). */
export async function createProductFromSource(title: string, attrs: SourceAttrs | null): Promise<Product> {
  const p = parseTitle(title)
  const a = attrs
  const manufacturer = resolveCanonicalCompany(a?.manufacturer) ?? extractCompanyFromTitle(title)?.name ?? null
  const country_of_origin = normalizeCountryOfOrigin(a?.country_of_origin) ?? p.countryOfOrigin
  const row = {
    name: title.trim(),
    normalized_name: p.name,
    brand: a?.brand ?? null,
    manufacturer,
    ...(country_of_origin ? { country_of_origin } : {}),
    strength_value: a?.strength_value ?? p.strengthValue,
    strength_unit: a?.strength_unit ?? p.strengthUnit,
    weight_value: a?.weight_value ?? p.weightValue,
    weight_unit: a?.weight_unit ?? p.weightUnit,
    pack_size: a?.pack_size ?? p.packSize,
    dosage_form: a?.dosage_form ?? p.dosageForm,
    barcode: a?.barcode ?? null,
    mfr_code: a?.mfr_code ?? null,
  }
  const identity_key = identityKey({
    normalizedName: row.normalized_name, strengthValue: row.strength_value, strengthUnit: row.strength_unit,
    weightValue: row.weight_value, weightUnit: row.weight_unit, packSize: row.pack_size, dosageForm: row.dosage_form,
    manufacturer: row.manufacturer, countryOfOrigin: country_of_origin,
  })
  const { data, error } = await supabase.from('products').insert({ ...row, identity_key }).select('*').single()
  if (error) {
    if (/duplicate key/i.test(error.message)) throw new Error('An identical product already exists in the Product Master. Use "Select another product" and pick it.')
    throw new Error(error.message)
  }
  const created = data as Product
  if (manufacturer) {
    const cleanTitle = titlePatternKey(title, country_of_origin)
    await supabase
      .from('manufacturer_mappings')
      .upsert(
        [{ pattern_key: cleanTitle, raw_name: title.trim(), manufacturer, country_of_origin, product_id: created.id }],
        { onConflict: 'workspace_id,pattern_key' },
      )
  }
  return created
}

/** Delete products and their price records in safe chunks of 150 IDs so URL length limits are never exceeded. */
export async function deleteProductsByIds(ids: string[]): Promise<number> {
  const unique = [...new Set(ids.filter(Boolean))]
  for (let i = 0; i < unique.length; i += 150) {
    const chunk = unique.slice(i, i + 150)
    must(await supabase.from('price_records').delete().in('product_id', chunk))
    must(await supabase.from('products').delete().in('id', chunk))
  }
  return unique.length
}

/**
 * Remove any canonical products that belonged to a deleted shop/import/survey
 * and no longer have any price records from any other shop.
 */
async function deleteOrphanedProducts(candidateProductIds?: Set<string>): Promise<number> {
  const [allProducts, remainingRecords] = await Promise.all([
    fetchAll<{ id: string }>((a, b) => supabase.from('products').select('id').range(a, b)),
    fetchAll<{ product_id: string | null }>((a, b) =>
      supabase.from('price_records').select('product_id').not('product_id', 'is', null).range(a, b),
    ),
  ])
  const activeIds = new Set(remainingRecords.map((r) => r.product_id).filter((id): id is string => !!id))
  const toDelete = allProducts
    .map((p) => p.id)
    .filter((id) => !activeIds.has(id) && (!candidateProductIds || candidateProductIds.size === 0 || candidateProductIds.has(id)))
  return deleteProductsByIds(toDelete)
}

/**
 * Delete a shop along with all of its price records, imports, surveys, mappings,
 * and any products that only belonged to this shop (have no offers from other shops).
 */
export async function deleteShopWithItems(shopId: string): Promise<{ deletedOffers: number; deletedProducts: number }> {
  const [recs, aliases] = await Promise.all([
    fetchAll<{ id: string; product_id: string | null }>((a, b) =>
      supabase.from('price_records').select('id,product_id').eq('shop_id', shopId).range(a, b),
    ),
    fetchAll<{ product_id: string }>((a, b) =>
      supabase.from('product_aliases').select('product_id').eq('shop_id', shopId).range(a, b),
    ),
  ])

  const shopProductIds = new Set<string>()
  for (const r of recs) if (r.product_id) shopProductIds.add(r.product_id)
  for (const a of aliases) if (a.product_id) shopProductIds.add(a.product_id)

  // 1. Delete all dependent records in strict foreign-key order
  must(await supabase.from('price_records').delete().eq('shop_id', shopId))
  must(await supabase.from('import_jobs').delete().eq('shop_id', shopId))
  must(await supabase.from('surveys').delete().eq('shop_id', shopId))
  await supabase.from('match_decisions').delete().eq('shop_id', shopId)
  await supabase.from('match_rejections').delete().eq('shop_id', shopId)
  await supabase.from('product_aliases').delete().eq('shop_id', shopId)
  await supabase.from('product_identifiers').delete().eq('shop_id', shopId)
  await supabase.from('import_mapping_presets').delete().eq('shop_id', shopId)

  // 2. Delete the shop itself
  must(await supabase.from('shops').delete().eq('id', shopId))

  // 3. Delete products that belonged to this shop and have no offers from any other shop
  const deletedProducts = await deleteOrphanedProducts(shopProductIds)
  return { deletedOffers: recs.length, deletedProducts }
}

/** Delete a survey, its imports and price records, and any resulting orphaned products. */
export async function deleteSurveyWithItems(surveyId: string): Promise<{ deletedOffers: number; deletedProducts: number }> {
  const recs = await fetchAll<{ id: string; product_id: string | null }>((a, b) =>
    supabase.from('price_records').select('id,product_id').eq('survey_id', surveyId).range(a, b),
  )
  const productIds = new Set(recs.map((r) => r.product_id).filter((id): id is string => !!id))

  must(await supabase.from('price_records').delete().eq('survey_id', surveyId))
  must(await supabase.from('import_jobs').delete().eq('survey_id', surveyId))
  must(await supabase.from('surveys').delete().eq('id', surveyId))

  const deletedProducts = await deleteOrphanedProducts(productIds)
  return { deletedOffers: recs.length, deletedProducts }
}

/** Delete an import job, its price records, and any resulting orphaned products. */
export async function deleteImportJobWithItems(jobId: string): Promise<{ deletedOffers: number; deletedProducts: number }> {
  const recs = await fetchAll<{ id: string; product_id: string | null }>((a, b) =>
    supabase.from('price_records').select('id,product_id').eq('import_job_id', jobId).range(a, b),
  )
  const productIds = new Set(recs.map((r) => r.product_id).filter((id): id is string => !!id))

  must(await supabase.from('price_records').delete().eq('import_job_id', jobId))
  must(await supabase.from('import_jobs').delete().eq('id', jobId))

  const deletedProducts = await deleteOrphanedProducts(productIds)
  return { deletedOffers: recs.length, deletedProducts }
}

export interface ManualOfferInput {
  /** Offer expression such as "N 75", "TP", "15%", "15% COTON 8%", "145", or custom scheme text */
  offerExpr: string
  /** Optional base/trade price in Rs when combining a base price with a discount/scheme */
  basePriceOverride?: number | null
  /** Force the supplied price to be treated as a fixed net price */
  priceIsNet?: boolean
  /** Optional updated supplier item title */
  originalTitle?: string
  /** Optional updated canonical product name */
  productName?: string
  /** Optional notes */
  notes?: string | null
}

/** Pure helper that previews and builds the database fields for a manual offer edit. */
export function buildManualOfferPatch(input: ManualOfferInput, existingAttrs?: SourceAttrs | null) {
  const expr = input.offerExpr.trim()
  const parsed = parseOfferRateCell(expr)
  const comp = parsed.scheme
  const isNet = Boolean(input.priceIsNet || parsed.isNetPrice || comp?.isNetPrice)
  const basePrice =
    input.basePriceOverride != null && input.basePriceOverride > 0
      ? input.basePriceOverride
      : parsed.price ?? comp?.netPrice ?? null

  const discountPct = isNet ? null : (comp?.discountPct ?? null)
  const flatDiscount = isNet ? null : (comp?.flatDiscount ?? null)
  const bonusBuy = comp?.bonusBuy ?? null
  const bonusFree = comp?.bonusFree ?? null
  const cartonDiscountPct = comp?.cartonDiscountPct ?? null
  const cartonRate = comp?.cartonRate ?? null
  const isTradePrice = Boolean(!isNet && comp?.isTradePrice)
  const baseDiscountPct =
    cartonDiscountPct != null && discountPct === cartonDiscountPct && comp?.plainDiscountPct == null && !isTradePrice
      ? null
      : discountPct

  let schemeText: string | null = null
  if (isNet && basePrice != null) {
    schemeText = `Net Rs ${basePrice} (fixed rate)`
  } else if (comp) {
    schemeText = comp.summary || expr
  } else if (expr && parsed.price === null) {
    schemeText = expr
  }

  let cost: CostResult
  if (basePrice === null && comp && !comp.ambiguous) {
    cost = { status: 'ok', effective: null, steps: [schemeText || expr] }
  } else if (basePrice !== null && basePrice > 0) {
    cost = calculateEffectiveCost({
      basePrice,
      discountPct,
      flatDiscount,
      bonusBuy,
      bonusFree,
      priceIsNet: isNet,
      combine: true,
      ambiguous: false,
    })
  } else if (expr) {
    cost = { status: 'review', effective: null, steps: [`Custom offer note: ${expr}`] }
  } else {
    cost = { status: 'missing', effective: null, steps: ['No price or offer supplied.'] }
  }

  const baseAttrs: SourceAttrs = existingAttrs ?? {
    brand: null,
    manufacturer: null,
    barcode: null,
    mfr_code: null,
    strength_value: null,
    strength_unit: null,
    weight_value: null,
    weight_unit: null,
    pack_size: null,
    dosage_form: null,
  }

  const source_attrs: SourceAttrs = {
    ...baseAttrs,
    offer_raw: expr || (basePrice != null ? String(basePrice) : null),
    base_discount_pct: baseDiscountPct,
    carton_discount_pct: cartonDiscountPct,
    carton_rate: cartonRate,
    is_trade_price: isTradePrice,
    is_net_price: isNet,
  }

  return {
    base_price: basePrice,
    discount_pct: discountPct,
    flat_discount: flatDiscount,
    bonus_buy: bonusBuy,
    bonus_free: bonusFree,
    scheme_text: schemeText,
    price_is_net: isNet,
    combine_discounts: true,
    effective_cost: cost.effective,
    scheme_status: cost.status,
    calc_notes: cost.steps.join('\n'),
    source_attrs,
    cost,
  }
}

/** Update an existing price record's rate, discount, TP, or net price (and optionally its product name). */
export async function updatePriceRecordOffer(rec: PriceRecord, input: ManualOfferInput): Promise<void> {
  const built = buildManualOfferPatch(input, rec.source_attrs)
  const patch: Record<string, unknown> = {
    base_price: built.base_price,
    discount_pct: built.discount_pct,
    flat_discount: built.flat_discount,
    bonus_buy: built.bonus_buy,
    bonus_free: built.bonus_free,
    scheme_text: built.scheme_text,
    price_is_net: built.price_is_net,
    combine_discounts: built.combine_discounts,
    effective_cost: built.effective_cost,
    scheme_status: built.scheme_status,
    calc_notes: built.calc_notes,
    source_attrs: built.source_attrs,
  }
  if (input.originalTitle !== undefined && input.originalTitle.trim()) {
    patch.original_title = input.originalTitle.trim()
  }
  if (input.notes !== undefined) {
    patch.notes = input.notes?.trim() || null
  }
  must(await supabase.from('price_records').update(patch).eq('id', rec.id))

  if (rec.product_id && input.productName !== undefined && input.productName.trim()) {
    const newName = input.productName.trim()
    const pt = parseTitle(newName)
    await supabase
      .from('products')
      .update({
        name: newName,
        normalized_name: pt.name || newName.toLowerCase(),
      })
      .eq('id', rec.product_id)
  }
}

/** Create a manual price record for a product and shop when none exists yet. */
export async function createManualPriceRecord(
  product: Product,
  shopId: string,
  input: ManualOfferInput,
): Promise<void> {
  const today = new Date().toISOString().slice(0, 10)
  // Find latest survey for this shop or create one for today
  const { data: existingSurveys } = await supabase
    .from('surveys')
    .select('id,survey_date')
    .eq('shop_id', shopId)
    .order('survey_date', { ascending: false })
    .limit(1)

  let surveyId = existingSurveys?.[0]?.id
  const observedOn = existingSurveys?.[0]?.survey_date ?? today
  if (!surveyId) {
    const { data: createdSurvey, error: sErr } = await supabase
      .from('surveys')
      .insert({ shop_id: shopId, survey_date: today, notes: 'Manual entry' })
      .select('id')
      .single()
    if (sErr) throw new Error(sErr.message)
    surveyId = createdSurvey.id
  }

  const built = buildManualOfferPatch(input, null)
  const title = input.originalTitle?.trim() || input.productName?.trim() || product.name
  must(
    await supabase.from('price_records').insert({
      product_id: product.id,
      shop_id: shopId,
      survey_id: surveyId,
      observed_on: observedOn,
      original_title: title,
      base_price: built.base_price,
      discount_pct: built.discount_pct,
      flat_discount: built.flat_discount,
      bonus_buy: built.bonus_buy,
      bonus_free: built.bonus_free,
      scheme_text: built.scheme_text,
      price_is_net: built.price_is_net,
      combine_discounts: built.combine_discounts,
      effective_cost: built.effective_cost,
      scheme_status: built.scheme_status,
      calc_notes: built.calc_notes,
      match_status: 'manual',
      source_attrs: built.source_attrs,
      notes: input.notes?.trim() || null,
    }),
  )

  if (input.productName !== undefined && input.productName.trim() && input.productName.trim() !== product.name) {
    const newName = input.productName.trim()
    const pt = parseTitle(newName)
    await supabase
      .from('products')
      .update({
        name: newName,
        normalized_name: pt.name || newName.toLowerCase(),
      })
      .eq('id', product.id)
  }
}

export interface CompanyAssignmentInput {
  productId: string
  manufacturer: string | null
  rawName?: string
  countryOfOrigin?: string | null
}

/** Convert company auto-suggestions into DB assignment payloads (also recording reusable title mappings when known). */
export function buildSuggestionAssignments(suggestions: CompanySuggestion[]): CompanyAssignmentInput[] {
  return suggestions.map((s) => ({
    productId: s.productId,
    manufacturer: s.suggestedManufacturer,
    rawName: s.suggestedManufacturer ? s.product.name : undefined,
    countryOfOrigin: s.suggestedManufacturer ? s.product.country_of_origin : undefined,
  }))
}

/**
 * Bulk-update the company (`manufacturer`) field on existing catalog products in bounded concurrent chunks.
 * Intentionally leaves `identity_key` untouched so partial/unstandardized duplicates never trigger unique-index collisions.
 */
export async function bulkAssignCompany(
  assignments: CompanyAssignmentInput[],
  options?: { onProgress?: (done: number, total: number) => void },
): Promise<number> {
  const byCompany = new Map<string, string[]>()
  const seenIds = new Set<string>()
  const mappings: { pattern_key: string; raw_name: string; manufacturer: string; country_of_origin: string | null; product_id: string }[] = []

  // Last assignment wins if a productId appears twice
  const latestByProduct = new Map<string, CompanyAssignmentInput>()
  for (const a of assignments) {
    if (a.productId) latestByProduct.set(a.productId, a)
  }

  for (const a of latestByProduct.values()) {
    if (seenIds.has(a.productId)) continue
    seenIds.add(a.productId)
    const key = a.manufacturer === null ? '' : (resolveCanonicalCompany(a.manufacturer) ?? a.manufacturer.trim())
    const arr = byCompany.get(key)
    if (arr) arr.push(a.productId)
    else byCompany.set(key, [a.productId])
    if (key && a.rawName?.trim()) {
      const ctry = normalizeCountryOfOrigin(a.countryOfOrigin) ?? null
      const norm = titlePatternKey(a.rawName, ctry)
      if (norm) {
        mappings.push({
          pattern_key: norm,
          raw_name: a.rawName.trim(),
          manufacturer: key,
          country_of_origin: ctry,
          product_id: a.productId,
        })
      }
    }
  }

  const chunks: { mfrValue: string | null; ids: string[] }[] = []
  for (const [key, ids] of byCompany.entries()) {
    const mfrValue = key || null
    for (let i = 0; i < ids.length; i += 150) {
      chunks.push({ mfrValue, ids: ids.slice(i, i + 150) })
    }
  }

  const total = seenIds.size
  options?.onProgress?.(0, total)

  let updated = 0
  let cursor = 0
  const workerCount = Math.min(5, Math.max(1, chunks.length))
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < chunks.length) {
        const idx = cursor++
        const { mfrValue, ids } = chunks[idx]
        must(await supabase.from('products').update({ manufacturer: mfrValue }).in('id', ids))
        updated += ids.length
        options?.onProgress?.(Math.min(updated, total), total)
      }
    }),
  )

  if (mappings.length > 0) {
    const deduped = [...new Map(mappings.map((m) => [m.pattern_key, m])).values()]
    const mapChunks: typeof deduped[] = []
    for (let i = 0; i < deduped.length; i += 200) {
      mapChunks.push(deduped.slice(i, i + 200))
    }
    let mapCursor = 0
    const mapWorkers = Math.min(4, Math.max(1, mapChunks.length))
    await Promise.all(
      Array.from({ length: mapWorkers }, async () => {
        while (mapCursor < mapChunks.length) {
          const idx = mapCursor++
          await supabase
            .from('manufacturer_mappings')
            .upsert(mapChunks[idx], { onConflict: 'workspace_id,pattern_key' })
        }
      }),
    )
  }

  return updated
}

/**
 * Permanently merge duplicate products into their primary surviving product:
 * moves all price records and saved match decisions to the primary product,
 * ensures canonical company name is stored on primary, and removes the duplicate rows.
 */
export async function mergeDuplicateProductGroups(
  groups: DuplicateProductGroup[],
): Promise<{ mergedGroups: number; removedProducts: number }> {
  let mergedGroups = 0
  let removedProducts = 0

  for (const g of groups) {
    const dupIds = g.duplicates.map((d) => d.id).filter((id) => id && id !== g.primary.id)
    if (dupIds.length === 0) continue

    // 1. Re-point all price records from duplicate IDs to primary product ID
    const { error: prErr } = await supabase
      .from('price_records')
      .update({ product_id: g.primary.id })
      .in('product_id', dupIds)
    if (prErr) {
      // Fallback for partner role (who may lack direct UPDATE on price_records): use security-definer RPC per record
      const recs = await fetchAll<{ id: string }>((a, b) =>
        supabase.from('price_records').select('id').in('product_id', dupIds).range(a, b),
      )
      for (const r of recs) {
        must(await supabase.rpc('rematch_price_record', { p_record: r.id, p_product: g.primary.id, p_save_decision: false }))
      }
    }

    // 2. Re-point saved match decisions so future imports go directly to primary
    await supabase.from('match_decisions').update({ product_id: g.primary.id }).in('product_id', dupIds)

    // 3. Preserve wishlist membership if any duplicate was wishlisted and primary is not
    const { data: wlRows } = await supabase
      .from('wishlist_items')
      .select('id,product_id')
      .in('product_id', [g.primary.id, ...dupIds])
    if (wlRows && wlRows.length > 0 && !wlRows.some((w) => w.product_id === g.primary.id)) {
      await supabase.from('wishlist_items').update({ product_id: g.primary.id }).eq('id', wlRows[0].id)
    }

    // 4. Delete any remaining references that could clash & ensure canonical company on primary
    await supabase.from('wishlist_items').delete().in('product_id', dupIds)
    await supabase.from('match_rejections').delete().in('product_id', dupIds)
    if (g.company && resolveCanonicalCompany(g.primary.manufacturer) !== g.company) {
      await supabase.from('products').update({ manufacturer: g.company }).eq('id', g.primary.id)
    }

    // 5. Remove duplicate products (or archive if current user is partner without delete privilege)
    const { error: delErr } = await supabase.from('products').delete().in('id', dupIds)
    if (delErr) {
      must(await supabase.from('products').update({ archived: true }).in('id', dupIds))
    }

    mergedGroups++
    removedProducts += dupIds.length
  }

  return { mergedGroups, removedProducts }
}

/**
 * Fallback cleanup used only if the database hasn't executed migration `0005_survey_replace_duplicates.sql` yet.
 * Deletes prior superseded `price_records` for `shopId` excluding `excludeJobId` so duplicate shop items are replaced cleanly.
 */
export async function cleanupSupersededShopRecordsFallback(params: {
  shopId: string
  excludeJobId: string
  replaceMode: SurveyReplaceMode
  payloadRows: Record<string, unknown>[]
}): Promise<{ removed: number; permissionBlocked: boolean }> {
  const { shopId, excludeJobId, replaceMode, payloadRows } = params
  if (!shopId || !excludeJobId || replaceMode === 'none') {
    return { removed: 0, permissionBlocked: false }
  }

  const shopRecs = await fetchAll<ShopPriceRecordLite>((a, b) =>
    supabase
      .from('price_records')
      .select('id,shop_id,product_id,original_title,original_code,import_job_id')
      .eq('shop_id', shopId)
      .or(`import_job_id.is.null,import_job_id.neq.${excludeJobId}`)
      .range(a, b),
  )

  const importedRows = extractImportedIdentitiesFromPayload(payloadRows)
  const targetIds = findSupersededRecordIds({
    existingRecords: shopRecs,
    shopId,
    replaceMode,
    importedRows,
    excludeJobId,
  })
  if (targetIds.length === 0) return { removed: 0, permissionBlocked: false }

  let removed = 0
  for (let i = 0; i < targetIds.length; i += 200) {
    const chunk = targetIds.slice(i, i + 200)
    const { error } = await supabase.from('price_records').delete().in('id', chunk)
    if (error) {
      if (/row-level security|permission/i.test(error.message)) {
        return { removed, permissionBlocked: true }
      }
      throw new Error(error.message)
    }
    removed += chunk.length
  }
  return { removed, permissionBlocked: false }
}
