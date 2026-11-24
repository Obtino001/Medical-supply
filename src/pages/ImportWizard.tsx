import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconEdit,
  IconFileSpreadsheet,
  IconPlus,
  IconStore,
  IconUpload,
} from '../components/icons'
import { AttrTable, ProductPicker, productView, type IncomingView } from '../components/Match'
import { ShopForm } from '../components/ShopForm'
import { WishlistToggle } from '../components/WishlistToggle'
import { Badge, Button, Card, ErrorBox, Field, Input, PageHeader, Pagination, Select, Spinner, Stat, cx, fmtDate, rs, useToast } from '../components/ui'
import { ADDITIONAL_FIELDS, DEFAULT_OPTIONS, REQUIRED_FIELDS, suggestMapping, type ImportOptions, type Mapping } from '../lib/columns'
import { cleanupSupersededShopRecordsFallback } from '../lib/actions'
import { useData } from '../lib/data'
import { download, toCsv, toMatrix } from '../lib/exporter'
import { buildRows, detectColumns, detectHeaderRow, detectSideBySide, errorReportRows, getHeaders, type BuiltRow, type RowKind, type RowOverride } from '../lib/importBuild'
import {
  buildCommitPayload,
  defaultChoice,
  extractImportedIdentitiesFromPayload,
  findSupersededRecordIds,
  runMatchingAsync,
  type Choice,
  type MatchProgress,
  type RowMatch,
  type ShopPriceRecordLite,
  type SurveyReplaceMode,
} from '../lib/importPlan'
import {
  buildIndex,
  confidenceToMatchLevel,
  MATCH_LEVEL_LABEL,
  matchProduct,
  type CatalogAlias,
  type CatalogDecision,
  type CatalogIdentifier,
  type CatalogManufacturerMapping,
  type CatalogRejection,
} from '../lib/matching'
import { FileError, readFile, type ParsedGrid } from '../lib/parseFile'
import { variantLabel } from '../lib/productParse'
import { fetchAll, supabase } from '../lib/supabase'
import type { Product } from '../lib/types'

const STEPS = ['Shop', 'Survey & file', 'Preview & map', 'Validate & confirm']
const today = () => new Date().toISOString().slice(0, 10)

