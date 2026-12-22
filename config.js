/* go-spokane configuration
 * Single source of truth for corridors, waypoints, known cities, fuel stops,
 * vehicle presets, reference modes, API endpoints, and heuristic defaults.
 *
 * Do NOT commit personal API keys here if the repo is public.
 * Paste optional free keys in the web app's [api keys] panel (saved in
 * localStorage), or set repo Secrets for .github/workflows/refresh-extras.yml.
 */
(function (root) {
  'use strict';

  const CONFIG = {
    appName: 'go-spokane',
    timezone: 'America/Los_Angeles',
    fetchTimeoutMs: 10000,
    cacheTtlMs: {
      eia: 6 * 60 * 60 * 1000, // EIA updates weekly (Mondays)
      tomtom: 15 * 60 * 1000,
    },

    defaultOrigin: 'Seattle, WA',
    defaultDestination: 'Spokane, WA',
    defaultCorridorId: 'i90',

    // Prebuilt Seattle <-> Spokane corridors (defined west -> east;
    // reversed dynamically when origin is Spokane).
    corridors: {
      i90: {
        id: 'i90',
        label: 'I-90 (Snoqualmie Pass)',
        shortLabel: 'I-90',
        highway: 'I-90',
        isPrimary: true,
        distanceMiles: 280,
        baselineMinutes: 260, // ~4h 20m free-flow I-90
        passName: 'Snoqualmie Pass',
        passElevationFt: 3022,
        wsdotPassMatch: 'snoqualmie',
        wsdotSummitMatch: 'snoqualmie',
        nwacZoneMatch: 'snoqualmie',
        wsdotRoadPattern: '\\bI-?90\\b|\\b090\\b',
        wsdotHeadlinePattern: 'snoqualmie\\s+pass',
        nwsStates: ['WA'],
        nwsAreaKeywords: [
          'king',
          'snoqualmie',
          'seattle',
          'bellevue',
          'east puget sound',
          'cascades of snohomish',
          'kittitas',
          'upper slopes of the eastern washington cascades',
          'east slopes of the washington cascades',
          'grant',
          'moses lake',
          'columbia basin',
          'adams',
          'lincoln',
          'spokane',
        ],
        externalPassUrl: 'https://wsdot.com/travel/real-time/mountainpasses/snoqualmie',
        externalPassLabel: 'WSDOT Snoqualmie',
        waypoints: [
          { id: 'sea', name: 'Seattle', short: 'SEA', lat: 47.6062, lon: -122.3321, elevM: 'nan', elevFt: 170, miles: 0, offsetHours: 0.0 },
          { id: 'snp', name: 'Snoqualmie Pass', short: 'PASS', lat: 47.4204, lon: -121.4137, elevM: 921, elevFt: 3022, miles: 53, offsetHours: 0.9, isPass: true },
          { id: 'eln', name: 'Ellensburg', short: 'ELN', lat: 46.9965, lon: -120.5478, elevM: 'nan', elevFt: 1540, miles: 107, offsetHours: 1.75 },
          { id: 'mwh', name: 'Moses Lake', short: 'MWH', lat: 47.1301, lon: -119.2781, elevM: 'nan', elevFt: 1070, miles: 176, offsetHours: 2.8 },
          { id: 'rtz', name: 'Ritzville', short: 'RTZ', lat: 47.1279, lon: -118.3802, elevM: 'nan', elevFt: 1815, miles: 220, offsetHours: 3.5 },
          { id: 'geg', name: 'Spokane', short: 'GEG', lat: 47.6588, lon: -117.426, elevM: 'nan', elevFt: 1840, miles: 280, offsetHours: 4.35 },
        ],
        cameras: [
          { title: 'MP 52: Snoqualmie Summit', url: 'https://images.wsdot.wa.gov/sc/090VC05200.jpg' },
          { title: 'MP 53.4: East Summit', url: 'https://images.wsdot.wa.gov/sc/090VC05347.jpg' },
          { title: 'MP 55.1: Hyak', url: 'https://images.wsdot.wa.gov/sc/090VC05517.jpg' },
          { title: 'MP 89.4: Indian John Hill', url: 'https://images.wsdot.wa.gov/sc/090VC08940.jpg' },
          { title: 'MP 138: Vantage Bridge', url: 'https://images.wsdot.wa.gov/nc/090vc13767.jpg' },
        ],
        fuelStops: [
          { city: 'Seattle', state: 'WA', lat: 47.6062, lon: -122.3321, miles: 0, spreadVsWa: 0.31, note: 'typically highest on route' },
          { city: 'North Bend', state: 'WA', lat: 47.4957, lon: -121.7868, miles: 31, spreadVsWa: 0.22, note: 'last main stop before pass' },
          { city: 'Cle Elum', state: 'WA', lat: 47.1954, lon: -120.9392, miles: 82, spreadVsWa: 0.1, note: 'east side of pass' },
          { city: 'Ellensburg', state: 'WA', lat: 46.9965, lon: -120.5478, miles: 107, spreadVsWa: -0.04, note: 'good mid-route top-off' },
          { city: 'Moses Lake', state: 'WA', lat: 47.1301, lon: -119.2781, miles: 176, spreadVsWa: -0.14, note: 'usually cheaper off I-90' },
          { city: 'Spokane', state: 'WA', lat: 47.6588, lon: -117.426, miles: 280, spreadVsWa: -0.2, note: 'typically cheapest on route' },
        ],
        restStops: [
          { name: 'Indian John Hill', mp: 'MP 89', dir: 'EB & WB', lat: 47.175, lon: -120.805 },
          { name: 'Ryegrass Summit', mp: 'MP 126', dir: 'EB & WB', lat: 46.952, lon: -120.214 },
          { name: 'Winchester', mp: 'MP 161', dir: 'WB only', lat: 47.205, lon: -119.63 },
          { name: 'Schrag', mp: 'MP 202', dir: 'WB only', lat: 47.129, lon: -118.9 },
          { name: 'Sprague Lake', mp: 'MP 241', dir: 'EB & WB', lat: 47.272, lon: -118.08 },
        ],
      },

      us2: {
        id: 'us2',
        label: 'US-2 (Stevens Pass detour)',
        shortLabel: 'US-2',
        highway: 'US-2',
        isPrimary: false,
        distanceMiles: 310,
        baselineMinutes: 335, // ~5h 35m realistic 2-lane US-2
        passName: 'Stevens Pass',
        passElevationFt: 4061,
        wsdotPassMatch: 'stevens',
        wsdotSummitMatch: 'stevens pass',
        nwacZoneMatch: 'stevens',
        wsdotRoadPattern: '\\bUS\\s*-?\\s*2\\b|\\b002\\b',
        wsdotHeadlinePattern: 'stevens\\s+pass|tumwater\\s+canyon',
        nwsStates: ['WA'],
        nwsAreaKeywords: [
          'king',
          'snohomish',
          'everett',
          'cascades of snohomish',
          'stevens',
          'chelan',
          'wenatchee',
          'leavenworth',
          'douglas',
          'waterville',
          'lincoln',
          'spokane',
          'upper slopes of the eastern washington cascades',
        ],
        externalPassUrl: 'https://wsdot.com/travel/real-time/mountainpasses/stevens',
        externalPassLabel: 'WSDOT Stevens',
        waypoints: [
          { id: 'sea', name: 'Seattle', short: 'SEA', lat: 47.6062, lon: -122.3321, elevM: 'nan', elevFt: 170, miles: 0, offsetHours: 0.0 },
          { id: 'mro', name: 'Monroe', short: 'MRO', lat: 47.8554, lon: -121.971, elevM: 'nan', elevFt: 60, miles: 38, offsetHours: 0.8 },
          { id: 'stv', name: 'Stevens Pass', short: 'PASS', lat: 47.7448, lon: -121.0891, elevM: 1238, elevFt: 4061, miles: 86, offsetHours: 1.75, isPass: true },
          { id: 'eat', name: 'Wenatchee', short: 'EAT', lat: 47.4235, lon: -120.3103, elevM: 'nan', elevFt: 780, miles: 147, offsetHours: 2.85 },
          { id: 'wvl', name: 'Coulee City', short: 'CLY', lat: 47.6113, lon: -119.2915, elevM: 'nan', elevFt: 1580, miles: 215, offsetHours: 4.05 },
          { id: 'geg', name: 'Spokane', short: 'GEG', lat: 47.6588, lon: -117.426, elevM: 'nan', elevFt: 1840, miles: 310, offsetHours: 5.55 },
        ],
        cameras: [
          { title: 'US-2 MP 64.3: West Stevens Pass - Ski Lodge', url: 'https://images.wsdot.wa.gov/nc/002vc06430.jpg' },
          { title: 'US-2 MP 64.6: East Stevens Pass Summit', url: 'https://images.wsdot.wa.gov/nc/002vc06458.jpg' },
        ],
        fuelStops: [
          { city: 'Seattle', state: 'WA', lat: 47.6062, lon: -122.3321, miles: 0, spreadVsWa: 0.31, note: 'typically highest' },
          { city: 'Monroe', state: 'WA', lat: 47.8554, lon: -121.971, miles: 38, spreadVsWa: 0.12, note: 'cheaper than Sultan/Skykomish' },
          { city: 'Leavenworth', state: 'WA', lat: 47.5962, lon: -120.6615, miles: 122, spreadVsWa: 0.18, note: 'tourist town markup' },
          { city: 'Wenatchee', state: 'WA', lat: 47.4235, lon: -120.3103, miles: 147, spreadVsWa: -0.05, note: 'best mid-route stop' },
          { city: 'Davenport', state: 'WA', lat: 47.6538, lon: -118.1497, miles: 274, spreadVsWa: -0.08, note: 'last stop before Spokane' },
          { city: 'Spokane', state: 'WA', lat: 47.6588, lon: -117.426, miles: 310, spreadVsWa: -0.2, note: 'typically cheapest' },
        ],
        restStops: [
          { name: 'Nason Creek', mp: 'MP 79', dir: 'EB & WB', lat: 47.768, lon: -120.808 },
          { name: 'Waterville', mp: 'MP 142', dir: 'town stop', lat: 47.647, lon: -120.071 },
          { name: 'Davenport', mp: 'MP 249', dir: 'town stop', lat: 47.654, lon: -118.15 },
        ],
      },

      i84: {
        id: 'i84',
        label: 'I-84 / US-395 (Columbia Gorge bypass)',
        shortLabel: 'I-84/395',
        highway: 'I-5 / I-84 / US-395',
        isPrimary: false,
        distanceMiles: 524,
        baselineMinutes: 495, // ~8h 15m low-elevation interstate bypass
        passName: 'Columbia Gorge (low elev.)',
        passElevationFt: 160,
        wsdotPassMatch: null, // No Cascade mountain pass; watch Gorge wind/ice
        wsdotSummitMatch: null,
        nwacZoneMatch: 'mt hood',
        wsdotRoadPattern: '\\b(I-?5|I-?82|US\\s*-?\\s*395)\\b',
        wsdotHeadlinePattern: 'columbia\\s+gorge|kennewick|vancouver',
        nwsStates: ['WA', 'OR'],
        nwsAreaKeywords: [
          'king',
          'pierce',
          'thurston',
          'lewis',
          'cowlitz',
          'clark',
          'portland',
          'columbia river gorge',
          'hood river',
          'wasco',
          'sherman',
          'umatilla',
          'benton',
          'franklin',
          'tri-cities',
          'adams',
          'spokane',
        ],
        externalPassUrl: 'https://tripcheck.com/',
        externalPassLabel: 'ODOT TripCheck (I-84)',
        waypoints: [
          { id: 'sea', name: 'Seattle', short: 'SEA', lat: 47.6062, lon: -122.3321, elevM: 'nan', elevFt: 170, miles: 0, offsetHours: 0.0 },
          { id: 'olm', name: 'Olympia', short: 'OLM', lat: 47.0379, lon: -122.9007, elevM: 'nan', elevFt: 95, miles: 61, offsetHours: 1.0 },
          { id: 'pdx', name: 'Portland, OR', short: 'PDX', lat: 45.5152, lon: -122.6784, elevM: 'nan', elevFt: 50, miles: 174, offsetHours: 2.8 },
          { id: 'hdv', name: 'Hood River (Gorge)', short: 'GORGE', lat: 45.7054, lon: -121.5215, elevM: 49, elevFt: 160, miles: 236, offsetHours: 3.85, isPass: true },
          { id: 'psc', name: 'Kennewick', short: 'PSC', lat: 46.2112, lon: -119.1372, elevM: 'nan', elevFt: 400, miles: 382, offsetHours: 6.1 },
          { id: 'geg', name: 'Spokane', short: 'GEG', lat: 47.6588, lon: -117.426, elevM: 'nan', elevFt: 1840, miles: 524, offsetHours: 8.25 },
        ],
        cameras: [],
        fuelStops: [
          { city: 'Seattle', state: 'WA', lat: 47.6062, lon: -122.3321, miles: 0, spreadVsWa: 0.31, note: 'typically highest' },
          { city: 'Olympia', state: 'WA', lat: 47.0379, lon: -122.9007, miles: 61, spreadVsWa: -0.02, note: 'south sound stop' },
          { city: 'Portland', state: 'OR', lat: 45.5152, lon: -122.6784, miles: 174, spreadVsWa: -0.35, note: 'OR fuel tax is lower than WA' },
          { city: 'Hood River', state: 'OR', lat: 45.7054, lon: -121.5215, miles: 236, spreadVsWa: -0.25, note: 'east end of west Gorge' },
          { city: 'Kennewick', state: 'WA', lat: 46.2112, lon: -119.1372, miles: 382, spreadVsWa: -0.18, note: 'Tri-Cities refill' },
          { city: 'Spokane', state: 'WA', lat: 47.6588, lon: -117.426, miles: 524, spreadVsWa: -0.2, note: 'typically cheapest in WA' },
        ],
        restStops: [
          { name: 'Maytown', mp: 'I-5 MP 93', dir: 'NB & SB', lat: 46.895, lon: -122.912 },
          { name: 'Memaloose', mp: 'I-84 MP 73', dir: 'WB only', lat: 45.695, lon: -121.335 },
          { name: 'Boardman', mp: 'I-84 MP 160', dir: 'EB & WB', lat: 45.839, lon: -119.701 },
          { name: 'Hatton / Ritzville', mp: 'US-395', dir: 'town stop', lat: 47.128, lon: -118.38 },
        ],
      },
    },

    // Offline autocomplete & instant resolution for common PNW cities
    knownCities: [
      { label: 'Seattle, WA', name: 'Seattle', state: 'WA', short: 'SEA', lat: 47.6062, lon: -122.3321, aliases: ['seattle', 'sea'] },
      { label: 'Spokane, WA', name: 'Spokane', state: 'WA', short: 'GEG', lat: 47.6588, lon: -117.426, aliases: ['spokane', 'geg', 'spk'] },
      { label: 'Bellevue, WA', name: 'Bellevue', state: 'WA', short: 'BEL', lat: 47.6101, lon: -122.2015, aliases: ['bellevue'] },
      { label: 'Tacoma, WA', name: 'Tacoma', state: 'WA', short: 'TAC', lat: 47.2529, lon: -122.4443, aliases: ['tacoma'] },
      { label: 'Everett, WA', name: 'Everett', state: 'WA', short: 'PAE', lat: 47.979, lon: -122.2021, aliases: ['everett'] },
      { label: 'Bellingham, WA', name: 'Bellingham', state: 'WA', short: 'BLI', lat: 48.7519, lon: -122.4787, aliases: ['bellingham', 'bli'] },
      { label: 'Olympia, WA', name: 'Olympia', state: 'WA', short: 'OLM', lat: 47.0379, lon: -122.9007, aliases: ['olympia'] },
      { label: 'Vancouver, WA', name: 'Vancouver', state: 'WA', short: 'VANC', lat: 45.6387, lon: -122.6615, aliases: ['vancouver wa', 'vancouver, wa'] },
      { label: 'Portland, OR', name: 'Portland', state: 'OR', short: 'PDX', lat: 45.5152, lon: -122.6784, aliases: ['portland', 'pdx'] },
      { label: 'Bend, OR', name: 'Bend', state: 'OR', short: 'RDM', lat: 44.0582, lon: -121.3153, aliases: ['bend'] },
      { label: 'Ellensburg, WA', name: 'Ellensburg', state: 'WA', short: 'ELN', lat: 46.9965, lon: -120.5478, aliases: ['ellensburg'] },
      { label: 'Cle Elum, WA', name: 'Cle Elum', state: 'WA', short: 'CLE', lat: 47.1954, lon: -120.9392, aliases: ['cle elum'] },
      { label: 'Wenatchee, WA', name: 'Wenatchee', state: 'WA', short: 'EAT', lat: 47.4235, lon: -120.3103, aliases: ['wenatchee'] },
      { label: 'Leavenworth, WA', name: 'Leavenworth', state: 'WA', short: 'LVW', lat: 47.5962, lon: -120.6615, aliases: ['leavenworth'] },
      { label: 'Yakima, WA', name: 'Yakima', state: 'WA', short: 'YKM', lat: 46.6021, lon: -120.5059, aliases: ['yakima'] },
      { label: 'Moses Lake, WA', name: 'Moses Lake', state: 'WA', short: 'MWH', lat: 47.1301, lon: -119.2781, aliases: ['moses lake'] },
      { label: 'Kennewick, WA', name: 'Kennewick', state: 'WA', short: 'PSC', lat: 46.2112, lon: -119.1372, aliases: ['kennewick', 'tri-cities', 'pasco', 'richland'] },
      { label: 'Walla Walla, WA', name: 'Walla Walla', state: 'WA', short: 'ALW', lat: 46.0646, lon: -118.343, aliases: ['walla walla'] },
      { label: 'Pullman, WA', name: 'Pullman', state: 'WA', short: 'PUW', lat: 46.7298, lon: -117.1817, aliases: ['pullman'] },
      { label: "Coeur d'Alene, ID", name: "Coeur d'Alene", state: 'ID', short: 'COE', lat: 47.6777, lon: -116.7805, aliases: ['coeur dalene', "coeur d'alene", 'cda'] },
      { label: 'Boise, ID', name: 'Boise', state: 'ID', short: 'BOI', lat: 43.615, lon: -116.2023, aliases: ['boise', 'boi'] },
      { label: 'Missoula, MT', name: 'Missoula', state: 'MT', short: 'MSO', lat: 46.8721, lon: -113.994, aliases: ['missoula', 'mso'] },
    ],

    // Default vehicle + curated PNW presets (supplemented by vehicles.json or live EPA lookup)
    defaultVehicleId: '4runner-2020-2024',
    vehicles: [
      { id: '4runner-2020-2024', label: "Toyota 4Runner '20-'24 4WD (5th gen V6)", shortLabel: "4Runner '20-'24 4WD", engine: '4.0L V6 (5-spd)', drive: '4WD', epaCity: 16, epaHwy: 19, epaComb: 17, defaultMpg: 18, tankGal: 23.0, screenNote: '8.0" embedded, wired CarPlay' },
      { id: '4runner-2014-2019', label: "Toyota 4Runner '14-'19 4WD (5th gen V6)", shortLabel: "4Runner '14-'19 4WD", engine: '4.0L V6 (5-spd)', drive: '4WD', epaCity: 17, epaHwy: 20, epaComb: 18, defaultMpg: 19, tankGal: 23.0, screenNote: '6.1" embedded Entune, no CarPlay' },
      { id: '4runner-2010-2013', label: "Toyota 4Runner '10-'13 4WD (5th gen V6)", shortLabel: "4Runner '10-'13 4WD", engine: '4.0L V6 (5-spd)', drive: '4WD', epaCity: 17, epaHwy: 22, epaComb: 19, defaultMpg: 20, tankGal: 23.0, screenNote: 'Monochrome std; opt. 6.1" nav' },
      { id: '4runner-2025-turbo', label: "Toyota 4Runner '25+ 4WD (6th gen turbo)", shortLabel: "4Runner '25+ 4WD", engine: '2.4L turbo I4', drive: '4WD', epaCity: 19, epaHwy: 25, epaComb: 21, defaultMpg: 23, tankGal: 19.0, screenNote: '8" or 14" floating tablet' },
      { id: '4runner-2025-hybrid', label: "Toyota 4Runner '25+ i-FORCE MAX (hybrid)", shortLabel: "4Runner '25+ Hybrid", engine: '2.4L turbo hybrid', drive: '4WD', epaCity: 23, epaHwy: 24, epaComb: 23, defaultMpg: 23, tankGal: 19.0, screenNote: '8" or 14" floating tablet' },
      { id: 'tacoma-v6-4wd', label: "Toyota Tacoma '16-'23 V6 4WD", shortLabel: 'Tacoma V6 4WD', engine: '3.5L V6', drive: '4WD', epaCity: 18, epaHwy: 22, epaComb: 20, defaultMpg: 20, tankGal: 21.1, screenNote: '-' },
      { id: 'tacoma-2024-4wd', label: "Toyota Tacoma '24+ Turbo 4WD", shortLabel: "Tacoma '24+ 4WD", engine: '2.4L turbo I4', drive: '4WD', epaCity: 19, epaHwy: 24, epaComb: 21, defaultMpg: 22, tankGal: 18.2, screenNote: '-' },
      { id: 'rav4-awd', label: "Toyota RAV4 '19+ Gas AWD", shortLabel: 'RAV4 AWD', engine: '2.5L I4', drive: 'AWD', epaCity: 27, epaHwy: 33, epaComb: 29, defaultMpg: 31, tankGal: 14.5, screenNote: '-' },
      { id: 'rav4-hybrid', label: 'Toyota RAV4 Hybrid AWD', shortLabel: 'RAV4 Hybrid', engine: '2.5L I4 hybrid', drive: 'AWD', epaCity: 41, epaHwy: 38, epaComb: 39, defaultMpg: 37, tankGal: 14.5, screenNote: '-' },
      { id: 'highlander-hybrid', label: 'Toyota Highlander Hybrid AWD', shortLabel: 'Highlander Hybrid', engine: '2.5L I4 hybrid', drive: 'AWD', epaCity: 35, epaHwy: 34, epaComb: 35, defaultMpg: 33, tankGal: 17.1, screenNote: '-' },
      { id: 'prius-awd', label: "Toyota Prius '23+ AWD", shortLabel: 'Prius AWD', engine: '2.0L I4 hybrid', drive: 'AWD', epaCity: 49, epaHwy: 50, epaComb: 49, defaultMpg: 48, tankGal: 10.5, screenNote: '-' },
      { id: 'camry-hybrid', label: 'Toyota Camry Hybrid', shortLabel: 'Camry Hybrid', engine: '2.5L I4 hybrid', drive: 'FWD', epaCity: 51, epaHwy: 53, epaComb: 52, defaultMpg: 49, tankGal: 13.0, screenNote: '-' },
      { id: 'corolla-sedan', label: 'Toyota Corolla 2.0L', shortLabel: 'Corolla', engine: '2.0L I4', drive: 'FWD', epaCity: 32, epaHwy: 41, epaComb: 35, defaultMpg: 38, tankGal: 13.2, screenNote: '-' },
      { id: 'subaru-outback', label: 'Subaru Outback 2.5L AWD', shortLabel: 'Outback AWD', engine: '2.5L H4', drive: 'AWD', epaCity: 26, epaHwy: 32, epaComb: 28, defaultMpg: 30, tankGal: 18.5, screenNote: '-' },
      { id: 'subaru-outback-xt', label: 'Subaru Outback XT Turbo AWD', shortLabel: 'Outback XT AWD', engine: '2.4L turbo H4', drive: 'AWD', epaCity: 22, epaHwy: 29, epaComb: 25, defaultMpg: 26, tankGal: 18.5, screenNote: '-' },
      { id: 'subaru-forester', label: 'Subaru Forester AWD', shortLabel: 'Forester AWD', engine: '2.5L H4', drive: 'AWD', epaCity: 26, epaHwy: 33, epaComb: 29, defaultMpg: 30, tankGal: 16.6, screenNote: '-' },
      { id: 'subaru-crosstrek', label: 'Subaru Crosstrek AWD', shortLabel: 'Crosstrek AWD', engine: '2.5L H4', drive: 'AWD', epaCity: 26, epaHwy: 33, epaComb: 29, defaultMpg: 30, tankGal: 16.6, screenNote: '-' },
      { id: 'honda-crv-awd', label: 'Honda CR-V Turbo AWD', shortLabel: 'CR-V AWD', engine: '1.5L turbo I4', drive: 'AWD', epaCity: 27, epaHwy: 32, epaComb: 29, defaultMpg: 30, tankGal: 14.0, screenNote: '-' },
      { id: 'honda-crv-hybrid', label: 'Honda CR-V Hybrid AWD', shortLabel: 'CR-V Hybrid', engine: '2.0L I4 hybrid', drive: 'AWD', epaCity: 40, epaHwy: 34, epaComb: 37, defaultMpg: 34, tankGal: 14.0, screenNote: '-' },
      { id: 'honda-civic', label: 'Honda Civic 2.0L', shortLabel: 'Civic', engine: '2.0L I4', drive: 'FWD', epaCity: 31, epaHwy: 40, epaComb: 35, defaultMpg: 38, tankGal: 12.4, screenNote: '-' },
      { id: 'mazda-cx5', label: 'Mazda CX-5 AWD', shortLabel: 'CX-5 AWD', engine: '2.5L I4', drive: 'AWD', epaCity: 26, epaHwy: 31, epaComb: 28, defaultMpg: 29, tankGal: 15.3, screenNote: '-' },
      { id: 'ford-f150-4wd', label: 'Ford F-150 2.7L EcoBoost 4WD', shortLabel: 'F-150 4WD', engine: '2.7L V6 turbo', drive: '4WD', epaCity: 18, epaHwy: 24, epaComb: 20, defaultMpg: 21, tankGal: 36.0, screenNote: '-' },
      { id: 'ford-maverick-hybrid', label: 'Ford Maverick Hybrid', shortLabel: 'Maverick Hybrid', engine: '2.5L I4 hybrid', drive: 'FWD', epaCity: 42, epaHwy: 33, epaComb: 37, defaultMpg: 34, tankGal: 13.8, screenNote: '-' },
      { id: 'ford-bronco-4wd', label: 'Ford Bronco 2.3L 4WD', shortLabel: 'Bronco 4WD', engine: '2.3L I4 turbo', drive: '4WD', epaCity: 20, epaHwy: 21, epaComb: 20, defaultMpg: 20, tankGal: 20.8, screenNote: '-' },
      { id: 'jeep-wrangler-4wd', label: 'Jeep Wrangler Unlimited 4WD', shortLabel: 'Wrangler 4WD', engine: '2.0L turbo / 3.6L V6', drive: '4WD', epaCity: 19, epaHwy: 24, epaComb: 21, defaultMpg: 20, tankGal: 21.5, screenNote: '-' },
      // EV presets (efficiency in mi/kWh, batteryKwh = usable capacity)
      { id: 'ev-model-y-lr', label: 'Tesla Model Y LR AWD (EV)', shortLabel: 'Model Y LR (EV)', isEv: true, engine: 'Dual-motor EV', drive: 'AWD', miPerKwh: 3.4, batteryKwh: 75, defaultMpg: 3.4, tankGal: 75, screenNote: '15" center touchscreen' },
      { id: 'ev-ioniq5-awd', label: 'Hyundai Ioniq 5 LR AWD (EV)', shortLabel: 'Ioniq 5 (EV)', isEv: true, engine: 'Dual-motor EV', drive: 'AWD', miPerKwh: 3.2, batteryKwh: 77, defaultMpg: 3.2, tankGal: 77, screenNote: '12.3" touchscreen' },
      { id: 'ev-rivian-r1s', label: 'Rivian R1S / R1T Dual (EV)', shortLabel: 'Rivian R1 (EV)', isEv: true, engine: 'Dual-motor EV', drive: 'AWD', miPerKwh: 2.3, batteryKwh: 105, defaultMpg: 2.3, tankGal: 105, screenNote: '15.6" touchscreen' },
      { id: 'ev-lightning-er', label: 'Ford F-150 Lightning ER (EV)', shortLabel: 'Lightning ER (EV)', isEv: true, engine: 'Dual-motor EV', drive: '4WD', miPerKwh: 2.1, batteryKwh: 131, defaultMpg: 2.1, tankGal: 131, screenNote: '15.5" touchscreen' },
      { id: 'ev-bolt', label: 'Chevy Bolt EV / EUV (EV)', shortLabel: 'Bolt (EV)', isEv: true, engine: 'Single-motor EV', drive: 'FWD', miPerKwh: 3.9, batteryKwh: 65, defaultMpg: 3.9, tankGal: 65, screenNote: '10.2" touchscreen' },
    ],

    evRates: {
      home: 0.12, // Typical WA residential $/kWh
      fast: 0.48, // Typical I-90 DC fast charger $/kWh
      blend: 0.3, // Simple midpoint when starting full & topping up
    },

    // Optional wear-and-tear / maintenance estimate ($/mi) for Drive vs. Fly toggle
    wearPerMile: 0.25,

    gasFallback: {
      wa: 4.06,
      seattle: 4.37,
      period: 'fallback',
    },

    // Reference comparison modes for Seattle <-> Spokane (one-way; doubled for round-trip)
    // Live Amtrak status comes from Amtraker v3; flights link to Google Flights.
    referenceModes: {
      flight: {
        costAvg: 145,
        costMin: 90,
        costMax: 210,
        toAirportMin: 40,
        airportBufferMin: 120,
        inTransitMin: 75,
        fromAirportMin: 30,
        frequency: 'multiple/day',
        notes: 'Typical economy 2–4w out ($250–$350+ last-min/holiday); excl. transit, parking, bags.',
      },
      train: {
        costAvg: 80,
        costMin: 45,
        costMax: 130,
        toStationMin: 30,
        stationBufferMin: 30,
        fromStationMin: 15,
        eastbound: {
          trainNum: '8',
          label: 'Amtrak #8 Empire Builder',
          inTransitMin: 462, // ~7h 42m (~4:55 PM SEA -> ~12:37 AM SPK)
          frequency: '1x/day (~4:55p)',
          depStation: 'SEA',
          arrStation: 'SPK',
          notes: 'Coach advance avg ($150+ close-in); arrives ~12:40a; delays common.',
        },
        westbound: {
          trainNum: '7',
          label: 'Amtrak #7 Empire Builder',
          inTransitMin: 490, // ~8h 10m (~3:19 AM SPK -> ~11:29 AM SEA)
          frequency: '1x/day (~3:19a)',
          depStation: 'SPK',
          arrStation: 'SEA',
          notes: 'Coach advance avg ($150+ close-in); starts in Chicago; delays common.',
        },
        bookingUrl: 'https://www.amtrak.com/empire-builder-train',
      },
    },

    apis: {
      wsdotPass: 'https://data.wsdot.wa.gov/arcgis/rest/services/TravelInformation/TravelInfoMtPassReports/FeatureServer/0/query',
      wsdotAlerts: 'https://data.wsdot.wa.gov/arcgis/rest/services/TravelInformation/TravelInfoRoadAlerts/FeatureServer/0/query',
      wsdotWeather: 'https://data.wsdot.wa.gov/arcgis/rest/services/TravelInformation/TravelInfoCamerasWeather/FeatureServer/1/query',
      wsdotTravelTimes: 'https://wsdot.wa.gov/Traffic/api/TravelTimes/TravelTimesREST.svc/GetTravelTimesAsJson',
      wsdotPassRest: 'https://wsdot.wa.gov/Traffic/api/MountainPassConditions/MountainPassConditionsREST.svc/GetMountainPassConditionsAsJson',
      nwsAlerts: 'https://api.weather.gov/alerts/active',
      openMeteo: 'https://api.open-meteo.com/v1/forecast',
      openMeteoAq: 'https://air-quality-api.open-meteo.com/v1/air-quality',
      openMeteoGeocode: 'https://geocoding-api.open-meteo.com/v1/search',
      nwac: 'https://api.avalanche.org/v2/public/products/map-layer/NWAC',
      amtraker: 'https://api-v3.amtraker.com/v3/trains',
      eiaGas: 'https://api.eia.gov/v2/petroleum/pri/gnd/data/',
      googlePlacesNearby: 'https://places.googleapis.com/v1/places:searchNearby',
      epaRest: 'https://www.fueleconomy.gov/ws/rest',
      epaZip: 'https://www.fueleconomy.gov/feg/epadata/vehicles.csv.zip',
      osrmRoute: 'https://router.project-osrm.org/route/v1/driving',
      tomtomRoute: 'https://api.tomtom.com/routing/1/calculateRoute',
      liveExtras: 'live.json',
      historyLog: 'data/log.tsv',
      vehiclesCatalog: 'vehicles.json',
    },

    // Modeled traffic delay (minutes by PT hour 0..23).
    // Eastbound: keyed by Seattle departure hour.
    // Westbound: keyed by approximate Seattle/pass approach hour.
    trafficModel: {
      weekday: [
        0, 0, 0, 0, 0, 2, 5, 10, 14, 8, 4, 4, 6, 8, 15, 28, 42, 38, 20, 10, 4, 2, 0, 0,
      ],
      weekdayWbApproach: [
        0, 0, 0, 0, 0, 4, 15, 32, 36, 18, 8, 6, 6, 8, 12, 20, 26, 22, 12, 6, 2, 0, 0, 0,
      ],
      friday: [
        0, 0, 0, 0, 0, 2, 5, 10, 12, 8, 6, 8, 10, 15, 28, 45, 55, 45, 26, 12, 6, 3, 0, 0,
      ],
      weekend: [
        0, 0, 0, 0, 0, 0, 2, 5, 8, 10, 10, 10, 8, 8, 6, 6, 5, 4, 2, 0, 0, 0, 0, 0,
      ],
      weekendSkiWinterEb: [
        0, 0, 0, 0, 0, 0, 8, 20, 22, 12, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ],
      weekendSkiWinterWb: [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 12, 22, 26, 20, 10, 4, 0, 0, 0, 0,
      ],
    },
  };

  // Backwards-compatible alias for default primary corridor
  CONFIG.route = CONFIG.corridors[CONFIG.defaultCorridorId];

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CONFIG;
  } else {
    root.GO_SPOKANE_CONFIG = CONFIG;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
