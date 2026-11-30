import test from 'node:test'
import assert from 'node:assert/strict'
import { buildQatarSearchMatrix } from './qatar-queries'
import {
  evaluateRestaurantCandidate,
  parseQatarAddressParts,
  serperPlaceToRawRow,
} from './restaurant-criteria'

test('parseQatarAddressParts extracts building, street, zone, and clean area', () => {
  const parts1 = parseQatarAddressParts(
    'Street 920 Building 52 Zone 22 Bin Mahmoud, corner Al Ikhaa St, Doha, Qatar',
    'Bin Mahmoud',
  )
  assert.equal(parts1.addr_building, '52')
  assert.equal(parts1.addr_street, 'Street 920')
  assert.equal(parts1.addr_zone, '22')
  assert.equal(parts1.addr_area, 'Bin Mahmoud')

  const parts2 = parseQatarAddressParts('Building No 44, Street 342, Doha, Qatar', 'Al Sadd')
  assert.equal(parts2.addr_building, '44')
  assert.equal(parts2.addr_street, 'Street 342')
  assert.equal(parts2.addr_area, 'Al Sadd')
})

test('evaluateRestaurantCandidate rejects non-food venues, out-of-bounds coords, and partial rows', () => {
  const hypermarket = serperPlaceToRawRow(
    {
      placeId: 'id_lulu',
      title: 'Lulu Hypermarket Gharrafa',
      address: 'Al Oyoun St, Doha, Qatar',
      latitude: 25.331,
      longitude: 51.456,
      category: 'Hypermarket',
      types: ['Hypermarket', 'Kitchen supply store', 'Indian grocery store'],
      rating: 4.3,
      phoneNumber: '+974 4400 1111',
    },
    { area: 'Al Gharrafa', category: 'restaurant', query: 'restaurants in Al Gharrafa' },
    0,
  )
  assert.equal(evaluateRestaurantCandidate(hypermarket, 0).accepted, false)

  const park = serperPlaceToRawRow(
    {
      placeId: 'id_park',
      title: 'Al Gharrafa Air-Conditioned Park',
      address: 'Al-Rayyan, Qatar',
      latitude: 25.33,
      longitude: 51.45,
      category: 'Park',
      rating: 4.6,
    },
    { area: 'Al Gharrafa', category: 'restaurant', query: 'restaurants in Al Gharrafa' },
    1,
  )
  assert.equal(evaluateRestaurantCandidate(park, 1).accepted, false)

  const outOfQatar = serperPlaceToRawRow(
    {
      placeId: 'id_dubai',
      title: 'Dubai Shawarma',
      address: 'Doha, Qatar',
      latitude: 25.2048,
      longitude: 55.2708,
      category: 'Restaurant',
      rating: 4.5,
    },
    { area: 'Doha', category: 'restaurant', query: 'restaurants in Doha' },
    2,
  )
  assert.equal(evaluateRestaurantCandidate(outOfQatar, 2).accepted, false)

  const incomplete = serperPlaceToRawRow(
    {
      placeId: 'id_incomplete',
      title: 'Ghost Kitchen Qatar',
      address: 'Doha, Qatar',
      latitude: 25.28,
      longitude: 51.53,
      category: 'Restaurant',
    },
    { area: 'Doha', category: 'restaurant', query: 'restaurants in Doha' },
    3,
  )
  assert.equal(evaluateRestaurantCandidate(incomplete, 3).accepted, false)
})

test('serperPlaceToRawRow splits bilingual names, unwraps talabat fallback URLs, and passes criteria', () => {
  const row = serperPlaceToRawRow(
    {
      placeId: 'ChIJ_valid_1',
      cid: '123456789',
      title: 'Al Fanar | الفنار',
      address: 'Building 12, Al Jazeera St, Bin Mahmoud, Doha, Qatar',
      latitude: 25.2845,
      longitude: 51.512,
      category: 'Yemeni restaurant',
      phoneNumber: '+974 4412 3456',
      rating: 4.6,
      ratingCount: 512,
      bookingLinks: [
        'https://talabat.com/food-ordering?s=s&adj_fallback=https://www.talabat.com/qatar/restaurant/788206/al-fanar?utm_campaign=test',
      ],
    },
    { area: 'Bin Mahmoud', category: 'yemeni mandi restaurant', query: 'yemeni mandi restaurant in Bin Mahmoud Doha, Qatar' },
    0,
  )

  const res = evaluateRestaurantCandidate(row, 0)
  assert.equal(res.accepted, true)
  assert.equal(res.place.name_en, 'Al Fanar')
  assert.equal(res.place.name_ar, 'الفنار')
  assert.equal(res.place.addr_building, '12')
  assert.equal(res.place.addr_area, 'Bin Mahmoud')
  assert.equal(res.place.talabat_listed, true)
  assert.equal(res.place.talabat_source_url, 'https://www.talabat.com/qatar/restaurant/788206/al-fanar')
  assert.equal(res.place.scrape_status, 'matched_talabat')
})

test('buildQatarSearchMatrix provides deep query diversity for 1000+ restaurants', () => {
  const matrix = buildQatarSearchMatrix()
  assert.ok(matrix.length >= 1000)
})
