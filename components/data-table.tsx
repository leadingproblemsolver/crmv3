'use client'

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ActionButton, inputClass } from './action-button'
import { StepCard } from './step-card'
import { exportCsv, exportJson, isTalabatListed, sortPlacesPreservingOrder } from '@/lib/export'
import { updatePlaceFields } from '@/lib/db'
import { summarizeOutscraperStatuses } from '@/lib/outscraper-normalize'
import type { DeliveryCountry, OutscraperScrapeStatus, Place } from '@/lib/types'
import {
  buildVerificationPrompt,
  normalizeRestaurantName,
  readPlatformFlags,
  parsePlatformResponse,
  type PlatformResultSnapshot,
} from '@/lib/platform-availability'

const MAX_ROWS = 500
const ENRICH_CHUNK_SIZE = 10

function matches(place: Place, query: string) {
  return [
    place.restaurantName,
    place.name_en,
    place.name_ar,
    place.primary_type_display,
    place.addr_area,
    place._geo_area,
    place._geo_zone,
    place.phone,
    place.formatted_address,
    place.scrape_status,
  ].some((value) => value?.toLowerCase().includes(query))
}

const STATUS_BADGES: Record<OutscraperScrapeStatus, string> = {
  matched_talabat: 'border-green-500/40 bg-green-500/10 text-green-300',
  matched_no_talabat: 'border-slate-600 bg-slate-800 text-slate-300',
  partial: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  no_match: 'border-slate-700 bg-slate-900 text-slate-400',
  failed: 'border-red-500/40 bg-red-500/10 text-red-300',
}

