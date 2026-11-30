import type { Place } from './types'

export const CANONICAL_GROUPS = {
  identity: ['rowIndex', 'id', 'restaurantName', 'name_en', 'name_ar'],
  category: ['primary_type', 'types'],
  location: [
    'formatted_address',
    'addr_building',
    'addr_street',
    'addr_zone',
    'addr_area',
    'lat',
    'lng',
    'google_maps_url',
  ],
  contact: ['phone', 'phone_intl', 'website'],
  google_profile: [
    'rating',
    'user_rating_count',
    'price_level',
    'price_band',
    'price_range',
    'hours',
    'business_status',
  ],
  amenities_boolean: [
    'outdoor_seating',
    'takeout',
    'delivery',
    'dine_in',
    'curbside_pickup',
    'allows_dogs',
    'good_for_children',
    'good_for_groups',
    'good_for_watching_sports',
    'menu_for_children',
    'restroom',
    'serves_beer',
    'serves_cocktails',
    'serves_coffee',
    'serves_dessert',
    'serves_vegetarian',
    'serves_wine',
  ],
  amenities_string: ['parking', 'payment', 'accessibility'],
  delivery: ['delivery_platforms', 'delivery_platforms_urls'],
  talabat: ['talabat_rating', 'talabat_review_count', 'talabat_source_url'],
} as const

export const CSV_COLUMNS = [
  ...CANONICAL_GROUPS.identity,
  ...CANONICAL_GROUPS.category,
  ...CANONICAL_GROUPS.location,
  ...CANONICAL_GROUPS.contact,
  ...CANONICAL_GROUPS.google_profile,
  ...CANONICAL_GROUPS.amenities_boolean,
  ...CANONICAL_GROUPS.amenities_string,
  ...CANONICAL_GROUPS.delivery,
  ...CANONICAL_GROUPS.talabat,
] as const

export interface CanonicalPlaceRecord {
  rowIndex: number
  id: string
  restaurantName: string
  name_en: string | null
  name_ar: string | null
  primary_type: string | null
  types: string[]
  formatted_address: string | null
  addr_building: string | null
  addr_street: string | null
  addr_zone: string | null
  addr_area: string | null
  lat: number | null
  lng: number | null
  google_maps_url: string | null
  phone: string | null
  phone_intl: string | null
  website: string | null
  rating: number | null
  user_rating_count: number | null
  price_level: string | null
  price_band: string | null
  price_range: string | null
  hours: string[]
  business_status: string | null
  outdoor_seating: boolean | null
  takeout: boolean | null
  delivery: boolean | null
  dine_in: boolean | null
  curbside_pickup: boolean | null
  allows_dogs: boolean | null
  good_for_children: boolean | null
  good_for_groups: boolean | null
  good_for_watching_sports: boolean | null
  menu_for_children: boolean | null
  restroom: boolean | null
  serves_beer: boolean | null
  serves_cocktails: boolean | null
  serves_coffee: boolean | null
  serves_dessert: boolean | null
  serves_vegetarian: boolean | null
  serves_wine: boolean | null
  parking: string | null
  payment: string | null
  accessibility: string | null
  delivery_platforms: { talabat: 'yes' | 'no' }
  delivery_platforms_urls: string[]
  talabat_rating: number | null
  talabat_review_count: number | null
  talabat_source_url: string | null
}

export function isTalabatListed(place: Pick<Place, 'talabat_listed' | 'delivery_platforms' | 'talabat_source_url'>): boolean {
  if (typeof place.talabat_listed === 'boolean') return place.talabat_listed
  if (place.delivery_platforms?.some((p) => p.toLowerCase() === 'talabat')) return true
  return Boolean(place.talabat_source_url)
}

