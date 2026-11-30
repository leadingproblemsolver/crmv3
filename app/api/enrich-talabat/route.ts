import { GoogleGenAI, Type } from '@google/genai'
import { NextRequest, NextResponse } from 'next/server'

interface EnrichInputPlace {
  id: string
  rowIndex?: number
  name_en?: string
  name_ar?: string
  addr_area?: string
  formatted_address?: string
}

interface SerperOrganicResult {
  title?: string
  link?: string
  snippet?: string
}

interface SerperResponse {
  organic?: SerperOrganicResult[]
}

export interface TalabatEnrichmentResult {
  id: string
  talabat: 'yes' | 'no'
  talabat_listed: boolean
  talabat_source_url: string | null
  talabat_rating: number | null
  talabat_review_count: number | null
  reason: string
}

const MAX_BATCH_SIZE = 25
const CONCURRENCY = 5

function isTalabatUrl(url: string | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      /(?:^|\.)talabat\.com$/i.test(parsed.hostname)
    )
  } catch {
    return false
  }
}

async function runSerperSearch(serperKey: string, q: string): Promise<SerperOrganicResult[]> {
  const response = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': serperKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      q,
      gl: 'qa',
      hl: 'en',
      num: 5,
    }),
    signal: AbortSignal.timeout(12_000),
    cache: 'no-store',
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Serper API error (${response.status}): ${text.slice(0, 200)}`)
  }

  const data = (await response.json()) as SerperResponse
  return Array.isArray(data.organic) ? data.organic : []
}

async function querySerper(serperKey: string, place: EnrichInputPlace): Promise<SerperOrganicResult[]> {
  const name = (place.name_en || place.name_ar || '').trim()
  const area = (place.addr_area || '').trim()
  const primaryQuery = [name, area, 'site:talabat.com/qatar'].filter(Boolean).join(' ')
  const primaryResults = await runSerperSearch(serperKey, primaryQuery)
  if (primaryResults.some((item) => isTalabatUrl(item.link))) {
    return primaryResults
  }
  const fallbackQuery = [name, 'talabat qatar'].filter(Boolean).join(' ')
  return runSerperSearch(serperKey, fallbackQuery)
}

async function classifyWithGemini(
  ai: GoogleGenAI,
  place: EnrichInputPlace,
  organic: SerperOrganicResult[],
): Promise<TalabatEnrichmentResult> {
  const talabatCandidates = organic.filter((item) => isTalabatUrl(item.link))
  if (talabatCandidates.length === 0) {
    return {
      id: place.id,
      talabat: 'no',
      talabat_listed: false,
      talabat_source_url: null,
      talabat_rating: null,
      talabat_review_count: null,
      reason: 'No talabat.com listing returned in Serper search results.',
    }
  }

  const prompt = [
    'Determine whether this Qatar restaurant is listed on Talabat based ONLY on the live Serper search results below.',
    `Restaurant English name: ${place.name_en || 'N/A'}`,
    `Restaurant Arabic name: ${place.name_ar || 'N/A'}`,
    `Area / Address: ${place.addr_area || place.formatted_address || 'Doha, Qatar'}`,
    'Search results:',
    JSON.stringify(
      talabatCandidates.map((item) => ({
        title: item.title ?? '',
        link: item.link ?? '',
        snippet: item.snippet ?? '',
      })),
      null,
      2,
    ),
    'Rules:',
    '- Return talabat = "yes" ONLY if one of the talabat.com search results clearly corresponds to this restaurant/branch in Qatar.',
    '- Copy talabat_source_url verbatim from the matching result link, or null if talabat = "no".',
    '- Extract talabat_rating and talabat_review_count ONLY if explicitly written in the snippet/title; otherwise null.',
  ].join('\n')

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      systemInstruction:
        'You verify Talabat Qatar restaurant listings strictly from provided Serper search results. Never invent URLs or ratings.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          talabat: { type: Type.STRING, enum: ['yes', 'no'] },
          talabat_source_url: { type: Type.STRING, nullable: true },
          talabat_rating: { type: Type.NUMBER, nullable: true },
          talabat_review_count: { type: Type.INTEGER, nullable: true },
          reason: { type: Type.STRING },
        },
        required: ['talabat', 'reason'],
      },
    },
  })

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    talabat?: string
    talabat_source_url?: string | null
    talabat_rating?: number | null
    talabat_review_count?: number | null
    reason?: string
  }

  const validUrl =
    parsed.talabat === 'yes' && isTalabatUrl(parsed.talabat_source_url ?? undefined)
      ? parsed.talabat_source_url!
      : parsed.talabat === 'yes'
        ? talabatCandidates[0].link!
        : null

  const isYes = parsed.talabat === 'yes' && Boolean(validUrl)

  return {
    id: place.id,
    talabat: isYes ? 'yes' : 'no',
    talabat_listed: isYes,
    talabat_source_url: isYes ? validUrl : null,
    talabat_rating: isYes && typeof parsed.talabat_rating === 'number' ? parsed.talabat_rating : null,
    talabat_review_count:
      isYes && typeof parsed.talabat_review_count === 'number' ? parsed.talabat_review_count : null,
    reason: parsed.reason || (isYes ? 'Matched Talabat Qatar listing.' : 'No matching Talabat listing.'),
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

  const geminiKey = process.env.GEMINI_API_KEY
  if (!geminiKey) {
    return NextResponse.json(
      { error: 'Gemini API is not configured. Add GEMINI_API_KEY in Settings > Secrets.' },
      { status: 503 },
    )
  }

  try {
    const body = (await req.json()) as { places?: EnrichInputPlace[] }
    const inputPlaces = Array.isArray(body?.places) ? body.places : []
    if (!inputPlaces.length) {
      return NextResponse.json({ error: 'Provide at least one restaurant row to enrich.' }, { status: 400 })
    }
    if (inputPlaces.length > MAX_BATCH_SIZE) {
      return NextResponse.json(
        { error: `Enrichment batch limit is ${MAX_BATCH_SIZE} rows per request.` },
        { status: 400 },
      )
    }

    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })

    const results: TalabatEnrichmentResult[] = new Array(inputPlaces.length)
    let cursor = 0

    async function worker() {
      while (cursor < inputPlaces.length) {
        const index = cursor++
        const place = inputPlaces[index]
        const name = (place.name_en || place.name_ar || '').trim()
        if (!name) {
          results[index] = {
            id: place.id,
            talabat: 'no',
            talabat_listed: false,
            talabat_source_url: null,
            talabat_rating: null,
            talabat_review_count: null,
            reason: 'Restaurant name is empty.',
          }
          continue
        }
        const organic = await querySerper(serperKey!, place)
        results[index] = await classifyWithGemini(ai, place, organic)
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, inputPlaces.length) }, () => worker()))

    return NextResponse.json({
      success: true,
      enriched: results.length,
      results,
    })
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Talabat AI enrichment failed.'
    const isKeyError = /API_KEY_INVALID|PERMISSION_DENIED|API key not valid/i.test(rawMsg)
    return NextResponse.json(
      {
        error: isKeyError
          ? 'Gemini API key is invalid or missing permissions. Check GEMINI_API_KEY in Settings > Secrets.'
          : rawMsg,
      },
      { status: isKeyError ? 401 : 500 },
    )
  }
}