export function DataTable({
  places,
  onRefresh,
  onPlatformsApplied,
}: {
  places: Place[]
  onRefresh: () => void
  deliveryCountry: DeliveryCountry
  onPlatformsApplied: (rows: PlatformResultSnapshot[]) => void
}) {
  const [query, setQuery] = useState('')
  const [aiResponse, setAiResponse] = useState('')
  const [availabilityMessage, setAvailabilityMessage] = useState('')
  const [exportMessage, setExportMessage] = useState('')
  const [enriching, setEnriching] = useState(false)
  const [enrichProgress, setEnrichProgress] = useState('')
  const [enrichError, setEnrichError] = useState('')
  const [missingRows, setMissingRows] = useState<Place[]>([])
  const [applying, setApplying] = useState(false)
  const deferredQuery = useDeferredValue(query)

  const filtered = useMemo(() => {
    const search = deferredQuery.trim().toLowerCase()
    const list = search ? places.filter((place) => matches(place, search)) : places
    return sortPlacesPreservingOrder(list)
  }, [places, deferredQuery])

  const matchCounts = useMemo(() => summarizeOutscraperStatuses(filtered), [filtered])
  const visible = filtered.slice(0, MAX_ROWS)
  const missingIds = useMemo(() => new Set(missingRows.map((place) => place.id)), [missingRows])

  function handleExport(format: 'csv' | 'json') {
    if (!filtered.length) return
    if (format === 'csv') exportCsv(filtered)
    else exportJson(filtered)
    setExportMessage(
      `Exported ${filtered.length.toLocaleString()} restaurants to canonical ${format.toUpperCase()} (Talabat: yes/no).`,
    )
  }

  async function enrichTalabatWithSerper(onlyVisible = true) {
    const scope = onlyVisible ? visible : filtered
    const targets = scope.filter((p) => (p.name_en || p.name_ar) && !p.talabat_source_url)
    if (!targets.length) {
      setEnrichProgress('All visible named restaurants already have verified Talabat URLs.')
      setEnrichError('')
      return
    }

    setEnriching(true)
    setEnrichError('')
    setEnrichProgress(`Checking 0/${targets.length} restaurants via Serper + Gemini…`)

    let processed = 0
    let talabatYesCount = 0

    try {
      for (let i = 0; i < targets.length; i += ENRICH_CHUNK_SIZE) {
        const chunk = targets.slice(i, i + ENRICH_CHUNK_SIZE)
        const response = await fetch('/api/enrich-talabat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            places: chunk.map((p) => ({
              id: p.id,
              rowIndex: p.rowIndex,
              name_en: p.name_en ?? p.restaurantName,
              name_ar: p.name_ar,
              addr_area: p.addr_area ?? p._geo_area,
              formatted_address: p.formatted_address,
            })),
          }),
        })

        const payload = (await response.json()) as {
          error?: string
          results?: Array<{
            id: string
            talabat: 'yes' | 'no'
            talabat_listed: boolean
            talabat_source_url: string | null
            talabat_rating: number | null
            talabat_review_count: number | null
            reason: string
          }>
        }

        if (!response.ok) {
          throw new Error(payload.error || `Talabat enrichment failed (${response.status}).`)
        }

        const now = new Date().toISOString()
        const updates = (payload.results ?? []).map(async (item) => {
          if (item.talabat_listed) talabatYesCount++
          const existing = chunk.find((p) => p.id === item.id)
          const nextStatus: OutscraperScrapeStatus = item.talabat_listed
            ? 'matched_talabat'
            : existing?.scrape_status === 'failed' || existing?.scrape_status === 'no_match' || existing?.scrape_status === 'partial'
              ? existing.scrape_status
              : 'matched_no_talabat'

          await updatePlaceFields(item.id, {
            talabat_listed: item.talabat_listed,
            delivery_platforms: item.talabat_listed ? ['Talabat'] : [],
            delivery_platforms_urls: item.talabat_source_url ? [item.talabat_source_url] : [],
            talabat_source_url: item.talabat_source_url ?? undefined,
            talabat_rating: item.talabat_rating ?? undefined,
            talabat_review_count: item.talabat_review_count ?? undefined,
            talabat_enrichment_reason: item.reason,
            talabat_enriched_at: now,
            scrape_status: nextStatus,
          })
        })

        await Promise.all(updates)
        processed += chunk.length
        setEnrichProgress(`Checked ${processed}/${targets.length} restaurants (${talabatYesCount} on Talabat)…`)
        onRefresh()
      }

      setEnrichProgress(
        `Completed Serper + AI enrichment for ${processed} restaurants (${talabatYesCount} Talabat: Yes, ${processed - talabatYesCount} Talabat: No).`,
      )
    } catch (cause) {
      setEnrichError(cause instanceof Error ? cause.message : 'Talabat enrichment failed.')
      setEnrichProgress('')
    } finally {
      setEnriching(false)
    }
  }

  async function copyPrompt(onlyMissing = false) {
    const rows = onlyMissing ? missingRows : filtered
    const indices = onlyMissing ? rows.map((place) => filtered.findIndex((item) => item.id === place.id)) : undefined
    try {
      await navigator.clipboard.writeText(buildVerificationPrompt(rows, indices))
      setAvailabilityMessage(
        onlyMissing ? `Copied a prompt for ${rows.length} remaining rows.` : `Copied a prompt for ${rows.length} rows.`,
      )
    } catch {
      setAvailabilityMessage('Could not copy automatically. Select and copy the prompt from your browser settings.')
    }
  }

  async function applyResponse() {
    setAvailabilityMessage('')
    let response: unknown[]
    try {
      response = parsePlatformResponse(aiResponse)
    } catch {
      setMissingRows(filtered)
      setAvailabilityMessage(
        'I couldn’t find a restaurant results list in that text, so nothing was changed. Paste the full reply or copy a fresh prompt and try again.',
      )
      return
    }

    const usedIndices = new Set<number>()
    const updates: Array<{ place: Place; snapshot: PlatformResultSnapshot; talabatListed: boolean }> = []
    let readableRows = 0

    for (const [responseIndex, item] of response.entries()) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const flags = readPlatformFlags(record)
      if (!flags) continue
      readableRows++

      const nameValue = [
        record.restaurantName,
        record.restaurant_name,
        record.restaurant,
        record.name,
        record.placeName,
        record.businessName,
        record.nameEnglish,
        record.nameArabic,
        record.name_ar,
        record.restaurant_name_ar,
      ].find((value): value is string => typeof value === 'string' && Boolean(value.trim()))
      const name = nameValue?.trim() ?? ''
      const idValue = [record.placeId, record.place_id, record.googlePlaceId, record.id].find(
        (value): value is string => typeof value === 'string' && Boolean(value.trim()),
      )
      let index = idValue ? filtered.findIndex((place) => place.id === idValue) : -1
      const rowIndexValue = record.rowIndex ?? record.row_index ?? record.index
      const rowIndex =
        typeof rowIndexValue === 'number'
          ? rowIndexValue
          : typeof rowIndexValue === 'string' && rowIndexValue.trim()
            ? Number(rowIndexValue)
            : -1
      if (index < 0 && Number.isInteger(rowIndex) && rowIndex >= 0 && rowIndex < filtered.length) index = rowIndex
      if (index >= 0 && name) {
        const place = filtered[index]
        const normalized = normalizeRestaurantName(name)
        const names = [place.name_en, place.name_ar, [place.name_en, place.name_ar].filter(Boolean).join(' | ')].filter(
          (value): value is string => Boolean(value),
        )
        if (!names.some((value) => normalizeRestaurantName(value) === normalized)) index = -1
      }
      if (index < 0 && name) {
        const normalized = normalizeRestaurantName(name)
        index = filtered.findIndex((place, candidateIdx) => {
          if (usedIndices.has(candidateIdx)) return false
          return [place.name_en, place.name_ar, [place.name_en, place.name_ar].filter(Boolean).join(' | ')].some(
            (value) => value && normalizeRestaurantName(value) === normalized,
          )
        })
      }
      if (index < 0 && !name && !idValue && rowIndexValue === undefined && response.length === filtered.length) {
        index = responseIndex
      }
      if (index < 0 || usedIndices.has(index)) continue

      const place = filtered[index]
      const talabatListed = flags.deliveryPlatforms.talabat
      usedIndices.add(index)
      updates.push({
        place,
        talabatListed,
        snapshot: {
          rowIndex: index,
          placeId: place.id,
          restaurantName: name || place.name_en || place.name_ar || place.id,
          deliveryPlatforms: { talabat: talabatListed, snoonu: false, rafeek: false, keeta: false },
          discountPlatforms: { urban_point: false, mybook: false, entertainer: false },
        },
      })
    }

    const unfilled = filtered.filter((_, index) => !usedIndices.has(index))
    setMissingRows(unfilled)
    if (updates.length === 0) {
      setAvailabilityMessage(
        readableRows === 0
          ? 'I found a reply, but couldn’t read Talabat availability from it, so nothing was changed.'
          : 'I couldn’t match those results to your restaurant list, so nothing was changed.',
      )
      return
    }

    setApplying(true)
    try {
      await Promise.all(
        updates.map(({ place, talabatListed }) =>
          updatePlaceFields(place.id, {
            talabat_listed: talabatListed,
            delivery_platforms: talabatListed ? ['Talabat'] : [],
            scrape_status: talabatListed ? 'matched_talabat' : 'matched_no_talabat',
          }),
        ),
      )
      onPlatformsApplied(updates.map(({ snapshot }) => snapshot))
      onRefresh()
      setAvailabilityMessage(`Applied Talabat (yes/no) availability to ${updates.length} restaurants.`)
    } catch {
      setAvailabilityMessage('Some changes could not be saved. Please try again.')
    } finally {
      setApplying(false)
    }
  }

  return (
    <StepCard step={4} title="Review & export">
      <div className="flex flex-col gap-2 md:flex-row">
        <label htmlFor="table-search" className="sr-only">Search places</label>
        <input
          id="table-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search name, cuisine, area, phone, status…"
          className={`${inputClass} md:flex-1`}
        />
        <div className="flex flex-wrap gap-2">
          <ActionButton tone="primary" onClick={() => handleExport('csv')} disabled={!filtered.length}>
            Export CSV
          </ActionButton>
          <ActionButton tone="primary" onClick={() => handleExport('json')} disabled={!filtered.length}>
            Export JSON
          </ActionButton>
          <ActionButton onClick={onRefresh}>Refresh</ActionButton>
        </div>
      </div>

      {exportMessage && (
        <p role="status" aria-live="polite" className="text-xs font-medium text-sky-300">
          {exportMessage}
        </p>
      )}

      <div className="flex flex-wrap gap-2 text-xs" data-testid="qa-match-counts">
        <span className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-200">
          Total: {matchCounts.total.toLocaleString()}
        </span>
        <span className="rounded-md border border-green-500/40 bg-green-500/10 px-2.5 py-1 text-green-300">
          matched_talabat: {matchCounts.matched_talabat.toLocaleString()}
        </span>
        <span className="rounded-md border border-slate-600 bg-slate-800 px-2.5 py-1 text-slate-200">
          matched_no_talabat: {matchCounts.matched_no_talabat.toLocaleString()}
        </span>
        <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-amber-300">
          partial: {matchCounts.partial.toLocaleString()}
        </span>
        <span className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-400">
          no_match: {matchCounts.no_match.toLocaleString()}
        </span>
        <span className="rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-red-300">
          failed: {matchCounts.failed.toLocaleString()}
        </span>
      </div>

      <section
        className="flex flex-col gap-3 rounded-xl border border-slate-700/70 bg-slate-950/60 p-4"
        aria-labelledby="serper-enrich-title"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 id="serper-enrich-title" className="text-sm font-semibold text-slate-100">
              AI Talabat Check (Serper + Gemini)
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Freshly searches Google via Serper for each restaurant and classifies <strong>Talabat: Yes / No</strong> with verified URLs.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ActionButton
              tone="success"
              onClick={() => void enrichTalabatWithSerper(true)}
              disabled={enriching || !visible.length}
            >
              {enriching ? 'Checking Talabat…' : `Enrich ${visible.length} visible rows`}
            </ActionButton>
          </div>
        </div>
        {enrichProgress && (
          <p role="status" aria-live="polite" className="text-xs text-sky-300">
            {enrichProgress}
          </p>
        )}
        {enrichError && (
          <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {enrichError}
          </p>
        )}
      </section>

      <details className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-4">
        <summary className="cursor-pointer text-sm font-semibold text-slate-200">
          Manual Talabat verification prompt (copy / paste)
        </summary>
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <ActionButton onClick={() => void copyPrompt()} disabled={!filtered.length}>
              Copy verification prompt
            </ActionButton>
            {missingRows.length > 0 && (
              <ActionButton onClick={() => void copyPrompt(true)}>
                Copy prompt for remaining rows ({missingRows.length})
              </ActionButton>
            )}
          </div>
          <label htmlFor="platform-ai-response" className="text-xs font-medium text-slate-300">
            Paste JSON response
          </label>
          <textarea
            id="platform-ai-response"
            rows={4}
            value={aiResponse}
            onChange={(event) => setAiResponse(event.target.value)}
            placeholder="Paste the JSON response here…"
            className={`${inputClass} resize-y font-mono text-xs`}
          />
          <div className="flex flex-wrap items-center gap-3">
            <ActionButton
              tone="success"
              onClick={() => void applyResponse()}
              disabled={!aiResponse.trim() || applying || !filtered.length}
            >
              {applying ? 'Applying…' : 'Apply Talabat results'}
            </ActionButton>
            {availabilityMessage && (
              <p role="status" aria-live="polite" className="text-sm text-slate-300">
                {availabilityMessage}
              </p>
            )}
          </div>
        </div>
      </details>

      <div className="max-h-96 overflow-auto rounded-lg border border-slate-700/60">
        <table className="w-full min-w-[880px] text-left text-xs">
          <thead className="sticky top-0 z-10 bg-slate-800 text-slate-300">
            <tr>
              {[
                '#',
                'Name (EN)',
                'Name (AR)',
                'Cuisine',
                'Area',
                'Phone',
                'Rating',
                'Talabat (Yes/No)',
                'Scrape status',
                'Complete',
                'Coords',
              ].map((heading) => (
                <th key={heading} scope="col" className="whitespace-nowrap px-2.5 py-2 font-medium">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {visible.length === 0 ? (
              <tr>
                <td colSpan={11} className="px-3 py-8 text-center text-slate-500">
                  {places.length === 0
                    ? 'No places yet. Import Outscraper JSONL, load the 6-row fixture, or run a collection.'
                    : 'No places match your search.'}
                </td>
              </tr>
            ) : (
              visible.map((place, idx) => (
                <Row
                  key={place.id}
                  place={place}
                  displayIndex={place.rowIndex ?? idx}
                  onRefresh={onRefresh}
                  needsPlatformInfo={missingIds.has(place.id)}
                />
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-400">
        {filtered.length.toLocaleString()} rows
        {filtered.length !== places.length && ` (of ${places.length.toLocaleString()})`}
        {filtered.length > MAX_ROWS && ` · showing first ${MAX_ROWS}; exports include all matching rows`}
      </p>
    </StepCard>
  )
}

function Row({
  place,
  displayIndex,
  onRefresh,
  needsPlatformInfo,
}: {
  place: Place
  displayIndex: number
  onRefresh: () => void
  needsPlatformInfo: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [talabatListed, setTalabatListed] = useState(isTalabatListed(place))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  const pct = place._completeness ?? 0

  useEffect(() => {
    setTalabatListed(isTalabatListed(place))
  }, [place])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (expanded && !dialog.open) dialog.showModal()
    if (!expanded && dialog.open) dialog.close()
  }, [expanded])

  const editId = `platform-editor-${encodeURIComponent(place.id)}`

  async function setTalabat(next: boolean) {
    setSaving(true)
    setSaveError('')
    try {
      const nextStatus: OutscraperScrapeStatus = next
        ? 'matched_talabat'
        : place.scrape_status === 'failed' || place.scrape_status === 'no_match' || place.scrape_status === 'partial'
          ? place.scrape_status
          : 'matched_no_talabat'

      await updatePlaceFields(place.id, {
        talabat_listed: next,
        delivery_platforms: next ? ['Talabat'] : [],
        scrape_status: nextStatus,
      })
      setTalabatListed(next)
      onRefresh()
    } catch {
      setSaveError('Could not save this change. Try again.')
    } finally {
      setSaving(false)
    }
  }

  const barColor = pct >= 80 ? 'bg-green-500' : pct >= 50 ? 'bg-amber-500' : 'bg-red-500'
  const scrapeStatus: OutscraperScrapeStatus =
    place.scrape_status ?? (talabatListed ? 'matched_talabat' : 'matched_no_talabat')

  return (
    <>
      <tr className={`text-slate-200 hover:bg-slate-800/50 ${needsPlatformInfo ? 'bg-amber-950/30' : ''}`}>
        <td className="whitespace-nowrap px-2.5 py-2 font-mono text-slate-400">{displayIndex}</td>
        <td className="px-2.5 py-2 font-medium">
          {place.google_maps_url ? (
            <a href={place.google_maps_url} target="_blank" rel="noreferrer" className="hover:text-sky-400 hover:underline">
              {place.name_en ?? place.restaurantName ?? '—'}
            </a>
          ) : (
            place.name_en ?? place.restaurantName ?? '—'
          )}
        </td>
        <td className="px-2.5 py-2" dir="rtl" lang="ar">
          {place.name_ar ?? '—'}
        </td>
        <td className="px-2.5 py-2 text-slate-300">{place.primary_type_display ?? place.primary_type ?? '—'}</td>
        <td className="px-2.5 py-2 text-slate-300">{place.addr_area ?? place._geo_area ?? '—'}</td>
        <td className="whitespace-nowrap px-2.5 py-2 font-mono text-slate-300">{place.phone ?? '—'}</td>
        <td className="whitespace-nowrap px-2.5 py-2 font-mono text-slate-300">
          {typeof place.rating === 'number' ? `${place.rating.toFixed(1)} (${place.user_rating_count ?? 0})` : '—'}
        </td>
        <td className="min-w-28 px-2.5 py-2">
          <div className="flex flex-col items-start gap-1">
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${
                talabatListed
                  ? 'border-green-500/40 bg-green-500/10 text-green-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
            >
              Talabat: {talabatListed ? 'Yes' : 'No'}
            </span>
            {place.talabat_source_url && (
              <a
                href={place.talabat_source_url}
                target="_blank"
                rel="noreferrer"
                className="max-w-32 truncate text-xs text-sky-400 hover:underline"
              >
                Talabat link
              </a>
            )}
            <button
              type="button"
              className="min-h-8 rounded-md text-xs font-medium text-sky-300 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
              aria-expanded={expanded}
              aria-controls={editId}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? 'Close editor' : 'Edit Talabat'}
            </button>
          </div>
        </td>
        <td className="whitespace-nowrap px-2.5 py-2">
          <span
            className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[11px] ${STATUS_BADGES[scrapeStatus]}`}
            title={place.scrape_error || place.talabat_enrichment_reason || scrapeStatus}
          >
            {scrapeStatus}
          </span>
        </td>
        <td className="px-2.5 py-2">
          <div
            className="flex items-center gap-1.5"
            title={place._incomplete?.length ? `Missing: ${place._incomplete.join(', ')}` : 'Complete'}
          >
            <div
              className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-700"
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${place.name_en ?? place.id} completeness`}
            >
              <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="font-mono tabular-nums text-slate-300">{pct}%</span>
          </div>
        </td>
        <td className="whitespace-nowrap px-2.5 py-2 font-mono text-slate-400">
          {typeof place.lat === 'number' && typeof place.lng === 'number'
            ? `${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}`
            : '—'}
        </td>
      </tr>
      {typeof document !== 'undefined' &&
        createPortal(
          <dialog
            ref={dialogRef}
            id={editId}
            aria-labelledby={`${editId}-title`}
            onClose={() => setExpanded(false)}
            className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-4 text-slate-100 shadow-xl backdrop:bg-black/70"
          >
            <div className="mb-4 flex items-start justify-between gap-3">
              <h2 id={`${editId}-title`} className="text-base font-semibold">
                Talabat availability for {place.name_en ?? place.restaurantName ?? 'this restaurant'}
              </h2>
              <button
                type="button"
                className="min-h-11 shrink-0 rounded-md px-3 text-sm text-slate-300 hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                onClick={() => setExpanded(false)}
              >
                Close
              </button>
            </div>
            <div className="flex flex-col gap-4">
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-xs font-medium text-slate-400">
                  Delivery platforms (Talabat Yes / No)
                </legend>
                <div className="flex gap-2">
                  <button
                    type="button"
                    aria-pressed={talabatListed}
                    disabled={saving}
                    onClick={() => void setTalabat(true)}
                    className={`min-h-11 rounded-md border px-4 text-sm font-medium ${
                      talabatListed
                        ? 'border-green-500 bg-green-500/20 text-green-300'
                        : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Talabat: Yes
                  </button>
                  <button
                    type="button"
                    aria-pressed={!talabatListed}
                    disabled={saving}
                    onClick={() => void setTalabat(false)}
                    className={`min-h-11 rounded-md border px-4 text-sm font-medium ${
                      !talabatListed
                        ? 'border-sky-400 bg-sky-400/20 text-sky-300'
                        : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Talabat: No
                  </button>
                </div>
              </fieldset>
              {saveError && (
                <p role="alert" className="text-sm text-red-300">
                  {saveError}
                </p>
              )}
            </div>
          </dialog>,
          document.body,
        )}
    </>
  )
}
