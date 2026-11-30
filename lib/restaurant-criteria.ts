import { computeCompleteness } from './completeness'
import {
  normalizeOutscraper,
  summarizeOutscraperStatuses,
  type OutscraperMatchCounts,
  type RawOutscraperRow,
} from './outscraper-normalize'
import type { Place, PlaceUpdate } from './types'

export interface CriteriaEvaluation {
  accepted: boolean
  reason?: string
  dedupKeys: string[]
  place: PlaceUpdate
  rawRow: RawOutscraperRow
}

export interface BatchAuditReport {
  targetCount: number
  generatedCount: number
  uniqueIdsCount: number
  duplicatesRemoved: number
  rejectedCount: number
  rejectionBreakdown: Record<string, number>
  matchCounts: OutscraperMatchCounts
  coverage: {
    withCoords: number
    withQatarBounds: number
    withAddress: number
    withArea: number
    withBuilding: number
    withStreet: number
    withZone: number
    withPhone: number
    withWebsite: number
    withRating: number
    withHours: number
    withPrimaryType: number
    withPriceLevel: number
    avgCompletenessPct: number
  }
}

const QATAR_BOUNDS = {
  minLat: 24.4,
  maxLat: 26.35,
  minLng: 50.65,
  maxLng: 51.8,
}

const NON_FOOD_PRIMARY_REGEX =
  /\b(park|city_park|national_park|playground|sports_club|sports_complex|stadium|hypermarket|supermarket|grocery_store|convenience_store|department_store|shopping_mall|cell_phone_store|electronics_store|clothing_store|appliance_store|furniture_store|hardware_store|jewelry_store|shoe_store|toy_store|book_store|hospital|clinic|medical_center|pharmacy|dentist|school|university|mosque|masjid|petrol_station|gas_station|car_wash|auto_repair|real_estate|bank|atm|beauty_salon|hair_salon|barber_shop|spa|gym|fitness_center|laundry|travel_agency|hotel|resort|guest_house|hostel|market|bazaar|supply_store|kitchen_supply_store|event_venue|convention_center)\b/i

const ALLOWED_FOOD_PRIMARY_REGEX =
  /(_restaurant|_cafe|_bakery|restaurant|cafe|cafeteria|coffee_shop|tea_house|bakery|bistro|diner|eatery|fast_food|pizzeria|pizza|hamburger|burger|shawarma|kebab|biryani|seafood|steak_house|sushi|juice_shop|ice_cream_shop|acai_shop|açaí_shop|patisserie|pastry_shop|dessert_shop|sweet_shop|cake_shop|chocolate_shop|confectionery|deli|food_court|caterer|catering|barbecue|grill|buffet|brasserie|sandwich_shop|chicken|salad|noodle_shop|ramen|taco|donut_shop|bagel_shop|pie_shop|creperie|waffle|roastery|food_stand|snack_bar|takeout|meal_delivery|meal_takeaway|halal|breakfast|brunch|chocolatier|ice_cream)/i

const KNOWN_QATAR_AREAS = [
  'The Pearl',
  'West Bay',
  'Lusail',
  'Al Sadd',
  'Souq Waqif',
  'Msheireb Downtown',
  'Msheireb',
  'Bin Mahmoud',
  'Al Nasr',
  'Al Waab',
  'Al Wakrah',
  'Al Rayyan',
  'Al Khor',
  'Al Gharrafa',
  'Al Duhail',
  'Madinat Khalifa',
  'Najma',
  'Al Mansoura',
  'Old Airport',
  'Al Hilal',
  'Al Thumama',
  'Abu Hamour',
  'Ain Khaled',
  'Aziziyah',
  'Muaither',
  'Salwa Road',
  'Umm Salal',
  'Al Daayen',
  'Katara',
  'Aspire Zone',
  'Villaggio Mall',
  'Doha Festival City',
  'Place Vendome',
  'Mall of Qatar',
  'Mesaieed',
  'Dukhan',
  'Al Wukair',
  'Industrial Area',
  'Barwa City',
  'Doha',
]

export function isWithinQatarBounds(lat?: number, lng?: number): boolean {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false
  return (
    lat >= QATAR_BOUNDS.minLat &&
    lat <= QATAR_BOUNDS.maxLat &&
    lng >= QATAR_BOUNDS.minLng &&
    lng <= QATAR_BOUNDS.maxLng
  )
}

