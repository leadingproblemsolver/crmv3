import { promises as fs } from 'node:fs'
import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import { toCanonicalJsonPayload, toCsv } from '@/lib/export'
import type { RawOutscraperRow } from '@/lib/outscraper-normalize'
import { buildQatarSearchMatrix, type SearchQueryTask } from '@/lib/qatar-queries'
import {
  buildBatchAuditReport,
  evaluateRestaurantCandidate,
  serperPlaceToRawRow,
} from '@/lib/restaurant-criteria'
import type { Place, PlaceUpdate } from '@/lib/types'

const SERPER_MAPS_URL = 'https://google.serper.dev/maps'
const SERPER_PLACES_URL = 'https://google.serper.dev/places'
const OUTPUT_DIR = 'output'
const RAW_JSONL_FILE = 'raw_outscraper.jsonl'
const CANONICAL_JSON_FILE = 'qatar-restaurants-1000.json'
const CANONICAL_CSV_FILE = 'qatar-restaurants-1000.csv'
const AUDIT_JSON_FILE = 'qatar-restaurants-1000.audit.json'

interface GenerateBatchBody {
  targetCount?: number
  customQueries?: string[]
  maxPagesPerQuery?: number
  concurrency?: number
  resetOutput?: boolean
  includeSampleRows?: number
}

interface SerperMapsResponse {
  places?: Array<Record<string, unknown>>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function fetchSerperMapsPage(
  apiKey: string,
  task: SearchQueryTask,
  page: number,
  usePlacesFallback = false,
): Promise<Array<Record<string, unknown>>> {
  const endpoint = usePlacesFallback ? SERPER_PLACES_URL : SERPER_MAPS_URL
  const payload: Record<string, unknown> = {
    q: task.query,
    gl: 'qa',
    hl: 'en',
  }
  if (page > 1) payload.page = page
  if (!usePlacesFallback && task.ll) payload.ll = task.ll

  let lastError: Error | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'X-API-KEY': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
        cache: 'no-store',
      })

      if (response.status === 429 || response.status >= 500) {
        await sleep(500 * 2 ** attempt)
        continue
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`Serper error (${response.status}): ${text.slice(0, 200)}`)
      }

      const data = (await response.json()) as SerperMapsResponse
      return Array.isArray(data.places) ? data.places : []
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
      if (attempt < 2) await sleep(350 * (attempt + 1))
    }
  }

  throw lastError ?? new Error('Serper request failed')
}

export async function GET(req: NextRequest) {
  const downloadType = req.nextUrl.searchParams.get('download')
  const outputDir = path.resolve(process.cwd(), OUTPUT_DIR)

  if (!downloadType) {
    try {
      const auditPath = path.join(outputDir, AUDIT_JSON_FILE)
      const rawAudit = await fs.readFile(auditPath, 'utf-8')
      return NextResponse.json({ exists: true, audit: JSON.parse(rawAudit) })
    } catch {
      return NextResponse.json({ exists: false, audit: null })
    }
  }

  const fileMap: Record<string, { filePath: string; contentType: string; filename: string }> = {
    json: {
      filePath: path.join(outputDir, CANONICAL_JSON_FILE),
      contentType: 'application/json; charset=utf-8',
      filename: CANONICAL_JSON_FILE,
    },
    csv: {
      filePath: path.join(outputDir, CANONICAL_CSV_FILE),
      contentType: 'text/csv; charset=utf-8',
      filename: CANONICAL_CSV_FILE,
    },
    audit: {
      filePath: path.join(outputDir, AUDIT_JSON_FILE),
      contentType: 'application/json; charset=utf-8',
      filename: AUDIT_JSON_FILE,
    },
    jsonl: {
      filePath: path.resolve(process.cwd(), RAW_JSONL_FILE),
      contentType: 'application/x-ndjson; charset=utf-8',
      filename: RAW_JSONL_FILE,
    },
  }

  const target = fileMap[downloadType]
  if (!target) {
    return NextResponse.json({ error: 'Invalid download format. Use json, csv, jsonl, or audit.' }, { status: 400 })
  }

  try {
    const content = await fs.readFile(target.filePath, 'utf-8')
    return new NextResponse(content, {
      status: 200,
      headers: {
        'Content-Type': target.contentType,
        'Content-Disposition': `attachment; filename="${target.filename}"`,
      },
    })
  } catch {
    return NextResponse.json({ error: `Output file ${target.filename} has not been generated yet.` }, { status: 404 })
  }
}

