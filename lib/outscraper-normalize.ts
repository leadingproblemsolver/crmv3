import type { OutscraperScrapeStatus, Place, PlaceUpdate } from './types'

export type RawOutscraperRow = Record<string, unknown>

export interface OutscraperNormalizedResult {
  rowIndex: number
  place: PlaceUpdate
  scrape_status: OutscraperScrapeStatus
}

export interface OutscraperMatchCounts {
  total: number
  matched_talabat: number
  matched_no_talabat: number
  no_match: number
  partial: number
  failed: number
}

const PRICE_BANDS: Record<string, string> = {
  PRICE_LEVEL_FREE: 'Free',
  PRICE_LEVEL_INEXPENSIVE: '$',
  PRICE_LEVEL_MODERATE: '$$',
  PRICE_LEVEL_EXPENSIVE: '$$$',
  PRICE_LEVEL_VERY_EXPENSIVE: '$$$$',
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim().replace(/,/g, ''))
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['true', 'yes', '1'].includes(normalized)) return true
    if (['false', 'no', '0'].includes(normalized)) return false
  }
  return undefined
}

function firstString(row: RawOutscraperRow, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = asNonEmptyString(row[key])
    if (val !== undefined) return val
  }
  return undefined
}

function firstNumber(row: RawOutscraperRow, keys: string[]): number | undefined {
  for (const key of keys) {
    const val = asNumber(row[key])
    if (val !== undefined) return val
  }
  return undefined
}

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') {
    return value
      .split(/[\s,|;]+/)
      .map((item) => item.trim())
      .filter(Boolean)
  }
  if (Array.isArray(value)) {
    return value.flatMap(collectStrings)
  }
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(collectStrings)
  }
  return []
}

function isValidTalabatUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      /(?:^|\.)talabat\.com$/i.test(parsed.hostname)
    )
  } catch {
    return false
  }
}

export function extractTalabatUrl(row: RawOutscraperRow): string | undefined {
  const candidates = [
    ...collectStrings(row.talabat_source_url),
    ...collectStrings(row.talabat_url),
    ...collectStrings(row.talabatUrl),
    ...collectStrings(row.delivery_platforms_urls),
    ...collectStrings(row.order_links),
    ...collectStrings(row.delivery_links),
    ...collectStrings(row.links),
    ...collectStrings(row.website),
    ...collectStrings(row.site),
    ...collectStrings(row.url),
  ]

  for (const candidate of candidates) {
    if (isValidTalabatUrl(candidate)) return candidate
  }
  return undefined
}

function normalizePriceLevel(rawRange: unknown, rawLevel: unknown): {
  price_level?: string
  price_band?: string
  price_range?: string
} {
  const levelStr = asNonEmptyString(rawLevel)
  const rangeStr = asNonEmptyString(rawRange)
  if (levelStr && PRICE_BANDS[levelStr]) {
    return {
      price_level: levelStr,
      price_band: PRICE_BANDS[levelStr],
      price_range: rangeStr,
    }
  }
  const symbolSource = rangeStr ?? levelStr
  if (symbolSource && /^\$+$/.test(symbolSource)) {
    const bandMap: Record<string, string> = {
      $: 'PRICE_LEVEL_INEXPENSIVE',
      $$: 'PRICE_LEVEL_MODERATE',
      $$$: 'PRICE_LEVEL_EXPENSIVE',
      $$$$: 'PRICE_LEVEL_VERY_EXPENSIVE',
    }
    return {
      price_level: bandMap[symbolSource],
      price_band: symbolSource,
      price_range: rangeStr,
    }
  }
  return {
    price_level: levelStr,
    price_band: undefined,
    price_range: rangeStr,
  }
}

function normalizeHours(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.map(asNonEmptyString).filter((v): v is string => Boolean(v))
    return items.length ? items : undefined
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([day, hours]) => {
        const hoursStr = Array.isArray(hours) ? hours.join(', ') : asNonEmptyString(hours)
        return hoursStr ? `${day}: ${hoursStr}` : undefined
      })
      .filter((v): v is string => Boolean(v))
    return entries.length ? entries : undefined
  }
  const single = asNonEmptyString(value)
  return single ? [single] : undefined
}

function normalizeTypes(row: RawOutscraperRow): string[] | undefined {
  const raw = row.types ?? row.subtypes ?? row.categories ?? row.category
  if (Array.isArray(raw)) {
    const items = raw.map(asNonEmptyString).filter((v): v is string => Boolean(v))
    return items.length ? items : undefined
  }
  const single = asNonEmptyString(raw)
  if (!single) return undefined
  const split = single
    .split(/[,;|]/)
    .map((item) => item.trim().toLowerCase().replace(/\s+/g, '_'))
    .filter(Boolean)
  return split.length ? split : undefined
}

