'use client'

import { useState } from 'react'
import { ActionButton, inputClass } from './action-button'
import { Callout, StepCard } from './step-card'
import { normalizeOutscraper, summarizeOutscraperStatuses, type OutscraperMatchCounts, type RawOutscraperRow } from '@/lib/outscraper-normalize'
import type { BatchAuditReport } from '@/lib/restaurant-criteria'
import type { DeliveryCountry, PlaceUpdate } from '@/lib/types'

interface DeliveryPlatformsProps {
  country: DeliveryCountry
  onCountryChange: (country: DeliveryCountry) => void
  onImportTalabat: (places: PlaceUpdate[]) => Promise<void>
}

const DEFAULT_OUTSCRAPER_QUERIES = [
  'restaurants in Doha, Qatar',
  'restaurants in West Bay Doha, Qatar',
  'restaurants in The Pearl Qatar',
  'restaurants in Lusail, Qatar',
  'restaurants in Al Sadd Doha, Qatar',
  'restaurants in Souq Waqif Doha, Qatar',
  'restaurants in Al Wakrah, Qatar',
  'restaurants in Al Rayyan, Qatar',
].join('\n')

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isNormalizedPlace(value: unknown): value is PlaceUpdate {
  return isRecord(value) && typeof value.id === 'string' && ('_mask_version' in value || 'name_en' in value)
}

