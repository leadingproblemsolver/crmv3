import { promises as fs } from 'node:fs'
import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import {
  normalizeOutscraper,
  summarizeOutscraperStatuses,
  type RawOutscraperRow,
} from '@/lib/outscraper-normalize'
import type { PlaceUpdate } from '@/lib/types'

const OUTSCRAPER_API_URL = 'https://api.app.outscraper.com/maps/search-v3'
const DEFAULT_CHUNK_SIZE = 250
const MAX_ROWS_PER_RUN = 1000

interface OutscraperRequestBody {
  queries?: string[]
  limit?: number
  chunkSize?: number
  mode?: 'canary' | 'batch'
  appendToJsonl?: boolean
}

async function fetchOutscraperChunk(
  apiKey: string,
  queries: string[],
  limitPerQuery: number,
): Promise<RawOutscraperRow[]> {
  const url = new URL(OUTSCRAPER_API_URL)
  for (const query of queries) {
    url.searchParams.append('query', query)
  }
  url.searchParams.set('limit', String(limitPerQuery))
  url.searchParams.set('language', 'en')
  url.searchParams.set('region', 'QA')
  url.searchParams.set('async', 'false')

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'X-API-KEY': apiKey,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(60_000),
    cache: 'no-store',
  })

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '')
    throw new Error(`Outscraper API error (${response.status}): ${bodyText.slice(0, 300)}`)
  }

  const payload = (await response.json()) as { data?: unknown }
  const groups = Array.isArray(payload?.data) ? payload.data : []
  const rows: RawOutscraperRow[] = []
  for (const group of groups) {
    if (Array.isArray(group)) {
      for (const item of group) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          rows.push(item as RawOutscraperRow)
        }
      }
    } else if (group && typeof group === 'object' && !Array.isArray(group)) {
      rows.push(group as RawOutscraperRow)
    }
  }
  return rows
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.OUTSCRAPER_API_KEY
  if (!apiKey) {
    return NextResponse.json(
      { error: 'Outscraper API is not configured. Add OUTSCRAPER_API_KEY in Settings > Secrets.' },
      { status: 503 },
    )
  }

  try {
    const body = (await req.json()) as OutscraperRequestBody
    const queries = Array.isArray(body?.queries)
      ? body.queries.map((q) => String(q).trim()).filter(Boolean)
      : []

    if (!queries.length) {
      return NextResponse.json({ error: 'Provide at least one search query.' }, { status: 400 })
    }

    const mode = body.mode === 'canary' ? 'canary' : 'batch'
    const targetLimit = Math.min(
      Math.max(1, Number(body.limit) || (mode === 'canary' ? 20 : MAX_ROWS_PER_RUN)),
      MAX_ROWS_PER_RUN,
    )
    const chunkSize = Math.min(Math.max(1, Number(body.chunkSize) || DEFAULT_CHUNK_SIZE), 500)
    const perQueryLimit = Math.max(1, Math.ceil(targetLimit / queries.length))

    const seenIds = new Set<string>()
    const places: PlaceUpdate[] = []
    const jsonlPath = path.resolve(process.cwd(), 'raw_outscraper.jsonl')

    for (let offset = 0; offset < queries.length; offset += chunkSize) {
      if (places.length >= targetLimit) break
      const queryBatch = queries.slice(offset, offset + chunkSize)
      const rawRows = await fetchOutscraperChunk(apiKey, queryBatch, perQueryLimit)

      const linesToAppend: string[] = []
      for (const raw of rawRows) {
        if (places.length >= targetLimit) break
        const rowIndex = places.length
        const rawWithIndex: RawOutscraperRow = { ...raw, rowIndex }
        const normalized = normalizeOutscraper(rawWithIndex, rowIndex)
        if (seenIds.has(normalized.place.id)) continue
        seenIds.add(normalized.place.id)
        places.push(normalized.place)
        linesToAppend.push(JSON.stringify(rawWithIndex))
      }

      if (body.appendToJsonl !== false && linesToAppend.length > 0) {
        await fs.appendFile(jsonlPath, linesToAppend.join('\n') + '\n', 'utf-8')
      }
    }

    return NextResponse.json({
      success: true,
      mode,
      total: places.length,
      counts: summarizeOutscraperStatuses(places),
      places,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Outscraper batch request failed.' },
      { status: 500 },
    )
  }
}