export function toCanonicalPlace(place: Place, index: number): CanonicalPlaceRecord {
  const hasTalabat = isTalabatListed(place)
  const urls = place.talabat_source_url
    ? [place.talabat_source_url]
    : (place.delivery_platforms_urls ?? []).filter((u) => /talabat\.com/i.test(u))

  return {
    rowIndex: place.rowIndex ?? index,
    id: place.id,
    restaurantName: place.restaurantName ?? place.name_en ?? place.name_ar ?? '',
    name_en: place.name_en ?? null,
    name_ar: place.name_ar ?? null,
    primary_type: place.primary_type ?? null,
    types: place.types ?? [],
    formatted_address: place.formatted_address ?? place._geo_formatted ?? null,
    addr_building: place.addr_building ?? place._geo_building ?? null,
    addr_street: place.addr_street ?? place._geo_street ?? null,
    addr_zone: place.addr_zone ?? place._geo_zone ?? null,
    addr_area: place.addr_area ?? place._geo_area ?? null,
    lat: place.lat ?? null,
    lng: place.lng ?? null,
    google_maps_url: place.google_maps_url ?? null,
    phone: place.phone ?? null,
    phone_intl: place.phone_intl ?? null,
    website: place.website ?? null,
    rating: place.rating ?? null,
    user_rating_count: place.user_rating_count ?? null,
    price_level: place.price_level ?? null,
    price_band: place.price_band ?? null,
    price_range: place.price_range ?? null,
    hours: place.hours ?? [],
    business_status: place.business_status ?? null,
    outdoor_seating: place.outdoor_seating ?? null,
    takeout: place.takeout ?? null,
    delivery: place.delivery ?? null,
    dine_in: place.dine_in ?? null,
    curbside_pickup: place.curbside_pickup ?? null,
    allows_dogs: place.allows_dogs ?? null,
    good_for_children: place.good_for_children ?? null,
    good_for_groups: place.good_for_groups ?? null,
    good_for_watching_sports: place.good_for_watching_sports ?? null,
    menu_for_children: place.menu_for_children ?? null,
    restroom: place.restroom ?? null,
    serves_beer: place.serves_beer ?? null,
    serves_cocktails: place.serves_cocktails ?? null,
    serves_coffee: place.serves_coffee ?? null,
    serves_dessert: place.serves_dessert ?? null,
    serves_vegetarian: place.serves_vegetarian ?? null,
    serves_wine: place.serves_wine ?? null,
    parking: place.parking ?? null,
    payment: place.payment ?? null,
    accessibility: place.accessibility ?? null,
    delivery_platforms: { talabat: hasTalabat ? 'yes' : 'no' },
    delivery_platforms_urls: urls,
    talabat_rating: place.talabat_rating ?? null,
    talabat_review_count: place.talabat_review_count ?? null,
    talabat_source_url: place.talabat_source_url ?? null,
  }
}

export function sortPlacesPreservingOrder(places: Place[]): Place[] {
  return [...places].sort((a, b) => {
    const aIdx = a.rowIndex ?? Number.MAX_SAFE_INTEGER
    const bIdx = b.rowIndex ?? Number.MAX_SAFE_INTEGER
    if (aIdx !== bIdx) return aIdx - bIdx
    return (a.name_en ?? '').localeCompare(b.name_en ?? '')
  })
}

export function toCanonicalJsonPayload(places: Place[]): CanonicalPlaceRecord[] {
  return sortPlacesPreservingOrder(places).map((place, index) => toCanonicalPlace(place, index))
}

function cell(value: unknown): string {
  let s: string
  if (value === undefined || value === null) s = ''
  else if (Array.isArray(value)) s = value.join(' | ')
  else if (typeof value === 'object' && 'talabat' in (value as Record<string, unknown>)) {
    s = `talabat: ${(value as { talabat: string }).talabat}`
  } else s = String(value)
  return `"${s.replace(/"/g, '""')}"`
}

export function toCsv(places: Place[]) {
  const canonical = toCanonicalJsonPayload(places)
  const header = CSV_COLUMNS.map(cell).join(',')
  const rows = canonical.map((record) =>
    CSV_COLUMNS.map((c) => cell((record as unknown as Record<string, unknown>)[c])).join(','),
  )
  return [header, ...rows].join('\r\n')
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function download(content: string, mime: string, ext: string) {
  const blob = new Blob([ext === 'csv' ? '\uFEFF' + content : content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `krave-qatar-${timestamp()}.${ext}`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function exportCsv(places: Place[]) {
  download(toCsv(places), 'text/csv;charset=utf-8', 'csv')
}

export function exportJson(places: Place[]) {
  download(JSON.stringify(toCanonicalJsonPayload(places), null, 2), 'application/json', 'json')
}