export function DeliveryPlatforms({ onImportTalabat }: DeliveryPlatformsProps) {
  const [importing, setImporting] = useState(false)
  const [importMessage, setImportMessage] = useState('')
  const [importCounts, setImportCounts] = useState<OutscraperMatchCounts | null>(null)
  const [queriesText, setQueriesText] = useState(DEFAULT_OUTSCRAPER_QUERIES)
  const [batchLimit, setBatchLimit] = useState<number>(1000)
  const [runningOutscraper, setRunningOutscraper] = useState(false)
  const [runningSerperBatch, setRunningSerperBatch] = useState(false)
  const [outscraperError, setOutscraperError] = useState('')
  const [serperAudit, setSerperAudit] = useState<BatchAuditReport | null>(null)
  const [serperDownloads, setSerperDownloads] = useState<{ json: string; csv: string; jsonl: string } | null>(null)

  async function syncFromImportRoute(useFixtures = false) {
    setImportMessage('')
    setOutscraperError('')
    setImporting(true)
    try {
      const response = await fetch(useFixtures ? '/api/import?fixtures=1' : '/api/import', {
        headers: { accept: 'application/json' },
      })
      const result = (await response.json()) as {
        error?: string
        fileExists?: boolean
        sourceFile?: string
        places?: PlaceUpdate[]
        counts?: OutscraperMatchCounts
      }
      if (!response.ok) {
        throw new Error(result.error || `Import failed (${response.status}).`)
      }
      if (!result.fileExists) {
        setImportMessage('No raw_outscraper.jsonl file found yet. Generate a 1,000-restaurant batch or upload a JSONL/JSON file.')
        setImportCounts(null)
        return
      }
      const places = result.places ?? []
      if (!places.length) {
        setImportMessage(`${result.sourceFile ?? 'raw_outscraper.jsonl'} is empty.`)
        setImportCounts(result.counts ?? null)
        return
      }
      await onImportTalabat(places)
      setImportCounts(result.counts ?? summarizeOutscraperStatuses(places))
      setImportMessage(
        `Synced ${places.length.toLocaleString()} rows from ${result.sourceFile ?? 'raw_outscraper.jsonl'} into browser storage in file order.`,
      )
    } catch (cause) {
      setImportMessage(cause instanceof Error ? cause.message : 'Could not sync raw_outscraper.jsonl.')
    } finally {
      setImporting(false)
    }
  }

  async function importFile(file?: File) {
    setImportMessage('')
    setOutscraperError('')
    if (!file) return
    setImporting(true)
    try {
      const text = await file.text()
      const trimmed = text.trim()
      let places: PlaceUpdate[] = []

      if (!trimmed) {
        throw new Error('The selected file is empty.')
      }

      if (trimmed.startsWith('{') && trimmed.includes('\n')) {
        const response = await fetch('/api/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonl: trimmed }),
        })
        const result = (await response.json()) as {
          error?: string
          places?: PlaceUpdate[]
          counts?: OutscraperMatchCounts
        }
        if (!response.ok) throw new Error(result.error || 'Failed to parse JSONL file.')
        places = result.places ?? []
        setImportCounts(result.counts ?? summarizeOutscraperStatuses(places))
      } else {
        const parsed: unknown = JSON.parse(trimmed)
        if (isRecord(parsed) && Array.isArray(parsed.places)) {
          places = parsed.places.filter(isNormalizedPlace)
        } else if (Array.isArray(parsed)) {
          const rows = parsed.filter(isRecord) as RawOutscraperRow[]
          const seen = new Set<string>()
          for (let i = 0; i < rows.length; i++) {
            const raw = rows[i]
            const item = isNormalizedPlace(raw) && !('place_id' in raw) && !('full_address' in raw)
              ? ({ ...raw, rowIndex: typeof raw.rowIndex === 'number' ? raw.rowIndex : i } as PlaceUpdate)
              : normalizeOutscraper(raw, i).place
            if (seen.has(item.id)) continue
            seen.add(item.id)
            places.push(item)
          }
        } else if (isRecord(parsed)) {
          places = [normalizeOutscraper(parsed, 0).place]
        }
        setImportCounts(summarizeOutscraperStatuses(places))
      }

      if (!places.length) {
        throw new Error('No valid restaurant records were found in this file.')
      }

      await onImportTalabat(places)
      setImportMessage(`Imported ${places.length.toLocaleString()} unique restaurants into this browser.`)
    } catch (cause) {
      setImportMessage(cause instanceof Error ? cause.message : 'Could not read this file.')
    } finally {
      setImporting(false)
    }
  }

  async function runSerperReliableBatch() {
    setOutscraperError('')
    setImportMessage('')
    setRunningSerperBatch(true)
    try {
      const response = await fetch('/api/generate-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetCount: batchLimit,
          maxPagesPerQuery: 2,
          concurrency: 8,
          resetOutput: true,
        }),
      })
      const result = (await response.json()) as {
        error?: string
        warning?: string
        audit?: BatchAuditReport
        downloads?: { json: string; csv: string; jsonl: string }
        places?: PlaceUpdate[]
      }
      if (!response.ok) {
        throw new Error(result.error || `Serper batch failed (${response.status}).`)
      }
      const places = result.places ?? []
      if (places.length) {
        await onImportTalabat(places)
      }
      if (result.audit) {
        setSerperAudit(result.audit)
        setImportCounts(result.audit.matchCounts)
      }
      if (result.downloads) {
        setSerperDownloads(result.downloads)
      }
      setImportMessage(
        result.warning ??
          `Generated ${places.length.toLocaleString()} unique qualifying Qatar restaurants (${result.audit?.duplicatesRemoved ?? 0} duplicates & ${result.audit?.rejectedCount ?? 0} non-qualifying filtered). Output saved to output/qatar-restaurants-1000.json & .csv.`,
      )
    } catch (cause) {
      setOutscraperError(cause instanceof Error ? cause.message : 'Reliable restaurant generation failed.')
    } finally {
      setRunningSerperBatch(false)
    }
  }

  async function runOutscraperBatch(mode: 'canary' | 'batch') {
    setOutscraperError('')
    setImportMessage('')
    const queries = queriesText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    if (!queries.length) {
      setOutscraperError('Enter at least one Qatar restaurant search query.')
      return
    }

    setRunningOutscraper(true)
    try {
      const limit = mode === 'canary' ? 20 : batchLimit
      const response = await fetch('/api/outscraper', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          queries,
          limit,
          chunkSize: 250,
          mode,
          appendToJsonl: true,
        }),
      })
      const result = (await response.json()) as {
        error?: string
        places?: PlaceUpdate[]
        counts?: OutscraperMatchCounts
      }
      if (!response.ok) {
        throw new Error(result.error || `Outscraper request failed (${response.status}).`)
      }
      const places = result.places ?? []
      if (places.length) {
        await onImportTalabat(places)
      }
      setImportCounts(result.counts ?? summarizeOutscraperStatuses(places))
      setImportMessage(
        `Outscraper ${mode} complete: ${places.length.toLocaleString()} fresh unique restaurants appended to raw_outscraper.jsonl and saved to IndexedDB.`,
      )
    } catch (cause) {
      setOutscraperError(cause instanceof Error ? cause.message : 'Outscraper batch failed.')
    } finally {
      setRunningOutscraper(false)
    }
  }

  const busy = importing || runningOutscraper || runningSerperBatch

  return (
    <StepCard title="Qatar Restaurant Batch Generator & Pipeline">
      <Callout tone="sky">
        Generates <strong>1,000 unique qualifying Qatar restaurants</strong> on demand via Serper Google Maps (filtered for valid F&amp;B categories, Qatar coordinates, and profile completeness), writes canonical JSON/CSV/JSONL output files, and prepares rows for Talabat extrapolation.
      </Callout>

      <div className="flex flex-col gap-3 rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-100">Reliable Qatar 1,000-Restaurant Generator (Serper Maps)</h3>
            <p className="mt-1 text-xs leading-5 text-slate-300">
              Sweeps 40 Qatar districts &times; 30 F&amp;B categories with multi-key deduplication, Qatar bounds enforcement, and zero failed/non-food rows.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="serper-batch-limit" className="text-xs text-slate-300">Target count</label>
            <select
              id="serper-batch-limit"
              value={batchLimit}
              onChange={(e) => setBatchLimit(Number(e.target.value))}
              disabled={busy}
              className={`${inputClass} w-auto py-1.5 text-xs`}
            >
              <option value={250}>250</option>
              <option value={500}>500</option>
              <option value={1000}>1,000</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <ActionButton
            tone="success"
            onClick={() => void runSerperReliableBatch()}
            disabled={busy}
          >
            {runningSerperBatch ? 'Generating 1,000 Restaurants…' : `Generate ${batchLimit.toLocaleString()} Restaurants (Serper)`}
          </ActionButton>
          {serperDownloads && (
            <>
              <a
                href={serperDownloads.json}
                download="qatar-restaurants-1000.json"
                className="inline-flex min-h-11 items-center justify-center rounded-md border border-sky-500/40 bg-sky-500/15 px-4 text-sm font-medium text-sky-200 hover:bg-sky-500/25"
              >
                Download Output JSON
              </a>
              <a
                href={serperDownloads.csv}
                download="qatar-restaurants-1000.csv"
                className="inline-flex min-h-11 items-center justify-center rounded-md border border-sky-500/40 bg-sky-500/15 px-4 text-sm font-medium text-sky-200 hover:bg-sky-500/25"
              >
                Download Output CSV
              </a>
            </>
          )}
        </div>

        {serperAudit && (
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 lg:grid-cols-6" data-testid="serper-audit-summary">
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-2">
              <div className="text-slate-400">Unique Generated</div>
              <div className="font-mono text-sm font-semibold text-emerald-300">{serperAudit.generatedCount.toLocaleString()} / {serperAudit.targetCount.toLocaleString()}</div>
            </div>
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-2">
              <div className="text-slate-400">Qatar Bounds</div>
              <div className="font-mono text-sm font-semibold text-slate-100">{serperAudit.coverage.withQatarBounds.toLocaleString()}</div>
            </div>
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-2">
              <div className="text-slate-400">With Phone</div>
              <div className="font-mono text-sm font-semibold text-slate-100">{serperAudit.coverage.withPhone.toLocaleString()}</div>
            </div>
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-2">
              <div className="text-slate-400">With Rating</div>
              <div className="font-mono text-sm font-semibold text-slate-100">{serperAudit.coverage.withRating.toLocaleString()}</div>
            </div>
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-2">
              <div className="text-slate-400">With Hours</div>
              <div className="font-mono text-sm font-semibold text-slate-100">{serperAudit.coverage.withHours.toLocaleString()}</div>
            </div>
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-2">
              <div className="text-slate-400">Dups / Rejected</div>
              <div className="font-mono text-sm font-semibold text-amber-300">{serperAudit.duplicatesRemoved} / {serperAudit.rejectedCount}</div>
            </div>
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-3 rounded-lg border border-slate-700/60 bg-slate-950/60 p-4">
          <div>
            <h3 className="text-base font-semibold text-slate-100">Import Outscraper JSONL / Canonical JSON</h3>
            <p className="mt-1 text-xs leading-5 text-slate-400">
              Reads <code>raw_outscraper.jsonl</code> line-by-line via <code>/api/import</code>, classifies <code>scrape_status</code>, and persists rows into IndexedDB in file order.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <ActionButton
              tone="primary"
              onClick={() => void syncFromImportRoute(false)}
              disabled={busy}
            >
              {importing ? 'Importing…' : 'Sync raw_outscraper.jsonl'}
            </ActionButton>
            <ActionButton
              onClick={() => void syncFromImportRoute(true)}
              disabled={busy}
            >
              Load 6-Row QA Fixture
            </ActionButton>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="talabat-json" className="text-xs font-medium text-slate-300">
              Upload Outscraper (.jsonl / .json) or Talabat area JSON
            </label>
            <input
              id="talabat-json"
              type="file"
              accept="application/json,.json,.jsonl"
              disabled={busy}
              onChange={(event) => {
                void importFile(event.target.files?.[0])
                event.currentTarget.value = ''
              }}
              className="min-h-11 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 file:mr-3 file:min-h-8 file:rounded file:border-0 file:bg-slate-800 file:px-3 file:text-xs file:text-slate-100"
            />
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-lg border border-slate-700/60 bg-slate-950/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-100">Google Outscraper Batch (Optional)</h3>
              <p className="mt-1 text-xs leading-5 text-slate-400">
                Requires <code>OUTSCRAPER_API_KEY</code>. Chunked requests (250/batch) appending raw rows to <code>raw_outscraper.jsonl</code>.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="outscraper-queries" className="text-xs font-medium text-slate-300">
              Qatar search queries (one per line)
            </label>
            <textarea
              id="outscraper-queries"
              rows={3}
              value={queriesText}
              onChange={(e) => setQueriesText(e.target.value)}
              disabled={busy}
              className={`${inputClass} resize-y font-mono text-xs`}
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <ActionButton
              tone="warn"
              onClick={() => void runOutscraperBatch('canary')}
              disabled={busy}
            >
              {runningOutscraper ? 'Running…' : 'Run 20-Row Canary'}
            </ActionButton>
            <ActionButton
              onClick={() => void runOutscraperBatch('batch')}
              disabled={busy}
            >
              {runningOutscraper ? 'Running…' : `Outscraper ${batchLimit.toLocaleString()}`}
            </ActionButton>
          </div>
        </div>
      </div>

      {outscraperError && (
        <p className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert">
          {outscraperError}
        </p>
      )}
      {importMessage && (
        <p className="text-sm text-slate-300" role="status" aria-live="polite">
          {importMessage}
        </p>
      )}
      {importCounts && (
        <div className="flex flex-wrap gap-2 text-xs text-slate-300" data-testid="import-match-counts">
          <span className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1">Total: {importCounts.total}</span>
          <span className="rounded-md border border-green-500/40 bg-green-500/10 px-2.5 py-1 text-green-300">matched_talabat: {importCounts.matched_talabat}</span>
          <span className="rounded-md border border-slate-600 bg-slate-800 px-2.5 py-1 text-slate-200">matched_no_talabat: {importCounts.matched_no_talabat}</span>
          <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-amber-300">partial: {importCounts.partial}</span>
          <span className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-400">no_match: {importCounts.no_match}</span>
          <span className="rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-red-300">failed: {importCounts.failed}</span>
        </div>
      )}
    </StepCard>
  )
}