export default function ImportWizard() {
  const { shops, products, productMap, current, history, review, reload, settings, policy, manufacturerMappings } = useData()
  const [params] = useSearchParams()
  const toast = useToast()
  const [step, setStep] = useState(0)
  const [shopId, setShopId] = useState(params.get('shop') ?? '')
  const [addingShop, setAddingShop] = useState(false)
  const [surveyDate, setSurveyDate] = useState(today())
  const [notes, setNotes] = useState('')
  const [replaceMode, setReplaceMode] = useState<SurveyReplaceMode>('duplicates')
  const [file, setFile] = useState<ParsedGrid | null>(null)
  const [fileErr, setFileErr] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [dupJob, setDupJob] = useState<{ created_at: string; filename: string } | null>(null)
  const [allowDup, setAllowDup] = useState(false)
  const [options, setOptions] = useState<ImportOptions>(DEFAULT_OPTIONS)
  const [mapping, setMapping] = useState<Mapping>({})
  const [showAdditionalCols, setShowAdditionalCols] = useState(false)
  const [savePreset, setSavePreset] = useState(true)
  const [preset, setPreset] = useState<{ mapping: Mapping; options: ImportOptions } | null>(null)
  const [reviewTab, setReviewTab] = useState<'matching' | 'validation'>('matching')
  const [vPage, setVPage] = useState(0)
  const [vFilter, setVFilter] = useState<'problems' | RowKind | 'all'>('problems')
  const [catalog, setCatalog] = useState<{
    ids: CatalogIdentifier[]
    dec: CatalogDecision[]
    rej: CatalogRejection[]
    aliases: CatalogAlias[]
    mfrMappings: CatalogManufacturerMapping[]
  } | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const catalogFetchingRef = useRef(false)
  const mountedRef = useRef(true)
  const toastRef = useRef(toast)
  toastRef.current = toast
  const mfrMappingsRef = useRef(manufacturerMappings)
  mfrMappingsRef.current = manufacturerMappings
  const [rejections, setRejections] = useState<CatalogRejection[]>([])
  const [matches, setMatches] = useState<Map<number, RowMatch>>(new Map())
  const [matchProgress, setMatchProgress] = useState<MatchProgress | null>(null)
  const [mPage, setMPage] = useState(0)
  const [mFilter, setMFilter] = useState<'attention' | 'all'>('attention')
  const [picker, setPicker] = useState<BuiltRow | null>(null)
  const [rowOverrides, setRowOverrides] = useState<Map<number, RowOverride>>(new Map())
  const [editingRowNum, setEditingRowNum] = useState<number | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editOffer, setEditOffer] = useState('')
  const [busy, setBusy] = useState(false)
  const [commitStage, setCommitStage] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const matchKey = useRef('')
  const [commitErr, setCommitErr] = useState<string | null>(null)
  const [result, setResult] = useState<{
    imported: number
    skipped: number
    errors: number
    new_products: number
    survey_id: string
    replaced_old?: number
    replacePermissionNote?: string
  } | null>(null)

  const activeShops = useMemo(() => shops.filter((s) => s.status === 'active'), [shops])
  const shop = shops.find((s) => s.id === shopId)

  // preset for the selected shop
  useEffect(() => {
    setPreset(null)
    if (!shopId) return
    supabase.from('import_mapping_presets').select('mapping,options').eq('shop_id', shopId).maybeSingle().then((r) => {
      if (r.data) setPreset({ mapping: r.data.mapping as Mapping, options: { ...DEFAULT_OPTIONS, ...(r.data.options as Partial<ImportOptions>) } })
    })
  }, [shopId])

  const headers = useMemo(() => (file ? getHeaders(file.grid, options.headerRow) : []), [file, options.headerRow])
  const sideBySide = useMemo(() => (file ? detectSideBySide(file.grid, options.headerRow) : { status: 'none' as const, groups: [] }), [file, options.headerRow])

  const applyMapping = (g: ParsedGrid, opt: ImportOptions, p: typeof preset) => {
    const hs = getHeaders(g.grid, opt.headerRow)
    const sug = suggestMapping(hs)
    if (p) {
      const kept: Mapping = {}
      for (const [k, h] of Object.entries(p.mapping)) if (h && hs.includes(h)) kept[k as keyof Mapping] = h
      setMapping({ ...sug, ...kept })
    } else setMapping(sug)
  }

  const onFile = async (f: File | undefined) => {
    if (!f) return
    setFileErr(null); setReading(true); setDupJob(null); setAllowDup(false); setMatches(new Map()); setRowOverrides(new Map()); setEditingRowNum(null); matchKey.current = ''
    try {
      const g = await readFile(f)
      if (g.grid.filter((r) => r.some(Boolean)).length < 2) throw new FileError('The file has no data rows.')
      const hr = detectHeaderRow(g.grid)
      const opt = { ...(preset?.options ?? DEFAULT_OPTIONS), headerRow: hr }
      setOptions(opt)
      setFile(g)
      applyMapping(g, opt, preset)
      const { data } = await supabase.from('import_jobs').select('created_at,filename').eq('shop_id', shopId).eq('file_hash', g.hash).limit(1)
      if (data && data.length) setDupJob(data[0])
    } catch (e) {
      setFile(null)
      setFileErr(e instanceof FileError ? e.message : `Could not read the file: ${(e as Error).message}`)
    } finally { setReading(false) }
  }

  const clearFile = () => {
    setFile(null)
    setFileErr(null)
    setDupJob(null)
    setAllowDup(false)
    setMatches(new Map())
    setRowOverrides(new Map())
    setEditingRowNum(null)
    matchKey.current = ''
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const loadPresetCsv = async (url: string, filename: string) => {
    setReading(true)
    setFileErr(null)
    try {
      const resp = await fetch(url)
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      const f = new File([blob], filename, { type: 'text/csv' })
      await onFile(f)
    } catch (e) {
      setFileErr(`Could not load preset file: ${(e as Error).message}`)
      setReading(false)
    }
  }

  const built = useMemo(
    () => (file && step >= 2 ? buildRows(file.grid, mapping, options, rowOverrides) : null),
    [file, mapping, options, step, rowOverrides],
  )
  const importable = built?.rows.filter((r) => r.kind === 'valid' || r.kind === 'review') ?? []

  const openRowEditor = (r: BuiltRow) => {
    const ov = rowOverrides.get(r.rowNumber)
    setEditingRowNum(r.rowNumber)
    setEditTitle(ov?.title ?? r.title)
    setEditOffer(ov?.offerRaw ?? r.offerRaw ?? '')
  }

  const applyRowOverride = (rowNumber: number, patch: RowOverride) => {
    setRowOverrides((prev) => {
      const next = new Map(prev)
      next.set(rowNumber, { ...prev.get(rowNumber), ...patch })
      return next
    })
    matchKey.current = ''
    setEditingRowNum(null)
    toast('ok', `Row ${rowNumber} updated`)
  }

  const setAllMissingToTp = () => {
    if (!built) return
    let count = 0
    setRowOverrides((prev) => {
      const next = new Map(prev)
      for (const r of built.rows) {
        if (r.errors.includes('Missing price')) {
          next.set(r.rowNumber, { ...next.get(r.rowNumber), offerRaw: 'TP' })
          count++
        }
      }
      return next
    })
    matchKey.current = ''
    toast('ok', `Set ${count} missing price row${count === 1 ? '' : 's'} to TP (Trade Price)`)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      catalogFetchingRef.current = false
    }
  }, [])

  const loadCatalogMetadata = useCallback(() => {
    if (catalogFetchingRef.current) return
    catalogFetchingRef.current = true
    setCatalogLoading(true)
    setCatalogError(null)
    void (async () => {
      try {
        const [ids, dec, rej, aliases] = await Promise.all([
          fetchAll<CatalogIdentifier>((a, b) => supabase.from('product_identifiers').select('product_id,kind,value,shop_id').range(a, b)),
          fetchAll<CatalogDecision>((a, b) => supabase.from('match_decisions').select('shop_id,source_key,product_id').range(a, b)),
          fetchAll<CatalogRejection>((a, b) => supabase.from('match_rejections').select('shop_id,source_key,product_id').range(a, b)),
          fetchAll<CatalogAlias>((a, b) => supabase.from('product_aliases').select('product_id,shop_id,title').range(a, b)),
        ])
        if (mountedRef.current) {
          setCatalog({ ids, dec, rej, aliases, mfrMappings: mfrMappingsRef.current })
          setCatalogError(null)
        }
      } catch (e) {
        const msg = (e as Error).message || 'Could not load shared catalog & saved aliases.'
        if (mountedRef.current) {
          setCatalogError(msg)
          toastRef.current('err', msg)
        }
      } finally {
        catalogFetchingRef.current = false
        if (mountedRef.current) setCatalogLoading(false)
      }
    })()
  }, [])

  // Preload catalogue matching metadata in background as soon as user enters Step 2 (file upload).
  // Important: keep `catalogLoading` out of deps so flipping loading=true never cancels its own effect cleanup.
  useEffect(() => {
    if (step < 1 || catalog || catalogError || catalogFetchingRef.current) return
    loadCatalogMetadata()
  }, [step, catalog, catalogError, loadCatalogMetadata])

  const index = useMemo(
    () =>
      catalog
        ? buildIndex(
            products.filter((p) => !p.archived),
            catalog.ids,
            catalog.dec,
            [...catalog.rej, ...rejections],
            policy,
            catalog.aliases,
            catalog.mfrMappings.length ? catalog.mfrMappings : manufacturerMappings,
          )
        : null,
    [catalog, products, rejections, policy, manufacturerMappings],
  )

  // Non-blocking background chunked matching so large imports never freeze the UI
  useEffect(() => {
    if (!built || !index || step !== 3) return
    const key = (file?.hash ?? '') + JSON.stringify([mapping, options, shopId, [...rowOverrides.entries()]])
    if (matchKey.current === key) return
    matchKey.current = key

    const ac = new AbortController()
    let completed = false
    setMatchProgress({ processed: 0, total: built.rows.length, pct: 0 })
    void runMatchingAsync(
      built.rows,
      index,
      shopId,
      (p) => {
        if (!ac.signal.aborted) setMatchProgress(p)
      },
      ac.signal,
    ).then((fresh) => {
      if (ac.signal.aborted) return
      completed = true
      setMatchProgress(null)
      setMatches((prev) => {
        if (prev.size === 0) return fresh
        const rowMap = new Map(built.rows.map((x) => [x.rowNumber, x]))
        const merged = new Map(fresh)
        for (const [rn, oldMatch] of prev.entries()) {
          const row = rowMap.get(rn)
          if (row && (row.kind === 'valid' || row.kind === 'review') && oldMatch.choice.action !== 'skip') {
            const cur = merged.get(rn)
            if (cur) merged.set(rn, { ...cur, choice: oldMatch.choice })
          }
        }
        return merged
      })
    })
    return () => {
      ac.abort()
      if (!completed && matchKey.current === key) matchKey.current = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, index, step, shopId, rowOverrides])

  const setChoice = (row: BuiltRow, choice: Choice) =>
    setMatches((m) => {
      const n = new Map(m)
      const cur = n.get(row.rowNumber)
      if (cur) n.set(row.rowNumber, { ...cur, choice })
      return n
    })

  const reject = (row: BuiltRow, productId: string) => {
    const rj: CatalogRejection = { shop_id: shopId, source_key: row.incoming.sourceKey, product_id: productId }
    setRejections((r) => [...r, rj])
    const idx = buildIndex(
      products.filter((p) => !p.archived),
      catalog!.ids,
      catalog!.dec,
      [...catalog!.rej, ...rejections, rj],
      policy,
      catalog!.aliases,
      catalog!.mfrMappings.length ? catalog!.mfrMappings : manufacturerMappings,
    )
    const match = matchProduct(idx, shopId, row.incoming)
    setMatches((m) => new Map(m).set(row.rowNumber, { match, choice: defaultChoice(row, match) }))
    toast('ok', 'Rejected. This pairing will not be suggested again.')
  }

  const incomingView = (r: BuiltRow): IncomingView => ({
    title: r.title, code: r.code, brand: r.incoming.brand, manufacturer: r.incoming.manufacturer,
    country: r.incoming.countryOfOrigin ?? null,
    strength: r.incoming.strengthValue != null ? `${r.incoming.strengthValue}${r.incoming.strengthUnit ?? ''}` : null,
    weight: r.incoming.weightValue != null ? `${r.incoming.weightValue}${r.incoming.weightUnit ?? ''}` : null,
    pack: r.incoming.packSize, barcode: r.incoming.barcode, mfrCode: r.incoming.mfrCode, form: r.incoming.dosageForm,
  })

  const canNext = (): string | null => {
    if (step === 0 && !shopId) return 'Select or add a shop to continue.'
    if (step === 1) {
      if (reading) return 'Reading file…'
      if (!file) return 'Choose a CSV or Excel price list file to continue.'
      if (dupJob && !allowDup) return 'Tick the box to allow re-importing this file.'
    }
    if (step === 2) {
      if (!mapping.title || !mapping.price) return 'Map both Product Name / Item Name and Offer Rate / Price.'
      if (importable.length === 0) return 'No valid product rows found with this column mapping.'
    }
    return null
  }

  const nextReason = canNext()
  const next = () => {
    const m = canNext()
    if (m) return toast('err', m)
    setStep((s) => Math.min(STEPS.length - 1, s + 1))
    window.scrollTo({ top: 0 })
  }

  // Existing price records for the chosen shop (deduped across current, review, and history for live preview)
  const existingShopRecords = useMemo(() => {
    if (!shopId) return []
    const byId = new Map<string, ShopPriceRecordLite>()
    for (const r of current) {
      if (r.shop_id === shopId) byId.set(r.id, r)
    }
    for (const r of review) {
      if (r.shop_id === shopId && !byId.has(r.id)) byId.set(r.id, r)
    }
    for (const r of history) {
      if (r.shop_id === shopId && !byId.has(r.id)) {
        byId.set(r.id, { id: r.id, shop_id: r.shop_id, product_id: r.product_id })
      }
    }
    return [...byId.values()]
  }, [shopId, current, review, history])

  // Memoize payload summary calculation so scrolling/pagination never recomputes it
  const builtCommitPayload = useMemo(
    () => (step === 3 && built && matches.size > 0 ? buildCommitPayload(built.rows, matches, products, index ?? undefined) : null),
    [step, built, matches, products, index],
  )
  const commitSummary = builtCommitPayload?.summary ?? null

  const previewReplacedCount = useMemo(() => {
    if (!builtCommitPayload || existingShopRecords.length === 0 || replaceMode === 'none') return 0
    return findSupersededRecordIds({
      existingRecords: existingShopRecords,
      shopId,
      replaceMode,
      importedRows: extractImportedIdentitiesFromPayload(builtCommitPayload.rows),
    }).length
  }, [builtCommitPayload, existingShopRecords, shopId, replaceMode])

  const commit = async () => {
    if (!built || !file || busy) return
    setBusy(true)
    setCommitErr(null)
    setCommitStage('Preparing validated rows…')
    try {
      const payload = builtCommitPayload ?? buildCommitPayload(built.rows, matches, products, index ?? undefined)
      setCommitStage(`Saving ${payload.summary.imported} price records…`)
      const { data, error } = await supabase.rpc('commit_import', {
        p_job: {
          shop_id: shopId,
          survey_date: surveyDate,
          survey_notes: notes.trim() || null,
          filename: file.filename,
          file_hash: file.hash,
          file_size: file.size,
          replace_mode: replaceMode,
          mapping,
          options,
        },
        p_rows: payload.rows,
        p_new_products: payload.newProducts,
        p_decisions: payload.decisions,
      })
      if (error) throw new Error(error.message)
      const res = data as {
        import_job_id?: string
        imported: number
        skipped: number
        errors: number
        new_products: number
        survey_id: string
        replaced_old?: number
      }

      let replacedOld = typeof res.replaced_old === 'number' ? res.replaced_old : 0
      let replacePermissionNote: string | undefined
      if (typeof res.replaced_old !== 'number' && replaceMode !== 'none' && res.import_job_id) {
        setCommitStage('Removing superseded old shop items…')
        const fb = await cleanupSupersededShopRecordsFallback({
          shopId,
          excludeJobId: res.import_job_id,
          replaceMode,
          payloadRows: payload.rows,
        })
        replacedOld = fb.removed
        if (fb.permissionBlocked) {
          replacePermissionNote =
            'New items imported, but partner accounts need migration 0005_survey_replace_duplicates.sql in Supabase to auto-remove older shop items.'
        }
      }

      setCommitStage('Saving mapping presets…')
      const postTasks: PromiseLike<unknown>[] = []
      if (savePreset) postTasks.push(supabase.from('import_mapping_presets').upsert({ shop_id: shopId, mapping, options }, { onConflict: 'shop_id' }))
      if (rejections.length) postTasks.push(supabase.from('match_rejections').upsert(rejections, { onConflict: 'workspace_id,shop_id,source_key,product_id', ignoreDuplicates: true }))
      if (postTasks.length) await Promise.all(postTasks)
      setResult({ ...res, replaced_old: replacedOld, replacePermissionNote })
      setBusy(false)
      setCommitStage(null)
      toast(
        'ok',
        replacedOld > 0
          ? `Imported ${res.imported} items & removed ${replacedOld} old duplicate${replacedOld === 1 ? '' : 's'} — syncing in background`
          : `Imported ${res.imported} price records — syncing workspace in background`,
      )
      // Run full workspace reload asynchronously in background without blocking the completion screen
      void reload()
    } catch (e) {
      setCommitErr((e as Error).message)
      setBusy(false)
      setCommitStage(null)
    }
  }

  if (result) {
    return (
      <Card className="mx-auto max-w-lg space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-best-bg)] text-[var(--color-best)]">
            <IconCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-medium text-[var(--text-primary)]">Import complete</h1>
            <p className="text-sm text-[var(--text-secondary)]">Saved to the shared database. Confirmed mappings &amp; aliases will be reused automatically on future imports.</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Stat label="Price records imported" value={result.imported} tone="green" />
          <Stat label="Old items removed" value={result.replaced_old ?? 0} tone={(result.replaced_old ?? 0) > 0 ? 'blue' : undefined} />
          <Stat label="New products created" value={result.new_products} />
          <Stat label="Rows skipped" value={result.skipped} />
          {result.errors > 0 && <Stat label="Rows with errors" value={result.errors} tone="amber" />}
        </div>
        {result.replacePermissionNote && (
          <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3 py-2 text-xs text-[var(--color-warning-text)]">
            {result.replacePermissionNote}
          </div>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Link to="/compare"><Button>Compare prices</Button></Link>
          <Link to="/orders"><Button variant="secondary">Create purchase order</Button></Link>
          <Link to="/review"><Button variant="secondary">Review matches</Button></Link>
          <Button variant="secondary" onClick={() => location.assign('/import')}>Import another</Button>
        </div>
      </Card>
    )
  }

  const attention = (r: BuiltRow) => {
    const m = matches.get(r.rowNumber)
    return !!m && (m.match.confidence === 'needs_review' || m.match.confidence === 'conflicting')
  }
  const mRows = importable.filter((r) => mFilter === 'all' || attention(r))
  const counts = { exact: 0, high: 0, needs_review: 0, conflicting: 0, unmatched: 0 }
  for (const r of importable) {
    const m = matches.get(r.rowNumber)
    if (m) counts[m.match.confidence]++
  }
  const vRows = (built?.rows ?? []).filter((r) =>
    vFilter === 'all' ? true : vFilter === 'problems' ? r.kind !== 'valid' || r.warnings.length > 0 : r.kind === vFilter,
  )
  const mappedOptionalCount = ADDITIONAL_FIELDS.filter((f) => !!mapping[f.key]).length
  const mappedRequiredCount = REQUIRED_FIELDS.filter((f) => !!mapping[f.key]).length
  const totalMappedCols = new Set(Object.values(mapping).filter(Boolean)).size
  const unmappedCols = Math.max(0, headers.length - totalMappedCols)

  return (
    <div className="space-y-4 pb-16 md:pb-4">
      <PageHeader
        title="Import price list"
        subtitle="Upload a supplier CSV or Excel price list, verify columns, and save rates to the shared catalog."
      />

      {/* 4-Step Progress Indicator */}
      <ol aria-label="Import steps" className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {STEPS.map((s, i) => {
          const isCurrent = i === step
          const isDone = i < step
          return (
            <li
              key={s}
              className={cx(
                'flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors',
                isCurrent
                  ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-text)]'
                  : isDone
                    ? 'border-[var(--color-primary-border)] bg-[var(--color-primary-light)] text-[var(--color-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]',
              )}
            >
              <span
                className={cx(
                  'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums',
                  isCurrent
                    ? 'bg-black/15 text-[var(--color-primary-text)]'
                    : isDone
                      ? 'bg-[var(--color-primary)] text-[var(--color-primary-text)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border border-[var(--border-default)]',
                )}
              >
                {isDone ? <IconCheck size={12} /> : i + 1}
              </span>
              <span className="truncate">{s}</span>
            </li>
          )
        })}
      </ol>

      {/* STEP 1: SHOP SELECTION */}
      {step === 0 && (
        <Card className="space-y-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)]">
              <IconStore size={20} />
            </div>
            <div>
              <h2 className="text-base font-medium text-[var(--text-primary)]">Which shop is this price list from?</h2>
              <p className="text-xs text-[var(--text-secondary)]">Select an existing wholesale supplier or add a new shop.</p>
            </div>
          </div>

          {activeShops.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] p-4 text-sm text-[var(--text-secondary)]">
              <div className="font-medium text-[var(--text-primary)]">No shops added yet</div>
              <p className="mt-0.5 text-xs">Add your first wholesale supplier to import its price list.</p>
            </div>
          ) : (
            <Field label="Supplier / shop" required>
              <Select
                value={shopId}
                onChange={(e) => {
                  setShopId(e.target.value)
                  clearFile()
                }}
              >
                <option value="">Select a shop…</option>
                {activeShops.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}{s.city ? ` — ${s.city}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-default)] pt-3">
            <span className="text-xs text-[var(--text-secondary)]">Supplier not in the list?</span>
            <Button variant="secondary" onClick={() => setAddingShop(true)}>
              <IconPlus size={16} className="text-[var(--color-primary)]" />
              <span>Add a new shop</span>
            </Button>
          </div>

          {shop && (
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
              {preset
                ? 'Saved column mapping found for this shop — it will be applied automatically.'
                : 'No saved mapping for this shop yet — columns will be detected automatically.'}
            </div>
          )}
        </Card>
      )}

      {/* STEP 2: SURVEY & FILE UPLOAD */}
      {step === 1 && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] pb-3">
            <div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
              <span>Selected supplier:</span>
              <Badge tone="blue">{shop?.name}</Badge>
            </div>
            <button
              type="button"
              onClick={() => setStep(0)}
              className="text-xs font-medium text-[var(--color-primary)] hover:underline"
            >
              Change shop
            </button>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Survey date" required>
              <Input type="date" value={surveyDate} max={today()} onChange={(e) => setSurveyDate(e.target.value)} />
            </Field>
            <Field label="Survey notes (optional)">
              <Input placeholder="e.g. Monthly wholesale rate sheet" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>

          <div>
            <span className="mb-1.5 block text-xs font-medium text-[var(--text-primary)] sm:text-[13px]">
              Price list file <span className="font-semibold text-[var(--color-error-text)]">*</span>
            </span>

            <input
              ref={fileInputRef}
              id="price-list-file-input"
              type="file"
              accept=".csv,.tsv,.txt,.xlsx,.xls,.xlsm,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              onChange={(e) => void onFile(e.target.files?.[0])}
              className="sr-only"
            />

            {!file ? (
              <div className="space-y-2.5">
                <label
                  htmlFor="price-list-file-input"
                  className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-7 text-center transition-colors hover:border-[var(--color-primary)] hover:bg-[var(--color-primary-light)]"
                >
                  <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-primary-light)] text-[var(--color-primary)]">
                    <IconUpload size={22} />
                  </div>
                  <span className="text-sm font-medium text-[var(--color-primary)]">Choose price list</span>
                  <span className="mt-1 text-xs font-medium text-[var(--text-primary)]">Supported formats: CSV, XLSX and XLS</span>
                  <span className="mt-1 max-w-md text-xs text-[var(--text-secondary)]">
                    PDF and photo price lists are not supported yet — ask the supplier for Excel/CSV or export to .xlsx first.
                  </span>
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--text-primary)]">Ready-to-import supplier sheet</div>
                    <div className=" truncate text-[11px] text-[var(--text-secondary)]">
                      bahadur_fakheer_stock_list_with_discounts.csv (1,445 products · Disc % + Carton/Bulk Schemes + TP)
                    </div>
                  </div>
                  <Button
                    small
                    variant="secondary"
                    disabled={reading}
                    onClick={() => void loadPresetCsv('/samples/bahadur_fakheer_stock_list_with_discounts.csv', 'bahadur_fakheer_stock_list_with_discounts.csv')}
                  >
                    <IconFileSpreadsheet size={14} className="text-[var(--color-primary)]" />
                    <span>Load Bahadur Fakheer CSV (1,445)</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-best-border)] bg-[var(--color-best-bg)] p-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--color-best-solid)] text-[var(--color-best-solid-text)]">
                    <IconFileSpreadsheet size={20} />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-[var(--text-primary)]">{file.filename}</div>
                    <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                      {file.sheetName ? `Sheet "${file.sheetName}" · ` : ''}
                      {file.grid.length} rows · {Math.max(1, Math.round(file.size / 1024))} KB
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="price-list-file-input"
                    className="inline-flex min-h-8.5 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    Replace file
                  </label>
                  <button
                    type="button"
                    onClick={clearFile}
                    aria-label="Remove file"
                    className="inline-flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--color-error-bg)] hover:text-[var(--color-error-text)]"
                  >
                    <IconClose size={16} />
                  </button>
                </div>
              </div>
            )}
          </div>

          {reading && <Spinner label="Reading price list file…" />}
          {fileErr && <ErrorBox>{fileErr}</ErrorBox>}

          {existingShopRecords.length > 0 && (
            <div className="space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-primary)] sm:text-[13px]">
                  Old survey items at {shop?.name} ({existingShopRecords.length.toLocaleString()} existing)
                </span>
                <Badge tone="blue">
                  {replaceMode === 'duplicates'
                    ? 'Replace duplicates only'
                    : replaceMode === 'all'
                      ? 'Replace all old items'
                      : 'Keep history'}
                </Badge>
              </div>
              <div className="grid gap-1.5 sm:grid-cols-3">
                {(
                  [
                    ['duplicates', 'Replace duplicates only', 'Remove old records only for duplicate items in this list; keep other items'],
                    ['all', 'Replace entire shop list', 'Remove all previous items for this shop and keep only this new list'],
                    ['none', 'Keep all history', 'Append new items without removing older shop records'],
                  ] as const
                ).map(([modeKey, label, hint]) => (
                  <button
                    key={modeKey}
                    type="button"
                    onClick={() => setReplaceMode(modeKey)}
                    className={cx(
                      'rounded-lg border px-2.5 py-2 text-left transition-colors',
                      replaceMode === modeKey
                        ? 'border-[var(--color-primary)] bg-[var(--color-primary-light)]/60 text-[var(--text-primary)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    <div className="text-xs font-semibold text-[var(--text-primary)]">{label}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">{hint}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {dupJob && (
            <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3.5 text-sm text-[var(--text-primary)]">
              <div className="font-medium text-[var(--color-warning-text)]">This exact file was already imported for this shop</div>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {dupJob.filename} · imported on {fmtDate(dupJob.created_at)}.{' '}
                {replaceMode === 'duplicates'
                  ? 'Re-importing will remove old duplicate records for this shop and save fresh rates.'
                  : replaceMode === 'all'
                    ? 'Re-importing will replace all old items at this shop.'
                    : 'Importing again creates an additional set of price records.'}
              </p>
              <label className="mt-2.5 flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] sm:text-sm">
                <input type="checkbox" checked={allowDup} onChange={(e) => setAllowDup(e.target.checked)} />
                Import this file again anyway
              </label>
            </div>
          )}
        </Card>
      )}

      {/* STEP 3: PREVIEW & COLUMN MAPPING */}
      {step === 2 && file && (
        <div className="space-y-4">
          <Card className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-medium text-[var(--text-primary)]">Map columns</h2>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Only <b>Product Name / Item Name</b> and <b>Offer Rate / Price</b> are required.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={mappedRequiredCount === REQUIRED_FIELDS.length ? 'green' : 'amber'}>
                  {mappedRequiredCount}/{REQUIRED_FIELDS.length} required mapped
                </Badge>
                <Badge tone="slate">
                  {totalMappedCols} mapped · {unmappedCols} unmapped
                </Badge>
              </div>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              {REQUIRED_FIELDS.map((f) => {
                const sampleVal = mapping[f.key] ? file.grid[options.headerRow]?.[headers.indexOf(mapping[f.key]!)] ?? '' : ''
                return (
                  <Field
                    key={f.key}
                    label={f.label}
                    required
                    hint={sampleVal ? `Sample value: "${sampleVal}"` : f.hint}
                  >
                    <Select
                      value={mapping[f.key] ?? ''}
                      onChange={(e) => {
                        setMapping({ ...mapping, [f.key]: e.target.value || undefined })
                        matchKey.current = ''
                      }}
                    >
                      <option value="">— select column —</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )
              })}
            </div>

            <div className="border-t border-[var(--border-default)] pt-3">
              <button
                type="button"
                onClick={() => setShowAdditionalCols(!showAdditionalCols)}
                className="flex w-full items-center justify-between rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span>
                  Additional columns <span className="font-normal text-[var(--text-secondary)]">(optional: Discount, Scheme / Bonus, Notes)</span>
                </span>
                <span className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  {mappedOptionalCount > 0 && <Badge tone="blue">{mappedOptionalCount} mapped</Badge>}
                  {showAdditionalCols ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                </span>
              </button>

              {showAdditionalCols && (
                <div className="mt-3 space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    {ADDITIONAL_FIELDS.map((f) => {
                      const sampleVal = mapping[f.key] ? file.grid[options.headerRow]?.[headers.indexOf(mapping[f.key]!)] ?? '' : ''
                      return (
                        <Field
                          key={f.key}
                          label={`${f.label}${f.hint ? ` (${f.hint})` : ''}`}
                          hint={sampleVal ? `Sample: "${sampleVal}"` : undefined}
                        >
                          <Select
                            value={mapping[f.key] ?? ''}
                            onChange={(e) => {
                              setMapping({ ...mapping, [f.key]: e.target.value || undefined })
                              matchKey.current = ''
                            }}
                          >
                            <option value="">— not in file —</option>
                            {headers.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      )
                    })}
                  </div>
                  <div className="space-y-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5">
                    <h3 className="text-sm font-medium text-[var(--text-primary)]">Discount &amp; scheme calculation options</h3>
                    <Field
                      label="A plain number in the Discount column means"
                      hint="e.g. “2” = 2% or Rs 2. Text such as “2%” or “Rs. 20” is always read as written."
                    >
                      <Select
                        value={options.discountMode}
                        onChange={(e) => setOptions({ ...options, discountMode: e.target.value as ImportOptions['discountMode'] })}
                      >
                        <option value="percent">Percent (%)</option>
                        <option value="flat">Flat Rs per unit</option>
                      </Select>
                    </Field>
                    <label className="flex items-start gap-2 text-sm text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={options.priceIsNet}
                        onChange={(e) => setOptions({ ...options, priceIsNet: e.target.checked })}
                      />
                      <span>
                        The Rate column is <b>already net</b> of the discount (do not apply the discount again)
                      </span>
                    </label>
                    <label className="flex items-start gap-2 text-sm text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={options.combine}
                        onChange={(e) => setOptions({ ...options, combine: e.target.checked })}
                      />
                      <span>
                        This shop's percent discount, flat discount and bonus schemes <b>stack</b>
                      </span>
                    </label>
                    <Field label="Prices include tax?">
                      <Select
                        value={options.taxIncluded}
                        onChange={(e) => setOptions({ ...options, taxIncluded: e.target.value as ImportOptions['taxIncluded'] })}
                      >
                        <option value="unknown">Unknown</option>
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </Select>
                    </Field>
                  </div>
                </div>
              )}
            </div>

            <label className="flex items-center gap-2 pt-1 text-sm text-[var(--text-primary)]">
              <input type="checkbox" checked={savePreset} onChange={(e) => setSavePreset(e.target.checked)} />
              Remember this column mapping for {shop?.name}
            </label>
          </Card>

          <Card className="space-y-3">
            <h2 className="text-base font-medium text-[var(--text-primary)]">File preview</h2>
            <Field label="Header row (the row containing column names)">
              <Select
                value={options.headerRow}
                onChange={(e) => {
                  const o = { ...options, headerRow: Number(e.target.value) }
                  setOptions(o)
                  applyMapping(file, o, preset)
                  matchKey.current = ''
                }}
              >
                {file.grid.slice(0, 15).map((r, i) => (
                  <option key={i} value={i + 1}>
                    Row {i + 1}: {r.filter(Boolean).slice(0, 4).join(' | ').slice(0, 60)}
                  </option>
                ))}
              </Select>
            </Field>
            {sideBySide.status === 'detected' && (
              <div className="rounded-xl border border-[var(--color-primary-border)] bg-[var(--color-primary-light)] p-3.5 text-sm text-[var(--text-primary)]">
                <div className="font-medium text-[var(--color-primary)]">Side-by-side price list detected</div>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{sideBySide.reason}</p>
                <label className="mt-2 flex items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={options.combineSideBySide !== false}
                    onChange={(e) => setOptions({ ...options, combineSideBySide: e.target.checked })}
                  />
                  Combine all side-by-side product/rate pairs into one list ({built?.rows.length ?? 0} total items detected)
                </label>
              </div>
            )}
            {sideBySide.status === 'ambiguous' && (
              <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3.5 text-sm text-[var(--text-primary)]">
                <div className="font-medium text-[var(--color-warning-text)]">Please verify column mapping</div>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{sideBySide.reason}</p>
              </div>
            )}
            <div className="overflow-x-auto rounded-xl border border-[var(--border-default)]">
              <table className="min-w-full text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    {headers.map((h) => (
                      <th key={h} className="whitespace-nowrap px-3 py-2 text-left font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-default)]">
                  {file.grid.slice(options.headerRow, options.headerRow + 6).map((r, i) => (
                    <tr key={i} className="hover:bg-[var(--bg-hover)]">
                      {headers.map((_, c) => (
                        <td key={c} className="whitespace-nowrap px-3 py-1.5 text-[var(--text-primary)]">
                          {r[c]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs text-[var(--text-secondary)]">
              {detectColumns(headers, file.grid.slice(options.headerRow, options.headerRow + 50)).map(
                (c) => c.numericShare > 0.8 && <Badge key={c.header} tone="blue">{c.header}: numeric</Badge>,
              )}
            </div>
          </Card>
        </div>
      )}

      {/* STEP 4: VALIDATE & CONFIRM */}
      {step === 3 && built && (
        <div className="space-y-4">
          {/* Ready to Import Summary Card */}
          <Card className="space-y-3.5 border-[var(--color-primary-border)]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-medium text-[var(--text-primary)]">Ready to import</h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Shop <b className="font-medium text-[var(--text-primary)]">{shop?.name}</b> · survey date{' '}
                  <b className="font-medium text-[var(--text-primary)]">{fmtDate(surveyDate)}</b> · file{' '}
                  <b className="font-medium text-[var(--text-primary)]">{file?.filename}</b>
                </p>
              </div>
              <Button onClick={() => void commit()} disabled={busy || !index || !!matchProgress || importable.length === 0}>
                <IconCheck size={16} />
                <span>{busy ? (commitStage ?? 'Importing…') : `Import ${commitSummary?.imported ?? importable.length} items now`}</span>
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <Stat label="Price records to save" value={commitSummary?.imported ?? importable.length} tone="green" />
              <Stat label="New products" value={commitSummary?.newProducts ?? counts.unmatched} />
              <Stat
                label="Needs match review"
                value={commitSummary?.needsReview ?? (counts.needs_review + counts.conflicting)}
                tone={(commitSummary?.needsReview ?? (counts.needs_review + counts.conflicting)) ? 'amber' : undefined}
              />
              <Stat
                label="Invalid / skipped rows"
                value={(commitSummary?.skipped ?? built.stats.duplicate) + (commitSummary?.errors ?? built.stats.invalid)}
                tone={built.stats.invalid ? 'amber' : undefined}
              />
            </div>

            {existingShopRecords.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs">
                <div className="min-w-0 text-[var(--text-secondary)]">
                  {replaceMode === 'duplicates' ? (
                    <span>
                      <b className="font-semibold text-[var(--text-primary)]">Replace duplicates only:</b>{' '}
                      {previewReplacedCount > 0
                        ? `${previewReplacedCount.toLocaleString()} old duplicate record${previewReplacedCount === 1 ? '' : 's'} at ${shop?.name} will be removed and replaced with new rates.`
                        : `any prior duplicate records at ${shop?.name} matching this list will be removed automatically.`}
                    </span>
                  ) : replaceMode === 'all' ? (
                    <span>
                      <b className="font-semibold text-[var(--text-primary)]">Replace entire shop list:</b> all{' '}
                      {existingShopRecords.length.toLocaleString()} existing item{existingShopRecords.length === 1 ? '' : 's'} at {shop?.name} will be removed so only this new survey stays.
                    </span>
                  ) : (
                    <span>
                      <b className="font-semibold text-[var(--text-primary)]">Keep history:</b> existing records at {shop?.name} stay untouched.
                    </span>
                  )}
                </div>
                <Select
                  aria-label="Old survey items handling"
                  value={replaceMode}
                  onChange={(e) => setReplaceMode(e.target.value as SurveyReplaceMode)}
                  className="!min-h-8 sm:!w-56 text-xs"
                >
                  <option value="duplicates">Replace duplicates only (Recommended)</option>
                  <option value="all">Replace entire shop list</option>
                  <option value="none">Keep all history</option>
                </Select>
              </div>
            )}

            {built.stats.invalid > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
                <span>
                  <b>{built.stats.invalid} row{built.stats.invalid === 1 ? '' : 's'}</b> have missing or unrecognized rates. You can edit them manually or set missing prices to <b>TP (Trade Price)</b>.
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {built.stats.missingPrice > 0 && (
                    <Button small variant="secondary" onClick={setAllMissingToTp}>
                      Set all {built.stats.missingPrice} missing to TP
                    </Button>
                  )}
                  {reviewTab !== 'validation' && (
                    <Button small variant="secondary" onClick={() => setReviewTab('validation')}>
                      <IconEdit size={13} />
                      <span>Edit invalid rows ({built.stats.invalid})</span>
                    </Button>
                  )}
                </div>
              </div>
            )}

            {commitErr && <ErrorBox>Import failed and nothing was saved: {commitErr}</ErrorBox>}
          </Card>

          {/* Segmented Toggle: Product Matching vs Row Validation */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-1">
              <button
                type="button"
                onClick={() => setReviewTab('matching')}
                className={cx(
                  'rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors sm:text-sm',
                  reviewTab === 'matching' ? 'bg-[var(--color-primary)] text-[var(--color-primary-text)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                Product matching ({counts.needs_review + counts.conflicting} need review)
              </button>
              <button
                type="button"
                onClick={() => setReviewTab('validation')}
                className={cx(
                  'rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors sm:text-sm',
                  reviewTab === 'validation' ? 'bg-[var(--color-primary)] text-[var(--color-primary-text)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                Row validation ({built.stats.invalid} invalid · {built.stats.valid} valid)
              </button>
            </div>
          </div>

          {reviewTab === 'matching' ? (
            !index && catalogError ? (
              <Card className="space-y-3 !p-4">
                <ErrorBox>Could not load shared catalog &amp; saved aliases: {catalogError}</ErrorBox>
                <div>
                  <Button small onClick={loadCatalogMetadata} disabled={catalogLoading}>
                    {catalogLoading ? 'Retrying…' : 'Retry loading catalog'}
                  </Button>
                </div>
              </Card>
            ) : !index || matchProgress || (importable.length > 0 && matches.size === 0) ? (
              <Card className="space-y-2.5 !p-4">
                <div className="flex items-center justify-between gap-2 text-xs sm:text-sm">
                  <span className="font-medium text-[var(--text-primary)]">
                    {!index
                      ? catalogLoading
                        ? 'Loading shared catalog & saved aliases…'
                        : 'Preparing shared catalog…'
                      : `Matching products (${matchProgress?.processed ?? 0} / ${matchProgress?.total ?? importable.length})…`}
                  </span>
                  <span className="tabular-nums font-semibold text-[var(--color-primary)]">
                    {matchProgress ? `${matchProgress.pct}%` : catalogLoading ? 'Syncing…' : '…'}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                  <div
                    className="h-full rounded-full bg-[var(--color-primary)] transition-[width] duration-150"
                    style={{ width: `${matchProgress ? Math.max(4, matchProgress.pct) : 25}%` }}
                  />
                </div>
              </Card>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Select
                    className="!w-auto"
                    value={mFilter}
                    onChange={(e) => {
                      setMFilter(e.target.value as typeof mFilter)
                      setMPage(0)
                    }}
                  >
                    <option value="attention">Needs confirmation ({counts.needs_review + counts.conflicting})</option>
                    <option value="all">All importable rows ({importable.length})</option>
                  </Select>
                  <span className="text-xs text-[var(--text-secondary)]">
                    {counts.exact} exact · {counts.high} strong match · {counts.needs_review + counts.conflicting} possible · {counts.unmatched} new product
                  </span>
                </div>

                {mRows.length === 0 ? (
                  <Card className="text-sm text-[var(--text-secondary)]">
                    Nothing needs your confirmation. All {importable.length} valid rows are already matched using saved aliases/decisions or ready as new products.
                  </Card>
                ) : (
                  mRows.slice(mPage * 15, mPage * 15 + 15).map((r) => {
                    const m = matches.get(r.rowNumber)
                    if (!m) return null
                    const sugg = m.match.productId ?? m.match.candidates[0]?.productId ?? null
                    const sel = m.choice.action === 'use' ? m.choice.productId : sugg
                    const existing: Product | undefined = sel ? productMap.get(sel) : undefined
                    const level = m.match.matchLevel ?? confidenceToMatchLevel(m.match.confidence)
                    const levelLabel =
                      m.match.confidence === 'conflicting' ? 'Possible match · Conflict' : MATCH_LEVEL_LABEL[level]
                    return (
                      <Card key={r.rowNumber} className={m.match.confidence === 'conflicting' ? 'border-[var(--color-error-border)]' : ''}>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs text-[var(--text-secondary)] tabular-nums">Row {r.rowNumber}</span>
                          <b className="font-medium text-[var(--text-primary)]">{r.title}</b>
                          <Badge
                            tone={
                              m.match.confidence === 'exact' || m.match.confidence === 'high'
                                ? 'blue'
                                : m.match.confidence === 'conflicting'
                                  ? 'red'
                                  : m.match.confidence === 'needs_review'
                                    ? 'amber'
                                    : 'slate'
                            }
                          >
                            {levelLabel}
                          </Badge>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--text-secondary)]">
                          <span>
                            {m.match.reason} ·{' '}
                            {r.price != null ? `Rate ${rs(r.price)}${r.schemeText ? ` (${r.schemeText})` : ''}` : `Offer: ${r.schemeText || '—'}`}
                          </span>
                          <button
                            type="button"
                            onClick={() => openRowEditor(r)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:underline"
                          >
                            <IconEdit size={12} />
                            <span>Edit rate / title</span>
                          </button>
                        </div>
                        {editingRowNum === r.rowNumber && (
                          <div className="my-2.5 space-y-2.5 rounded-xl border border-[var(--color-primary-border)] bg-[var(--bg-subtle)] p-3">
                            <div className="grid gap-2.5 sm:grid-cols-2">
                              <Field label="Product Name">
                                <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
                              </Field>
                              <Field label="Offer Rate / Net Price / Discount (e.g. N 75, TP, 15%)">
                                <Input
                                  value={editOffer}
                                  onChange={(e) => setEditOffer(e.target.value)}
                                  placeholder="e.g. N 75, TP, 15%, or 145"
                                  autoFocus
                                />
                              </Field>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1">
                                <span className="text-[11px] text-[var(--text-secondary)]">Quick set:</span>
                                {['TP', 'N 75', '5%', '10%', '12%', '15%', '20%'].map((presetVal) => (
                                  <button
                                    key={presetVal}
                                    type="button"
                                    onClick={() => setEditOffer(presetVal)}
                                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                  >
                                    {presetVal}
                                  </button>
                                ))}
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Button small variant="secondary" onClick={() => setEditingRowNum(null)}>
                                  Cancel
                                </Button>
                                <Button small onClick={() => applyRowOverride(r.rowNumber, { title: editTitle, offerRaw: editOffer })}>
                                  Save row
                                </Button>
                              </div>
                            </div>
                          </div>
                        )}
                        <div className="my-2">
                          <AttrTable imported={incomingView(r)} existing={existing ? productView(existing) : null} />
                        </div>
                        {m.match.candidates.length > 1 && (
                          <Field label="Other possible products">
                            <Select value={sel ?? ''} onChange={(e) => e.target.value && setChoice(r, { action: 'use', productId: e.target.value })}>
                              {m.match.candidates.map((c) => {
                                const p = productMap.get(c.productId)
                                const vl = variantLabel(p ?? {})
                                return (
                                  <option key={c.productId} value={c.productId}>
                                    {p?.name}{vl ? ` (${vl})` : ''} — {c.reason}
                                  </option>
                                )
                              })}
                            </Select>
                          </Field>
                        )}
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          <Button small variant={m.choice.action === 'use' ? 'primary' : 'secondary'} disabled={!sel} onClick={() => sel && setChoice(r, { action: 'use', productId: sel })}>
                            Confirm match
                          </Button>
                          <Button small variant="secondary" onClick={() => setPicker(r)}>
                            Select another product
                          </Button>
                          <Button small variant={m.choice.action === 'new' ? 'primary' : 'secondary'} onClick={() => setChoice(r, { action: 'new' })}>
                            Create new product
                          </Button>
                          <Button small variant={m.choice.action === 'later' ? 'primary' : 'secondary'} onClick={() => setChoice(r, { action: 'later' })}>
                            Mark unmatched (decide later)
                          </Button>
                          <Button small variant={m.choice.action === 'skip' ? 'danger' : 'secondary'} onClick={() => setChoice(r, { action: 'skip' })}>
                            Skip row
                          </Button>
                          {existing && (
                            <Button small variant="ghost" onClick={() => reject(r, existing.id)}>
                              Reject suggested match
                            </Button>
                          )}
                          {existing && <WishlistToggle productId={existing.id} />}
                        </div>
                        <div className="mt-1.5 text-xs text-[var(--text-secondary)]">
                          Current choice:{' '}
                          <b className="font-medium text-[var(--text-primary)]">
                            {{
                              use: 'use existing product',
                              new: 'create new product',
                              later: 'import unresolved (not ranked)',
                              skip: 'skip this row',
                            }[m.choice.action]}
                          </b>
                        </div>
                      </Card>
                    )
                  })
                )}
                <Pagination page={mPage} pages={Math.ceil(mRows.length / 15)} onPage={setMPage} />
              </div>
            )
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="Valid rows" value={built.stats.valid} />
                <Stat label="Need scheme review" value={built.stats.review} tone={built.stats.review ? 'amber' : undefined} />
                <Stat label="Invalid rows" value={built.stats.invalid} tone={built.stats.invalid ? 'amber' : undefined} />
                <Stat label="Duplicate rows" value={built.stats.duplicate} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  className="!w-auto"
                  value={vFilter}
                  onChange={(e) => {
                    setVFilter(e.target.value as typeof vFilter)
                    setVPage(0)
                  }}
                >
                  <option value="problems">Rows with problems</option>
                  <option value="all">All rows</option>
                  <option value="invalid">Invalid</option>
                  <option value="duplicate">Duplicates</option>
                  <option value="review">Scheme review</option>
                  <option value="valid">Valid</option>
                </Select>
                {built.stats.missingPrice > 0 && (
                  <Button variant="secondary" small onClick={setAllMissingToTp}>
                    Set all {built.stats.missingPrice} missing prices to TP (Trade Price)
                  </Button>
                )}
                <Button
                  variant="secondary"
                  small
                  onClick={() =>
                    download(
                      `import-errors-${file?.filename ?? 'file'}.csv`,
                      toCsv(
                        toMatrix(
                          errorReportRows(built.rows) as never,
                          Object.keys(errorReportRows(built.rows)[0] ?? { 'Source row': 1 }).map((k) => ({ key: k, header: k })),
                        ),
                      ),
                      'text/csv;charset=utf-8',
                    )
                  }
                  disabled={!errorReportRows(built.rows).length}
                >
                  Download error report
                </Button>
              </div>
              <div className="space-y-2">
                {vRows.slice(vPage * 20, vPage * 20 + 20).map((r) => (
                  <Card key={r.rowNumber} className="!p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-[var(--text-secondary)] tabular-nums">Row {r.rowNumber}</span>
                        <b className="font-medium text-[var(--text-primary)]">{r.title || '(no title)'}</b>
                        <Badge tone={r.kind === 'valid' ? 'green' : r.kind === 'invalid' ? 'red' : 'amber'}>{r.kind}</Badge>
                        {rowOverrides.has(r.rowNumber) && <Badge tone="blue">Manually edited</Badge>}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {r.kind !== 'valid' && editingRowNum !== r.rowNumber && (
                          <>
                            <button
                              type="button"
                              onClick={() => applyRowOverride(r.rowNumber, { offerRaw: 'TP' })}
                              className="rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              Set TP
                            </button>
                            <button
                              type="button"
                              onClick={() => openRowEditor(r)}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--color-primary)] bg-[var(--color-primary-light)] px-2.5 py-1 text-xs font-medium text-[var(--color-primary)] hover:bg-[var(--color-primary)] hover:text-[var(--color-primary-text)]"
                            >
                              <IconEdit size={12} />
                              <span>Edit / Set rate</span>
                            </button>
                          </>
                        )}
                        {r.kind === 'valid' && editingRowNum !== r.rowNumber && (
                          <button
                            type="button"
                            onClick={() => openRowEditor(r)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <IconEdit size={12} />
                            <span>Edit</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="text-sm text-[var(--text-secondary)]">
                      {r.price != null ? (
                        <>
                          Rate {rs(r.price)} {r.schemeText ? `· ${r.schemeText}` : ''} → effective{' '}
                          {r.cost.effective != null && r.cost.status !== 'invalid' ? rs(r.cost.effective) : '—'}
                        </>
                      ) : r.schemeText ? (
                        <>
                          Offer: <b className="font-medium text-[var(--text-primary)]">{r.schemeText}</b>
                        </>
                      ) : (
                        <>Rate —</>
                      )}
                    </div>
                    {[...r.errors, ...r.warnings].map((m, i) => (
                      <div key={i} className={`text-sm ${r.errors.includes(m) ? 'text-[var(--color-error-text)]' : 'text-[var(--color-warning-text)]'}`}>
                        • {m}
                      </div>
                    ))}
                    {editingRowNum === r.rowNumber && (
                      <div className="space-y-2.5 rounded-xl border border-[var(--color-primary-border)] bg-[var(--bg-subtle)] p-3 pt-2.5">
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <Field label="Product Name">
                            <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
                          </Field>
                          <Field label='Offer Rate / Net Price / Discount (e.g. "N 75", "TP", "15%")'>
                            <Input
                              value={editOffer}
                              onChange={(e) => setEditOffer(e.target.value)}
                              placeholder="e.g. N 75, TP, 15%, 15% COTON 8%, or 145"
                              autoFocus
                            />
                          </Field>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[11px] text-[var(--text-secondary)]">Quick set:</span>
                            {['TP', 'N 75', 'N 100', '5%', '10%', '12%', '15%', '20%', '15% COTON 8%'].map((presetVal) => (
                              <button
                                key={presetVal}
                                type="button"
                                onClick={() => setEditOffer(presetVal)}
                                className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              >
                                {presetVal}
                              </button>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button small variant="secondary" onClick={() => setEditingRowNum(null)}>
                              Cancel
                            </Button>
                            <Button small onClick={() => applyRowOverride(r.rowNumber, { title: editTitle, offerRaw: editOffer })}>
                              Save row
                            </Button>
                          </div>
                        </div>
                      </div>
                    )}
                  </Card>
                ))}
                {vRows.length === 0 && <Card className="text-sm text-[var(--text-secondary)]">No rows in this view.</Card>}
              </div>
              <Pagination page={vPage} pages={Math.ceil(vRows.length / 20)} onPage={setVPage} />
            </div>
          )}
        </div>
      )}

      {/* Sticky Footer Navigation */}
      <div className="safe-bottom fixed inset-x-0 bottom-14 z-30 flex items-center justify-between gap-3 border-t border-[var(--border-default)] bg-[var(--bg-nav)] px-4 py-2.5 md:static md:mt-4 md:border-0 md:bg-transparent md:px-0 md:py-0">
        <Button
          variant="secondary"
          disabled={step === 0 || busy}
          onClick={() => {
            setStep((s) => Math.max(0, s - 1))
            window.scrollTo({ top: 0 })
          }}
        >
          <IconArrowLeft size={16} />
          <span>Back</span>
        </Button>

        <div className="flex min-w-0 items-center gap-2.5">
          {nextReason && step < STEPS.length - 1 && (
            <span className="hidden truncate text-xs text-[var(--text-secondary)] sm:inline">{nextReason}</span>
          )}
          {step < STEPS.length - 1 ? (
            <Button onClick={next} disabled={!!nextReason || busy}>
              <span>Next</span>
              <IconArrowRight size={16} />
            </Button>
          ) : (
            <Button onClick={() => void commit()} disabled={busy || !index || !!matchProgress || importable.length === 0}>
              <IconCheck size={16} />
              <span>{busy ? (commitStage ?? 'Importing…') : 'Import now'}</span>
            </Button>
          )}
        </div>
      </div>

      {addingShop && (
        <ShopForm
          open
          onClose={() => setAddingShop(false)}
          onSaved={async (s) => {
            await reload()
            if (s) setShopId(s.id)
          }}
        />
      )}
      {picker && (
        <ProductPicker
          open
          onClose={() => setPicker(null)}
          initialQuery={picker.incoming.normalizedName}
          onPick={(p) => {
            setChoice(picker, { action: 'use', productId: p.id })
            setPicker(null)
          }}
        />
      )}
      <span className="hidden">{settings.freshness_days}</span>
    </div>
  )
}