function slugId(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

function readAboutFlag(about: Record<string, unknown> | undefined, keys: string[]): boolean | undefined {
  if (!about) return undefined
  for (const section of Object.values(about)) {
    if (!section || typeof section !== 'object' || Array.isArray(section)) continue
    for (const [k, v] of Object.entries(section as Record<string, unknown>)) {
      if (keys.some((target) => k.toLowerCase().includes(target))) {
        const parsed = asBoolean(v)
        if (parsed !== undefined) return parsed
      }
    }
  }
  return undefined
}

function readAboutText(about: Record<string, unknown> | undefined, sectionKeywords: string[]): string | undefined {
  if (!about) return undefined
  const matched: string[] = []
  for (const [sectionName, sectionVal] of Object.entries(about)) {
    if (!sectionKeywords.some((kw) => sectionName.toLowerCase().includes(kw))) continue
    if (sectionVal && typeof sectionVal === 'object' && !Array.isArray(sectionVal)) {
      for (const [k, v] of Object.entries(sectionVal as Record<string, unknown>)) {
        if (v === true) matched.push(k.toLowerCase())
      }
    }
  }
  return matched.length ? matched.join('; ') : undefined
}

function isNonMatchStatus(status: string | undefined): boolean {
  if (!status) return false
  return /^(not_found|no_match|no_results|zero_results|none)$/i.test(status.trim())
}

function isErrorStatus(status: string | undefined): boolean {
  if (!status) return false
  return /^(error|failed|timeout)$/i.test(status.trim())
}

export function normalizeOutscraper(raw: RawOutscraperRow, fallbackRowIndex = 0): OutscraperNormalizedResult {
  const rowIndex = firstNumber(raw, ['rowIndex', 'row_index', 'index']) ?? fallbackRowIndex
  const nameEn = firstString(raw, ['name_en', 'name', 'restaurantName', 'title', 'displayName'])
  const nameAr = firstString(raw, ['name_ar', 'arabic_name', 'nameArabic'])
  const queryText = firstString(raw, ['query', 'search_query', 'keyword'])
  const restaurantName = nameEn ?? nameAr ?? queryText ?? `Row ${rowIndex + 1}`

  const rawId = firstString(raw, ['place_id', 'placeId', 'id', 'google_id', 'cid'])
  const id = rawId ?? `outscraper:${rowIndex}:${slugId(restaurantName) || 'empty'}`

  const talabatUrl = extractTalabatUrl(raw)
  const phone = firstString(raw, ['phone', 'national_phone_number'])
  const phoneIntl = firstString(raw, ['phone_intl', 'international_phone_number']) ?? (phone?.startsWith('+') ? phone : undefined)

  const rawWebsite = firstString(raw, ['website', 'site'])
  const website = rawWebsite && !isValidTalabatUrl(rawWebsite) ? rawWebsite : undefined

  const formattedAddress = firstString(raw, ['formatted_address', 'full_address', 'address'])
  const addrBuilding = firstString(raw, ['addr_building', 'building', 'street_number'])
  const addrStreet = firstString(raw, ['addr_street', 'street', 'route'])
  const addrZone = firstString(raw, ['addr_zone', 'zone', 'neighborhood'])
  const addrArea = firstString(raw, ['addr_area', 'area', 'borough', 'city'])

  const rawStatus = firstString(raw, ['business_status', 'status'])
  const businessStatus = rawStatus && !isErrorStatus(rawStatus) ? rawStatus : undefined
  const scrapeError = firstString(raw, ['error', 'error_message', 'scrape_error'])

  const lat = firstNumber(raw, ['lat', 'latitude'])
  const lng = firstNumber(raw, ['lng', 'lon', 'longitude'])
  const rating = firstNumber(raw, ['rating', 'google_rating'])
  const userRatingCount = firstNumber(raw, ['user_rating_count', 'reviews', 'reviews_count'])
  const talabatRating = firstNumber(raw, ['talabat_rating', 'talabatRating'])
  const talabatReviewCount = firstNumber(raw, ['talabat_review_count', 'talabatReviewCount'])

  const hasTalabatUrl = Boolean(talabatUrl)
  const hasPhone = Boolean(phone || phoneIntl)
  const hasWebsite = Boolean(website)
  const hasAddress = Boolean(formattedAddress || addrStreet || addrArea || addrZone)
  const hasStatus = Boolean(businessStatus)
  const hasName = Boolean(nameEn || nameAr)
  const hasRating = rating !== undefined

  let scrape_status: OutscraperScrapeStatus

  // Stage 0 Patch: `failed` ONLY fires when the row is truly empty
  // (no Talabat URL AND missing phone, website, address, and status).
  if (!hasTalabatUrl && !hasPhone && !hasWebsite && !hasAddress && !hasStatus) {
    scrape_status = 'failed'
  } else if (hasTalabatUrl) {
    scrape_status =
      hasAddress || hasPhone || hasRating || (hasStatus && !isNonMatchStatus(businessStatus))
        ? 'matched_talabat'
        : 'partial'
  } else if (isNonMatchStatus(businessStatus) || (!hasName && !rawId)) {
    scrape_status = 'no_match'
  } else if (hasName && hasAddress && (hasPhone || hasWebsite || hasRating)) {
    scrape_status = 'matched_no_talabat'
  } else if (hasName && (hasPhone || hasWebsite || hasAddress || hasStatus)) {
    scrape_status = 'partial'
  } else {
    scrape_status = 'no_match'
  }

  const about =
    raw.about && typeof raw.about === 'object' && !Array.isArray(raw.about)
      ? (raw.about as Record<string, unknown>)
      : undefined

  const { price_level, price_band, price_range } = normalizePriceLevel(
    raw.price_range ?? raw.range,
    raw.price_level,
  )

  const primaryType = firstString(raw, ['primary_type', 'type', 'category'])
  const primaryTypeDisplay = firstString(raw, ['primary_type_display', 'type', 'category'])
  const types = normalizeTypes(raw)
  const hours = normalizeHours(raw.hours ?? raw.working_hours)
  const googleMapsUrl = firstString(raw, ['google_maps_url', 'location_link', 'google_url'])

  const deliveryPlatforms = hasTalabatUrl ? ['Talabat'] : []
  const deliveryPlatformUrls = talabatUrl ? [talabatUrl] : []

  const place: PlaceUpdate = {
    id,
    rowIndex,
    restaurantName,
    name_en: nameEn,
    name_ar: nameAr,
    primary_type: primaryType?.toLowerCase().replace(/\s+/g, '_'),
    primary_type_display: primaryTypeDisplay,
    types,
    formatted_address: formattedAddress,
    addr_building: addrBuilding,
    addr_street: addrStreet,
    addr_zone: addrZone,
    addr_area: addrArea,
    lat,
    lng,
    google_maps_url: googleMapsUrl,
    phone,
    phone_intl: phoneIntl,
    website,
    rating,
    user_rating_count: userRatingCount,
    price_level,
    price_band,
    price_range,
    hours,
    business_status: businessStatus,
    outdoor_seating: asBoolean(raw.outdoor_seating) ?? readAboutFlag(about, ['outdoor seating']) ?? null,
    takeout: asBoolean(raw.takeout) ?? readAboutFlag(about, ['takeout', 'takeaway']) ?? null,
    delivery: asBoolean(raw.delivery) ?? readAboutFlag(about, ['delivery']) ?? null,
    dine_in: asBoolean(raw.dine_in) ?? readAboutFlag(about, ['dine-in', 'dine in']) ?? null,
    curbside_pickup: asBoolean(raw.curbside_pickup) ?? readAboutFlag(about, ['curbside']) ?? null,
    allows_dogs: asBoolean(raw.allows_dogs) ?? readAboutFlag(about, ['dogs']) ?? null,
    good_for_children: asBoolean(raw.good_for_children) ?? readAboutFlag(about, ['kids', 'children']) ?? null,
    good_for_groups: asBoolean(raw.good_for_groups) ?? readAboutFlag(about, ['groups']) ?? null,
    good_for_watching_sports: asBoolean(raw.good_for_watching_sports) ?? readAboutFlag(about, ['sports']) ?? null,
    menu_for_children: asBoolean(raw.menu_for_children) ?? readAboutFlag(about, ['kids menu', 'children']) ?? null,
    restroom: asBoolean(raw.restroom) ?? readAboutFlag(about, ['restroom', 'toilet']) ?? null,
    serves_beer: asBoolean(raw.serves_beer) ?? readAboutFlag(about, ['beer']) ?? null,
    serves_cocktails: asBoolean(raw.serves_cocktails) ?? readAboutFlag(about, ['cocktails']) ?? null,
    serves_coffee: asBoolean(raw.serves_coffee) ?? readAboutFlag(about, ['coffee']) ?? null,
    serves_dessert: asBoolean(raw.serves_dessert) ?? readAboutFlag(about, ['dessert']) ?? null,
    serves_vegetarian: asBoolean(raw.serves_vegetarian) ?? readAboutFlag(about, ['vegetarian']) ?? null,
    serves_wine: asBoolean(raw.serves_wine) ?? readAboutFlag(about, ['wine']) ?? null,
    parking: firstString(raw, ['parking']) ?? readAboutText(about, ['parking']),
    payment: firstString(raw, ['payment']) ?? readAboutText(about, ['payment']),
    accessibility: firstString(raw, ['accessibility']) ?? readAboutText(about, ['accessibility']),
    delivery_platforms: deliveryPlatforms,
    delivery_platforms_urls: deliveryPlatformUrls,
    talabat_listed: hasTalabatUrl,
    talabat_rating: talabatRating,
    talabat_review_count: talabatReviewCount,
    talabat_source_url: talabatUrl,
    scrape_status,
    scrape_error: scrapeError,
    source: 'outscraper',
    _mask_version: 0,
  }

  return { rowIndex, place, scrape_status }
}

export function summarizeOutscraperStatuses(
  rows: Array<Pick<Place, 'scrape_status' | 'talabat_listed' | 'delivery_platforms'>>,
): OutscraperMatchCounts {
  const counts: OutscraperMatchCounts = {
    total: rows.length,
    matched_talabat: 0,
    matched_no_talabat: 0,
    no_match: 0,
    partial: 0,
    failed: 0,
  }

  for (const row of rows) {
    const status = row.scrape_status
    if (status) {
      counts[status]++
      continue
    }
    const onTalabat = Boolean(row.talabat_listed || row.delivery_platforms?.includes('Talabat'))
    if (onTalabat) counts.matched_talabat++
    else counts.matched_no_talabat++
  }

  return counts
}

export const OUTSCRAPER_FIXTURES: RawOutscraperRow[] = [
  {
    rowIndex: 0,
    place_id: 'ChIJ_qa_fixture_1',
    name: 'Shawarma Al Sham',
    type: 'Middle Eastern restaurant',
    full_address: 'Al Sadd St, Doha, Qatar',
    area: 'Al Sadd',
    latitude: 25.2854,
    longitude: 51.5012,
    phone: '+974 4411 2233',
    website: 'https://shawarmaalsham.qa',
    rating: 4.5,
    reviews: 420,
    range: '$$',
    business_status: 'OPERATIONAL',
    talabat_source_url: 'https://www.talabat.com/qatar/shawarma-al-sham-al-sadd',
    talabat_rating: 4.4,
    talabat_review_count: 190,
  },
  {
    rowIndex: 1,
    place_id: 'ChIJ_qa_fixture_2',
    name: 'Pearl Seafood Grill',
    type: 'Seafood restaurant',
    full_address: 'Porto Arabia, The Pearl, Doha, Qatar',
    area: 'The Pearl Qatar',
    latitude: 25.3711,
    longitude: 51.5514,
    phone: '+974 4499 8877',
    rating: 4.7,
    reviews: 310,
    range: '$$$',
    business_status: 'OPERATIONAL',
  },
  {
    rowIndex: 2,
    place_id: 'ChIJ_qa_fixture_3',
    name: 'Lusail Tea Corner',
    type: 'Cafe',
    area: 'Lusail',
    business_status: 'OPERATIONAL',
  },
  {
    rowIndex: 3,
    row_index: 3,
    query: 'Unlisted Ghost Cafe Doha',
    formatted_address: 'Industrial Area, Doha, Qatar',
    business_status: 'NOT_FOUND',
  },
  {
    rowIndex: 4,
    place_id: 'ChIJ_qa_fixture_5',
    name: 'Karak Mqanes',
    name_ar: 'كرك مقانيص',
    type: 'Cafe',
    full_address: 'Souq Waqif, Doha, Qatar',
    area: 'Souq Waqif',
    phone: '+974 4432 1000',
    rating: 4.6,
    reviews: 1200,
    business_status: 'OPERATIONAL',
    order_links: ['https://www.talabat.com/qatar/karak-mqanes'],
  },
  // 6th fixture row: truly empty (no Talabat URL and missing phone/website/address/status) -> triggers `failed`
  {
    rowIndex: 5,
    query: 'Empty Failed Scrape Doha',
    error: 'No Outscraper record returned',
  },
]
