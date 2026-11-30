import { promises as fs } from 'node:fs'
import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import { upsertPlace } from '@/lib/db'
import {
  OUTSCRAPER_FIXTURES,
  normalizeOutscraper,
  summarizeOutscraperStatuses,
  type RawOutscraperRow,
} from '@/lib/outscraper-normalize'
import type { PlaceUpdate } from '@/lib/types'

const DEFAULT_JSONL_FILE = 'raw_outscraper.jsonl'

function resolveSafeJsonlPath(fileParam?: string | null): string {
  const filename = fileParam ? path.basename(fileParam) : DEFAULT_JSONL_FILE
  if (!filename.endsWith('.jsonl') && !filename.endsWith('.json')) {
    return path.resolve(process.cwd(), DEFAULT_JSONL_FILE)
  }
  return path.resolve(process.cwd(), filename)
}

function parseJsonlLines(content: string): RawOutscraperRow[] {
  const rows: RawOutscraperRow[] = []
  const lines = content.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      rows.push(parsed as RawOutscraperRow)
    }
  }
  return rows
}

function isAlreadyNormalizedPlace(row: Record<string, unknown>): boolean {
  return typeof row.id === 'string' && '_mask_version' in row && !('place_id' in row) && !('full_address' in row)
}

function normalizeRowsPreservingOrder(rows: RawOutscraperRow[]): PlaceUpdate[] {
  const seen = new Set<string>()
  const places: PlaceUpdate[] = []
  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i]
    const normalized = isAlreadyNormalizedPlace(raw)
      ? ({ ...(raw as PlaceUpdate), rowIndex: typeof raw.rowIndex === 'number' ? raw.rowIndex : i } as PlaceUpdate)
      : normalizeOutscraper(raw, i).place
    if (seen.has(normalized.id)) continue
    seen.add(normalized.id)
    places.push(normalized)
  }
  return places
}

async function readLocalOutscraperFile(filePath: string): Promise<{ exists: boolean; rows: RawOutscraperRow[] }> {
  try {
    const rawText = await fs.readFile(filePath, 'utf-8')
    const trimmed = rawText.trim()
    if (!trimmed) return { exists: true, rows: [] }
    if (trimmed.startsWith('[')) {
      const parsed: unknown = JSON.parse(trimmed)
      return {
        exists: true,
        rows: Array.isArray(parsed)
          ? parsed.filter((r): r is RawOutscraperRow => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
          : [],
      }
    }
    return { exists: true, rows: parseJsonlLines(rawText) }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { exists: false, rows: [] }
    }
    throw err
  }
}

export async function GET(req: NextRequest) {
  try {
    const useFixtures = req.nextUrl.searchParams.get('fixtures') === '1'
    if (useFixtures) {
      const places = normalizeRowsPreservingOrder(OUTSCRAPER_FIXTURES)
      return NextResponse.json({
        success: true,
        fileExists: true,
        sourceFile: 'fixtures',
        total: places.length,
        counts: summarizeOutscraperStatuses(places),
        places,
      })
    }

    const filePath = resolveSafeJsonlPath(req.nextUrl.searchParams.get('file'))
    const { exists, rows } = await readLocalOutscraperFile(filePath)
    if (!exists) {
      return NextResponse.json({
        success: true,
        fileExists: false,
        sourceFile: path.basename(filePath),
        total: 0,
        counts: summarizeOutscraperStatuses([]),
        places: [],
      })
    }

    const places = normalizeRowsPreservingOrder(rows)
    return NextResponse.json({
      success: true,
      fileExists: true,
      sourceFile: path.basename(filePath),
      total: places.length,
      counts: summarizeOutscraperStatuses(places),
      places,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to read Outscraper JSONL file' },
      { status: 500 },
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    let rawBody: unknown = null
    const text = await req.text()
    if (text.trim()) {
      rawBody = JSON.parse(text)
    }

    let rows: RawOutscraperRow[] = []
    let sourceFile = DEFAULT_JSONL_FILE

    if (Array.isArray(rawBody)) {
      rows = rawBody.filter((r): r is RawOutscraperRow => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
      sourceFile = 'payload'
    } else if (rawBody && typeof rawBody === 'object') {
      const bodyObj = rawBody as Record<string, unknown>
      if (bodyObj.fixtures === true) {
        rows = OUTSCRAPER_FIXTURES
        sourceFile = 'fixtures'
      } else if (typeof bodyObj.jsonl === 'string') {
        rows = parseJsonlLines(bodyObj.jsonl)
        sourceFile = 'uploaded_jsonl'
      } else {
        const filePath = resolveSafeJsonlPath(typeof bodyObj.file === 'string' ? bodyObj.file : undefined)
        const fileResult = await readLocalOutscraperFile(filePath)
        if (!fileResult.exists) {
          return NextResponse.json(
            { error: `File ${path.basename(filePath)} was not found in the workspace root.` },
            { status: 404 },
          )
        }
        rows = fileResult.rows
        sourceFile = path.basename(filePath)
      }
    } else {
      const filePath = resolveSafeJsonlPath()
      const fileResult = await readLocalOutscraperFile(filePath)
      if (!fileResult.exists) {
        return NextResponse.json(
          { error: 'raw_outscraper.jsonl was not found in the workspace root.' },
          { status: 404 },
        )
      }
      rows = fileResult.rows
    }

    const places = normalizeRowsPreservingOrder(rows)

    // IndexedDB is browser-only; persist directly when available (e.g. client/jsdom tests),
    // and always return ordered normalized places so the browser CRM syncs them into IndexedDB.
    let merged = places.length
    if (typeof indexedDB !== 'undefined') {
      merged = 0
      for (const place of places) {
        await upsertPlace(place, true)
        merged++
      }
    }

    return NextResponse.json(
      {
        success: true,
        sourceFile,
        merged,
        counts: summarizeOutscraperStatuses(places),
        places,
      },
      { status: 200 },
    )
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to import' },
      { status: 500 },
    )
  }
}