export async function POST(req: NextRequest) {
  const serperKey = process.env.SERPER_API_KEY
  if (!serperKey) {
    return NextResponse.json(
      { error: 'Serper API is not configured. Add SERPER_API_KEY in Settings > Secrets.' },
      { status: 503 },
    )
  }

  const startedAt = Date.now()

  try {
    const body = (await req.json().catch(() => ({}))) as GenerateBatchBody
    const targetCount = Math.min(Math.max(1, Number(body.targetCount) || 1000), 2000)
    const maxPagesPerQuery = Math.min(Math.max(1, Number(body.maxPagesPerQuery) || 2), 3)
    const concurrency = Math.min(Math.max(1, Number(body.concurrency) || 8), 12)
    const resetOutput = body.resetOutput !== false

    const tasks = buildQatarSearchMatrix(body.customQueries)
    const jsonlPath = path.resolve(process.cwd(), RAW_JSONL_FILE)
    const outputDir = path.resolve(process.cwd(), OUTPUT_DIR)
    await fs.mkdir(outputDir, { recursive: true })

    if (resetOutput) {
      await fs.writeFile(jsonlPath, '', 'utf-8')
    }

    const seenKeys = new Set<string>()
    const acceptedPlaces: Place[] = []
    const acceptedRawRows: RawOutscraperRow[] = []
    const rawKeysObserved = new Set<string>()
    const rejectionBreakdown: Record<string, number> = {}
    let duplicatesRemoved = 0
    let rejectedCount = 0
    let rawFetched = 0
    let apiCalls = 0
    let cursor = 0
    let flushedCount = 0
    let flushPromise: Promise<void> = Promise.resolve()
    let lastErrorMessage = ''

    function scheduleFlush() {
      flushPromise = flushPromise.then(async () => {
        if (flushedCount >= acceptedRawRows.length) return
        const slice = acceptedRawRows.slice(flushedCount)
        flushedCount += slice.length
        await fs.appendFile(jsonlPath, slice.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8')
      })
      return flushPromise
    }

    const nowIso = new Date().toISOString()

    async function worker() {
      while (acceptedPlaces.length < targetCount) {
        const taskIdx = cursor++
        if (taskIdx >= tasks.length) break
        const task = tasks[taskIdx]

        for (let page = 1; page <= maxPagesPerQuery; page++) {
          if (acceptedPlaces.length >= targetCount) break

          let items: Array<Record<string, unknown>> = []
          try {
            apiCalls++
            items = await fetchSerperMapsPage(serperKey!, task, page, false)
            if (items.length === 0 && page === 1) {
              apiCalls++
              items = await fetchSerperMapsPage(serperKey!, { ...task, ll: undefined }, page, true)
            }
          } catch (err) {
            lastErrorMessage = err instanceof Error ? err.message : String(err)
            break
          }

          if (items.length === 0) break
          rawFetched += items.length

          for (const item of items) {
            for (const key of Object.keys(item)) rawKeysObserved.add(key)
            if (acceptedPlaces.length >= targetCount) break
            const provisionalIndex = acceptedPlaces.length
            const rawRow: RawOutscraperRow = serperPlaceToRawRow(item, task, provisionalIndex)
            const evaluation = evaluateRestaurantCandidate(rawRow, provisionalIndex, 'serper_maps')

            if (!evaluation.accepted) {
              rejectedCount++
              const reason = evaluation.reason || 'unknown'
              rejectionBreakdown[reason] = (rejectionBreakdown[reason] ?? 0) + 1
              continue
            }

            if (evaluation.dedupKeys.some((k) => seenKeys.has(k))) {
              duplicatesRemoved++
              continue
            }

            const finalIndex = acceptedPlaces.length
            if (finalIndex >= targetCount) break

            for (const key of evaluation.dedupKeys) {
              seenKeys.add(key)
            }

            rawRow.rowIndex = finalIndex
            const placeRecord: Place = {
              ...(evaluation.place as PlaceUpdate),
              rowIndex: finalIndex,
              _mask_version: 0,
              updated_at: nowIso,
            }

            acceptedPlaces.push(placeRecord)
            acceptedRawRows.push(rawRow)
          }

          if (acceptedRawRows.length - flushedCount >= 40) {
            await scheduleFlush()
          }

          if (items.length < 18) break
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()))
    await scheduleFlush()

    const canonicalPayload = toCanonicalJsonPayload(acceptedPlaces)
    const csvContent = toCsv(acceptedPlaces)
    const audit = buildBatchAuditReport(acceptedPlaces, {
      targetCount,
      duplicatesRemoved,
      rejectedCount,
      rejectionBreakdown,
    })

    const jsonPath = path.join(outputDir, CANONICAL_JSON_FILE)
    const csvPath = path.join(outputDir, CANONICAL_CSV_FILE)
    const auditPath = path.join(outputDir, AUDIT_JSON_FILE)

    const fullAudit = {
      ...audit,
      provider: 'serper_maps',
      apiCalls,
      rawFetched,
      rawKeysObserved: [...rawKeysObserved].sort(),
      durationMs: Date.now() - startedAt,
      generatedAt: nowIso,
      files: {
        jsonl: RAW_JSONL_FILE,
        json: `${OUTPUT_DIR}/${CANONICAL_JSON_FILE}`,
        csv: `${OUTPUT_DIR}/${CANONICAL_CSV_FILE}`,
      },
    }

    await Promise.all([
      fs.writeFile(jsonPath, JSON.stringify(canonicalPayload, null, 2), 'utf-8'),
      fs.writeFile(csvPath, '\uFEFF' + csvContent, 'utf-8'),
      fs.writeFile(auditPath, JSON.stringify(fullAudit, null, 2), 'utf-8'),
    ])

    const sampleSize = Math.min(acceptedPlaces.length, Math.max(0, Number(body.includeSampleRows) || 0))

    return NextResponse.json({
      success: acceptedPlaces.length > 0,
      warning:
        acceptedPlaces.length < targetCount
          ? `Reached ${acceptedPlaces.length}/${targetCount} unique qualifying restaurants.${lastErrorMessage ? ` Last API note: ${lastErrorMessage}` : ''}`
          : undefined,
      audit: fullAudit,
      downloads: {
        json: '/api/generate-batch?download=json',
        csv: '/api/generate-batch?download=csv',
        jsonl: '/api/generate-batch?download=jsonl',
        audit: '/api/generate-batch?download=audit',
      },
      places: sampleSize > 0 ? acceptedPlaces.slice(0, sampleSize) : acceptedPlaces,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Batch generation failed.' },
      { status: 500 },
    )
  }
}
