import test from 'node:test'
import assert from 'node:assert/strict'
import {
  OUTSCRAPER_FIXTURES,
  normalizeOutscraper,
  summarizeOutscraperStatuses,
} from './outscraper-normalize'
import { toCanonicalJsonPayload, toCsv } from './export'
import type { Place } from './types'

test('6-row Outscraper fixture suite produces expected scrape_status including 6th failed row', () => {
  const results = OUTSCRAPER_FIXTURES.map((row, idx) => normalizeOutscraper(row, idx))

  assert.equal(results.length, 6)
  assert.equal(results[0].scrape_status, 'matched_talabat')
  assert.equal(results[0].place.talabat_listed, true)
  assert.equal(results[0].place.talabat_source_url, 'https://www.talabat.com/qatar/shawarma-al-sham-al-sadd')

  assert.equal(results[1].scrape_status, 'matched_no_talabat')
  assert.equal(results[1].place.talabat_listed, false)

  assert.equal(results[2].scrape_status, 'partial')
  assert.equal(results[3].scrape_status, 'no_match')
  assert.equal(results[4].scrape_status, 'matched_talabat')
  assert.equal(results[4].place.talabat_source_url, 'https://www.talabat.com/qatar/karak-mqanes')

  // 6th fixture row is truly empty (no Talabat URL and missing phone/website/address/status)
  assert.equal(results[5].scrape_status, 'failed')
  assert.equal(results[5].place.scrape_status, 'failed')

  const counts = summarizeOutscraperStatuses(results.map((r) => r.place))
  assert.deepEqual(counts, {
    total: 6,
    matched_talabat: 2,
    matched_no_talabat: 1,
    no_match: 1,
    partial: 1,
    failed: 1,
  })
})

test('failed does not fire when row has at least one of phone, website, address, status, or Talabat URL', () => {
  assert.equal(normalizeOutscraper({ rowIndex: 0, phone: '+974 4400 0000' }).scrape_status, 'no_match')
  assert.equal(normalizeOutscraper({ rowIndex: 1, website: 'https://example.qa' }).scrape_status, 'no_match')
  assert.equal(normalizeOutscraper({ rowIndex: 2, formatted_address: 'Doha, Qatar' }).scrape_status, 'no_match')
  assert.equal(normalizeOutscraper({ rowIndex: 3, business_status: 'NOT_FOUND' }).scrape_status, 'no_match')
  assert.equal(
    normalizeOutscraper({ rowIndex: 4, talabat_url: 'https://www.talabat.com/qatar/demo' }).scrape_status,
    'partial',
  )
  assert.equal(normalizeOutscraper({ rowIndex: 5, query: 'Only Query', error: 'timeout' }).scrape_status, 'failed')
})

test('canonical JSON and CSV exports strictly enforce delivery_platforms talabat yes/no and preserve rowIndex order', () => {
  const places: Place[] = OUTSCRAPER_FIXTURES.map((row, idx) => ({
    ...(normalizeOutscraper(row, idx).place as Place),
    _mask_version: 0,
    updated_at: '2026-11-30T00:00:00.000Z',
  }))

  // Reverse input to verify sortPlacesPreservingOrder restores file order
  const canonical = toCanonicalJsonPayload([...places].reverse())
  assert.deepEqual(
    canonical.map((r) => r.rowIndex),
    [0, 1, 2, 3, 4, 5],
  )
  assert.deepEqual(canonical[0].delivery_platforms, { talabat: 'yes' })
  assert.deepEqual(canonical[1].delivery_platforms, { talabat: 'no' })
  assert.deepEqual(canonical[0].delivery_platforms_urls, [
    'https://www.talabat.com/qatar/shawarma-al-sham-al-sadd',
  ])

  const csv = toCsv(places)
  const lines = csv.split('\r\n')
  assert.equal(lines.length, 7)
  assert.ok(lines[0].includes('"delivery_platforms"'))
  assert.ok(lines[0].includes('"talabat_source_url"'))
  assert.ok(lines[1].includes('"talabat: yes"'))
  assert.ok(lines[2].includes('"talabat: no"'))
})