export function normalizeNameForDedup(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['"`’‘.,!?()[\]{}]/g, ' ')
    .replace(/\b(restaurant|restaurants|cafe|café|coffee|kitchen|grill|branch|qatar|doha|llc|wll)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizePhoneForDedup(phone?: string): string | undefined {
  if (!phone) return undefined
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 7) return undefined
  return digits.slice(-8)
}

export function parseQatarAddressParts(address?: string, fallbackArea?: string): {
  addr_building?: string
  addr_street?: string
  addr_zone?: string
  addr_area?: string
} {
  if (!address) {
    return {
      addr_area: fallbackArea?.trim() || undefined,
    }
  }

  const buildingMatch = address.match(/\b(?:Building|Bldg\.?)\s*(?:No\.?\s*)?([0-9]+[A-Za-z]?)\b/i)
  const zoneMatch = address.match(/\bZone\s*(?:No\.?\s*)?([0-9]+)\b/i)

  let addr_street: string | undefined
  const numberedStreet = address.match(/\bStreet\s+(?:No\.?\s*)?([0-9]+)\b/i)
  if (numberedStreet) {
    addr_street = `Street ${numberedStreet[1]}`
  } else {
    const namedStreet = address.match(/(?:^|,\s*)([A-Za-z0-9\s.'-]{2,40}?\s+(?:St|Street|Rd|Road|Ave|Avenue|Blvd|Corniche))(?=,|$)/i)
    if (namedStreet) {
      addr_street = namedStreet[1].trim()
    }
  }

  let addr_area: string | undefined
  const lower = address.toLowerCase()
  for (const candidate of KNOWN_QATAR_AREAS) {
    if (lower.includes(candidate.toLowerCase())) {
      addr_area = candidate
      break
    }
  }

  if (!addr_area || (addr_area === 'Doha' && fallbackArea && fallbackArea !== 'Doha' && fallbackArea !== 'Qatar')) {
    if (fallbackArea && fallbackArea.trim() && fallbackArea.trim().toLowerCase() !== 'qatar') {
      addr_area = fallbackArea.trim()
    }
  }

  return {
    addr_building: buildingMatch?.[1],
    addr_street,
    addr_zone: zoneMatch?.[1],
    addr_area,
  }
}

function splitEnglishAndArabicName(title?: string): { name_en?: string; name_ar?: string } {
  if (!title) return {}
  const trimmed = title.trim()
  if (!trimmed) return {}
  const hasArabic = /[\u0600-\u06FF]/.test(trimmed)
  if (!hasArabic) return { name_en: trimmed }

  const parts = trimmed
    .split(/\s*[|/•–-]\s*/)
    .map((p) => p.trim())
    .filter(Boolean)

  if (parts.length >= 2) {
    const arParts = parts.filter((p) => /[\u0600-\u06FF]/.test(p))
    const enParts = parts.filter((p) => /[A-Za-z]/.test(p) && !/[\u0600-\u06FF]/.test(p))
    if (arParts.length > 0 && enParts.length > 0) {
      return {
        name_en: enParts.join(' - '),
        name_ar: arParts.join(' '),
      }
    }
  }

  const hasLatin = /[A-Za-z]/.test(trimmed)
  return hasLatin
    ? { name_en: trimmed, name_ar: trimmed.match(/[\u0600-\u06FF][\u0600-\u06FF\s]*/g)?.join(' ').trim() }
    : { name_ar: trimmed }
}

function cleanTalabatOrderLink(url: string): string {
  try {
    const parsed = new URL(url)
    if (!/(?:^|\.)talabat\.com$/i.test(parsed.hostname)) return url
    const fallback = parsed.searchParams.get('adj_fallback')
    if (fallback && /talabat\.com/i.test(fallback)) {
      const cleanFallback = new URL(fallback)
      return `${cleanFallback.origin}${cleanFallback.pathname}`
    }
    if (parsed.pathname.startsWith('/qatar/')) {
      return `${parsed.origin}${parsed.pathname}`
    }
    return url
  } catch {
    return url
  }
}

function buildHoursArray(openingHours: unknown): string[] | undefined {
  if (!openingHours) return undefined
  if (Array.isArray(openingHours)) {
    const items = openingHours.map((v) => String(v).trim()).filter(Boolean)
    return items.length ? items : undefined
  }
  if (typeof openingHours === 'object') {
    const entries = Object.entries(openingHours as Record<string, unknown>)
      .map(([day, val]) => `${day}: ${Array.isArray(val) ? val.join(', ') : String(val)}`)
      .filter(Boolean)
    return entries.length ? entries : undefined
  }
  if (typeof openingHours === 'string' && openingHours.trim()) {
    return [openingHours.trim()]
  }
  return undefined
}

export function serperPlaceToRawRow(
  item: Record<string, unknown>,
  meta: { area: string; category: string; query: string },
  rowIndex: number,
): RawOutscraperRow {
  const title = typeof item.title === 'string' ? item.title.trim() : undefined
  const { name_en, name_ar } = splitEnglishAndArabicName(title)
  const address = typeof item.address === 'string' ? item.address.trim() : undefined
  const lat = typeof item.latitude === 'number' ? item.latitude : Number(item.latitude)
  const lng = typeof item.longitude === 'number' ? item.longitude : Number(item.longitude)
  const cid = item.cid !== undefined && item.cid !== null ? String(item.cid) : undefined
  const placeId =
    typeof item.placeId === 'string' && item.placeId.trim()
      ? item.placeId.trim()
      : typeof item.place_id === 'string' && item.place_id.trim()
        ? item.place_id.trim()
        : cid
          ? `cid:${cid}`
          : undefined

  const phone = typeof item.phoneNumber === 'string' ? item.phoneNumber.trim() : undefined
  const website = typeof item.website === 'string' ? item.website.trim() : undefined
  const category =
    typeof item.category === 'string' && item.category.trim()
      ? item.category.trim()
      : typeof item.type === 'string' && item.type.trim()
        ? item.type.trim()
        : meta.category
  const types = Array.isArray(item.types)
    ? item.types.map((t) => String(t).trim()).filter(Boolean)
    : category
      ? [category]
      : undefined

  const rawLinks = [
    ...(Array.isArray(item.bookingLinks) ? item.bookingLinks : []),
    ...(Array.isArray(item.orderLinks) ? item.orderLinks : []),
    ...(website && /talabat\.com/i.test(website) ? [website] : []),
  ]
    .map((v) => (typeof v === 'string' ? cleanTalabatOrderLink(v) : null))
    .filter((v): v is string => Boolean(v))

  const mapsUrl =
    typeof item.link === 'string' && /google\.[^/]+\/maps/i.test(item.link)
      ? item.link
      : cid
        ? `https://www.google.com/maps?cid=${encodeURIComponent(cid)}`
        : Number.isFinite(lat) && Number.isFinite(lng)
          ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
          : undefined

  const hours = buildHoursArray(item.openingHours)
  const addressParts = parseQatarAddressParts(address, meta.area)
  const rawPrice =
    typeof item.priceLevel === 'string' && item.priceLevel.trim()
      ? item.priceLevel.trim()
      : typeof item.price === 'string' && item.price.trim()
        ? item.price.trim()
        : undefined

  return {
    rowIndex,
    place_id: placeId,
    cid,
    name: name_en ?? title,
    name_ar,
    type: category,
    category,
    types,
    full_address: address,
    addr_building: addressParts.addr_building,
    addr_street: addressParts.addr_street,
    addr_zone: addressParts.addr_zone,
    area: addressParts.addr_area,
    latitude: Number.isFinite(lat) ? lat : undefined,
    longitude: Number.isFinite(lng) ? lng : undefined,
    google_maps_url: mapsUrl,
    phone,
    phone_intl: phone?.startsWith('+') ? phone : undefined,
    website,
    rating:
      typeof item.rating === 'number'
        ? item.rating
        : Number.isFinite(Number(item.rating))
          ? Number(item.rating)
          : undefined,
    reviews:
      typeof item.ratingCount === 'number'
        ? item.ratingCount
        : typeof item.reviews === 'number'
          ? item.reviews
          : undefined,
    price_level: rawPrice,
    range: rawPrice && /^\$+$/.test(rawPrice) ? rawPrice : undefined,
    hours,
    business_status:
      typeof item.businessStatus === 'string' && item.businessStatus.trim()
        ? item.businessStatus.trim()
        : 'OPERATIONAL',
    order_links: rawLinks,
    query: meta.query,
    source: 'serper_maps',
  }
}

function isValidFoodVenue(place: PlaceUpdate): boolean {
  const primary = (place.primary_type || '').toLowerCase()
  const primaryDisplay = (place.primary_type_display || '').toLowerCase()
  if (primary && NON_FOOD_PRIMARY_REGEX.test(primary)) {
    return false
  }
  if (primaryDisplay && NON_FOOD_PRIMARY_REGEX.test(primaryDisplay.replace(/\s+/g, '_'))) {
    return false
  }
  if (primary && ALLOWED_FOOD_PRIMARY_REGEX.test(primary)) {
    return true
  }
  const allTypes = (place.types ?? []).map((t) => t.toLowerCase().replace(/\s+/g, '_'))
  if (allTypes.some((t) => NON_FOOD_PRIMARY_REGEX.test(t))) {
    return false
  }
  return allTypes.some((t) => ALLOWED_FOOD_PRIMARY_REGEX.test(t))
}

export function evaluateRestaurantCandidate(
  rawRow: RawOutscraperRow,
  rowIndex: number,
  sourceLabel = 'serper_maps',
): CriteriaEvaluation {
  const normalized = normalizeOutscraper(rawRow, rowIndex)
  const place: PlaceUpdate = {
    ...normalized.place,
    source: sourceLabel,
  }

  const name = (place.name_en || place.name_ar || '').trim()
  if (!name || name.startsWith('Row ')) {
    return { accepted: false, reason: 'missing_name', dedupKeys: [], place, rawRow }
  }

  if (place.business_status && /PERMANENTLY_CLOSED|CLOSED_PERMANENTLY/i.test(place.business_status)) {
    return { accepted: false, reason: 'permanently_closed', dedupKeys: [], place, rawRow }
  }

  if (!isValidFoodVenue(place)) {
    return { accepted: false, reason: 'non_food_category', dedupKeys: [], place, rawRow }
  }

  if (!isWithinQatarBounds(place.lat, place.lng)) {
    return { accepted: false, reason: 'outside_qatar_bounds', dedupKeys: [], place, rawRow }
  }

  if (!place.formatted_address && !place.addr_area) {
    return { accepted: false, reason: 'missing_location', dedupKeys: [], place, rawRow }
  }

  // Require at least one verifiable Google profile/contact signal so 0 partial/failed rows enter
  const hasVerifiableSignal = Boolean(
    place.phone || place.phone_intl || place.website || typeof place.rating === 'number',
  )
  if (!hasVerifiableSignal || normalized.scrape_status === 'failed' || normalized.scrape_status === 'no_match' || normalized.scrape_status === 'partial') {
    return {
      accepted: false,
      reason: 'incomplete_profile',
      dedupKeys: [],
      place,
      rawRow,
    }
  }

  const { score, incomplete } = computeCompleteness(place)
  place._completeness = score
  place._incomplete = incomplete

  const dedupKeys: string[] = [`id:${place.id}`]
  const rawCid = typeof rawRow.cid === 'string' || typeof rawRow.cid === 'number' ? String(rawRow.cid) : undefined
  if (rawCid) dedupKeys.push(`cid:${rawCid}`)

  const normName = normalizeNameForDedup(name)
  if (normName && typeof place.lat === 'number' && typeof place.lng === 'number') {
    dedupKeys.push(`geo:${normName}:${place.lat.toFixed(3)},${place.lng.toFixed(3)}`)
  }
  const normPhone = normalizePhoneForDedup(place.phone || place.phone_intl)
  if (normName && normPhone) {
    dedupKeys.push(`phone:${normName}:${normPhone}`)
  }

  return {
    accepted: true,
    dedupKeys,
    place,
    rawRow,
  }
}

export function buildBatchAuditReport(
  places: Place[],
  stats: {
    targetCount: number
    duplicatesRemoved: number
    rejectedCount: number
    rejectionBreakdown: Record<string, number>
  },
): BatchAuditReport {
  const uniqueIds = new Set(places.map((p) => p.id))
  const total = places.length || 1

  let withCoords = 0
  let withQatarBounds = 0
  let withAddress = 0
  let withArea = 0
  let withBuilding = 0
  let withStreet = 0
  let withZone = 0
  let withPhone = 0
  let withWebsite = 0
  let withRating = 0
  let withHours = 0
  let withPrimaryType = 0
  let withPriceLevel = 0
  let sumCompleteness = 0

  for (const p of places) {
    const hasCoords = typeof p.lat === 'number' && typeof p.lng === 'number'
    if (hasCoords) {
      withCoords++
      if (isWithinQatarBounds(p.lat, p.lng)) withQatarBounds++
    }
    if (p.formatted_address) withAddress++
    if (p.addr_area) withArea++
    if (p.addr_building || p._geo_building) withBuilding++
    if (p.addr_street || p._geo_street) withStreet++
    if (p.addr_zone || p._geo_zone) withZone++
    if (p.phone || p.phone_intl) withPhone++
    if (p.website) withWebsite++
    if (typeof p.rating === 'number') withRating++
    if (p.hours && p.hours.length > 0) withHours++
    if (p.primary_type || p.primary_type_display) withPrimaryType++
    if (p.price_level || p.price_band || p.price_range) withPriceLevel++
    sumCompleteness += p._completeness ?? computeCompleteness(p).score
  }

  return {
    targetCount: stats.targetCount,
    generatedCount: places.length,
    uniqueIdsCount: uniqueIds.size,
    duplicatesRemoved: stats.duplicatesRemoved,
    rejectedCount: stats.rejectedCount,
    rejectionBreakdown: stats.rejectionBreakdown,
    matchCounts: summarizeOutscraperStatuses(places),
    coverage: {
      withCoords,
      withQatarBounds,
      withAddress,
      withArea,
      withBuilding,
      withStreet,
      withZone,
      withPhone,
      withWebsite,
      withRating,
      withHours,
      withPrimaryType,
      withPriceLevel,
      avgCompletenessPct: Math.round(sumCompleteness / total),
    },
  }
}
