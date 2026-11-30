export interface QatarAreaSeed {
  area: string
  label: string
  ll?: string
}

export const QATAR_AREA_SEEDS: QatarAreaSeed[] = [
  { area: 'Doha', label: 'Doha', ll: '@25.2854,51.5310,13z' },
  { area: 'West Bay Doha', label: 'West Bay', ll: '@25.3210,51.5300,14z' },
  { area: 'The Pearl Qatar', label: 'The Pearl', ll: '@25.3712,51.5514,14z' },
  { area: 'Lusail', label: 'Lusail', ll: '@25.4195,51.4910,13z' },
  { area: 'Al Sadd Doha', label: 'Al Sadd', ll: '@25.2815,51.5005,14z' },
  { area: 'Souq Waqif Doha', label: 'Souq Waqif', ll: '@25.2874,51.5335,15z' },
  { area: 'Msheireb Downtown Doha', label: 'Msheireb Downtown', ll: '@25.2867,51.5270,15z' },
  { area: 'Bin Mahmoud Doha', label: 'Bin Mahmoud', ll: '@25.2845,51.5120,14z' },
  { area: 'Al Nasr Doha', label: 'Al Nasr', ll: '@25.2760,51.5030,14z' },
  { area: 'Al Waab Doha', label: 'Al Waab', ll: '@25.2580,51.4540,14z' },
  { area: 'Al Wakrah', label: 'Al Wakrah', ll: '@25.1715,51.6034,13z' },
  { area: 'Al Rayyan', label: 'Al Rayyan', ll: '@25.2919,51.4244,13z' },
  { area: 'Al Khor', label: 'Al Khor', ll: '@25.6804,51.4969,13z' },
  { area: 'Al Gharrafa Doha', label: 'Al Gharrafa', ll: '@25.3310,51.4560,14z' },
  { area: 'Al Duhail Doha', label: 'Al Duhail', ll: '@25.3490,51.4710,14z' },
  { area: 'Madinat Khalifa Doha', label: 'Madinat Khalifa', ll: '@25.3180,51.4840,14z' },
  { area: 'Najma Doha', label: 'Najma', ll: '@25.2680,51.5410,14z' },
  { area: 'Al Mansoura Doha', label: 'Al Mansoura', ll: '@25.2720,51.5340,14z' },
  { area: 'Old Airport Doha', label: 'Old Airport', ll: '@25.2530,51.5550,14z' },
  { area: 'Al Hilal Doha', label: 'Al Hilal', ll: '@25.2550,51.5370,14z' },
  { area: 'Al Thumama Doha', label: 'Al Thumama', ll: '@25.2340,51.5480,14z' },
  { area: 'Abu Hamour Doha', label: 'Abu Hamour', ll: '@25.2380,51.4940,14z' },
  { area: 'Ain Khaled Doha', label: 'Ain Khaled', ll: '@25.2320,51.4630,14z' },
  { area: 'Aziziyah Doha', label: 'Aziziyah', ll: '@25.2620,51.4410,14z' },
  { area: 'Muaither Al Rayyan', label: 'Muaither', ll: '@25.2610,51.4140,14z' },
  { area: 'Salwa Road Doha', label: 'Salwa Road', ll: '@25.2580,51.4880,14z' },
  { area: 'Umm Salal', label: 'Umm Salal', ll: '@25.4100,51.4040,13z' },
  { area: 'Al Daayen', label: 'Al Daayen', ll: '@25.4650,51.4850,13z' },
  { area: 'Katara Cultural Village Doha', label: 'Katara Cultural Village', ll: '@25.3596,51.5256,15z' },
  { area: 'Aspire Zone Doha', label: 'Aspire Zone', ll: '@25.2636,51.4443,14z' },
  { area: 'Villaggio Mall Doha', label: 'Villaggio Mall', ll: '@25.2607,51.4424,15z' },
  { area: 'Doha Festival City', label: 'Doha Festival City', ll: '@25.3886,51.4417,15z' },
  { area: 'Place Vendome Lusail', label: 'Place Vendome', ll: '@25.4050,51.5190,15z' },
  { area: 'Mall of Qatar', label: 'Mall of Qatar', ll: '@25.3257,51.3476,15z' },
  { area: 'City Center Doha', label: 'City Center Doha', ll: '@25.3248,51.5300,15z' },
  { area: 'Al Wukair', label: 'Al Wukair', ll: '@25.1580,51.5530,13z' },
  { area: 'Industrial Area Doha', label: 'Industrial Area', ll: '@25.1970,51.4340,13z' },
  { area: 'Barwa City Doha', label: 'Barwa City', ll: '@25.2110,51.5030,14z' },
  { area: 'Mesaieed', label: 'Mesaieed', ll: '@24.9923,51.5475,13z' },
  { area: 'Dukhan', label: 'Dukhan', ll: '@25.4240,50.7830,13z' },
]

export const QATAR_CUISINE_CATEGORIES = [
  'restaurants',
  'arabic restaurant',
  'indian restaurant',
  'shawarma',
  'cafe',
  'fast food',
  'lebanese restaurant',
  'turkish restaurant',
  'pakistani restaurant',
  'seafood restaurant',
  'pizza',
  'burger',
  'biryani',
  'bakery',
  'filipino restaurant',
  'chinese restaurant',
  'thai restaurant',
  'japanese sushi restaurant',
  'italian restaurant',
  'karak tea cafe',
  'yemeni mandi restaurant',
  'iranian restaurant',
  'egyptian restaurant',
  'grill kebab restaurant',
  'breakfast brunch restaurant',
  'dessert sweets cafe',
  'ice cream shop',
  'juice bar',
  'steakhouse',
  'fried chicken',
]

export interface SearchQueryTask {
  query: string
  area: string
  category: string
  ll?: string
}

export function buildQatarSearchMatrix(customQueries?: string[]): SearchQueryTask[] {
  if (customQueries && customQueries.length > 0) {
    const clean = customQueries.map((q) => q.trim()).filter(Boolean)
    if (clean.length > 0) {
      return clean.map((query) => ({
        query,
        area: 'Qatar',
        category: 'restaurant',
      }))
    }
  }

  const tasks: SearchQueryTask[] = []
  const seenQueries = new Set<string>()

  // Interleave categories across all areas so early stops remain geographically diverse.
  for (const category of QATAR_CUISINE_CATEGORIES) {
    for (const seed of QATAR_AREA_SEEDS) {
      const query = `${category} in ${seed.area}, Qatar`
      const key = query.toLowerCase()
      if (seenQueries.has(key)) continue
      seenQueries.add(key)
      tasks.push({
        query,
        area: seed.label,
        category,
        ll: seed.ll,
      })
    }
  }

  return tasks
}
