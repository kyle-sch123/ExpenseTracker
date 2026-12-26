// South African merchants, so a typed "checkers 450" or "R600 engen" can be
// categorised without spending an AI call.
//
// Each entry is [display name, category, ...extra spellings]. The display name
// itself always matches too. Longer spellings win over shorter ones.

const LIST = [
  // Groceries
  ['Checkers', 'groceries', 'checkers hyper'],
  ['Checkers Sixty60', 'groceries', 'sixty60', 'sixty 60', '60sixty', '60/60'],
  ['Shoprite', 'groceries', 'shop rite'],
  ['Usave', 'groceries', 'u-save'],
  ['Pick n Pay', 'groceries', 'pick and pay', 'pick & pay', "pick 'n pay", 'picknpay', 'pnp', 'pnp asap', 'pick n pay asap'],
  ['Boxer', 'groceries', 'boxer superstores'],
  ['Woolworths', 'groceries', 'woolies', 'woolworths food', 'woolies food', 'woolies dash'],
  ['Spar', 'groceries', 'superspar', 'kwikspar', 'super spar', 'kwik spar'],
  ["Food Lover's Market", 'groceries', 'food lovers', 'food lovers market', "food lover's", 'fruit & veg city', 'fruit and veg city'],
  ['Makro', 'groceries'],
  ['OK Foods', 'groceries', 'ok grocer', 'ok minimark'],
  ['Cambridge Food', 'groceries'],
  ['Choppies', 'groceries'],
  ['Impala Fruit & Veg', 'groceries', 'impala'],
  ['Tops at Spar', 'dining', 'tops', 'spar tops'],
  ['Checkers LiquorShop', 'dining', 'liquorshop', 'liquor city', 'ultra liquors'],

  // Fuel
  ['Engen', 'gas', 'engen quickshop'],
  ['Shell', 'gas', 'shell ultra city'],
  ['Sasol', 'gas'],
  ['BP', 'gas', 'bp express'],
  ['Astron Energy', 'gas', 'astron'],
  ['Caltex', 'gas'],
  ['TotalEnergies', 'gas', 'total garage', 'total energies'],
  ['Puma Energy', 'gas', 'puma garage'],

  // Transport
  ['Uber', 'transport'],
  ['Bolt', 'transport', 'taxify'],
  ['inDrive', 'transport', 'in drive', 'indriver'],
  ['Gautrain', 'transport'],
  ['MyCiTi', 'transport', 'my citi'],
  ['Rea Vaya', 'transport'],
  ['Metrorail', 'transport', 'prasa'],
  ['Golden Arrow', 'transport'],
  ['SANRAL', 'transport', 'e-tag', 'etag'],
  ['Tiger Wheel & Tyre', 'transport', 'tiger wheel', 'tiger wheel and tyre'],
  ['Supa Quick', 'transport', 'supaquick'],
  ['Midas', 'transport'],
  ['AutoZone', 'transport', 'auto zone'],

  // Pharmacy and health
  ['Clicks', 'pharmacy'],
  ['Dis-Chem', 'pharmacy', 'dischem', 'dis chem'],
  ['Medirite', 'pharmacy'],
  ['Alpha Pharm', 'pharmacy', 'alphapharm'],
  ['Link Pharmacy', 'pharmacy'],
  ['Netcare', 'health'],
  ['Mediclinic', 'health', 'medi clinic'],
  ['Life Healthcare', 'health'],
  ['Lancet', 'health', 'lancet laboratories'],
  ['Ampath', 'health'],
  ['PathCare', 'health'],
  ['Spec-Savers', 'health', 'specsavers', 'spec savers'],
  ['Virgin Active', 'health'],
  ['Planet Fitness', 'health'],
  ['Discovery Health', 'health'],
  ['Bonitas', 'health'],
  ['Momentum Health', 'health'],

  // Eating out
  ["Nando's", 'dining', 'nandos'],
  ['KFC', 'dining'],
  ["McDonald's", 'dining', 'mcdonalds', 'mcd', 'maccas', 'mcdees'],
  ['Steers', 'dining'],
  ['Wimpy', 'dining'],
  ['Spur', 'dining'],
  ['Debonairs', 'dining', 'debonairs pizza'],
  ["Roman's Pizza", 'dining', 'romans pizza', 'romans'],
  ["Domino's", 'dining', 'dominos'],
  ['Pizza Hut', 'dining'],
  ['Fishaways', 'dining'],
  ['Chicken Licken', 'dining'],
  ['Hungry Lion', 'dining'],
  ['Burger King', 'dining'],
  ['Galito’s', 'dining', "galito's", 'galitos'],
  ['Ocean Basket', 'dining'],
  ['Mugg & Bean', 'dining', 'mugg and bean', 'mugg n bean'],
  ['Vida e Caffè', 'dining', 'vida', 'vida e caffe', 'vida e'],
  ['Seattle Coffee', 'dining', 'seattle coffee co'],
  ['Starbucks', 'dining'],
  ['Bootlegger', 'dining', 'bootleggers'],
  ['Tashas', 'dining'],
  ['Kauai', 'dining'],
  ['RocoMamas', 'dining', 'rocomama', 'roco mamas'],
  ['Simply Asia', 'dining'],
  ['Col’Cacchio', 'dining', "col'cacchio", 'colcacchio'],
  ['Panarottis', 'dining'],
  ["Krispy Kreme", 'dining'],
  ['Uber Eats', 'dining', 'ubereats'],
  ['Mr D', 'dining', 'mr d food', 'mrd', 'mr delivery'],

  // Shopping
  ['Takealot', 'shopping', 'take a lot', 'takealot.com'],
  ['Amazon', 'shopping', 'amazon.co.za'],
  ['Temu', 'shopping'],
  ['Shein', 'shopping'],
  ['Superbalist', 'shopping'],
  ['Bash', 'shopping'],
  ['Mr Price', 'shopping', 'mrp', 'mr price sport', 'mr price home', 'mr p'],
  ['Pep', 'shopping', 'pep stores', 'pep home'],
  ['Ackermans', 'shopping'],
  ['Edgars', 'shopping'],
  ['Jet', 'shopping'],
  ['Truworths', 'shopping'],
  ['Foschini', 'shopping'],
  ['Markham', 'shopping'],
  ['Exact', 'shopping'],
  ['Cotton On', 'shopping', 'cottonon'],
  ['H&M', 'shopping', 'h and m'],
  ['Zara', 'shopping'],
  ['Totalsports', 'shopping', 'total sports'],
  ['Sportsmans Warehouse', 'shopping', "sportsman's warehouse"],
  ['Sportscene', 'shopping'],
  ['Decathlon', 'shopping'],
  ['Cape Union Mart', 'shopping'],
  ['Game', 'shopping', 'game stores'],
  ['Incredible Connection', 'shopping', 'incredible'],
  ['HiFi Corp', 'shopping', 'hifi corporation'],
  ['iStore', 'shopping', 'i store'],
  ['Exclusive Books', 'shopping'],
  ['CNA', 'shopping'],
  ['PNA', 'education'],
  ['Toys R Us', 'shopping', 'toysrus'],
  ['Baby City', 'shopping'],
  ['Crazy Store', 'shopping', 'the crazy store'],
  ['Typo', 'shopping'],
  ['Clicks Baby', 'shopping'],

  // Home
  ['Builders', 'home', 'builders warehouse', 'builders express'],
  ['Cashbuild', 'home'],
  ['Leroy Merlin', 'home'],
  ['Build It', 'home'],
  ['BUCO', 'home'],
  ['@home', 'home', 'at home store'],
  ['Coricraft', 'home'],
  ['Sheet Street', 'home'],
  ['Volpes', 'home'],
  ['OK Furniture', 'home'],
  ['Russells', 'home'],
  ['SweepSouth', 'home', 'sweep south'],

  // Utilities, airtime and data
  ['Eskom', 'utilities'],
  ['City Power', 'utilities'],
  ['City of Cape Town', 'utilities'],
  ['City of Joburg', 'utilities', 'city of johannesburg', 'joburg water'],
  ['City of Tshwane', 'utilities', 'tshwane'],
  ['eThekwini', 'utilities', 'ethekwini municipality'],
  ['Vodacom', 'airtime', 'vodapay'],
  ['MTN', 'airtime', 'momo'],
  ['Cell C', 'airtime', 'cellc'],
  ['Telkom', 'airtime'],
  ['Rain', 'airtime', 'rain mobile'],
  ['Afrihost', 'airtime'],
  ['Webafrica', 'airtime', 'web africa'],
  ['Cool Ideas', 'airtime'],
  ['Vumatel', 'airtime', 'vuma'],
  ['Openserve', 'airtime'],

  // Subscriptions and entertainment
  ['Netflix', 'subscriptions'],
  ['Showmax', 'subscriptions'],
  ['Disney+', 'subscriptions', 'disney plus', 'disney'],
  ['Amazon Prime', 'subscriptions', 'prime video'],
  ['YouTube Premium', 'subscriptions', 'youtube'],
  ['Spotify', 'subscriptions'],
  ['Apple Music', 'subscriptions'],
  ['iCloud', 'subscriptions'],
  ['Google One', 'subscriptions'],
  ['Audible', 'subscriptions'],
  ['ChatGPT', 'subscriptions', 'openai'],
  ['Claude', 'subscriptions', 'claude.ai'],
  ['Canva', 'subscriptions'],
  ['Microsoft 365', 'subscriptions', 'office 365'],
  ['DStv', 'subscriptions', 'multichoice'],
  ['Xbox Game Pass', 'subscriptions', 'game pass'],
  ['PlayStation Plus', 'subscriptions', 'ps plus', 'psn'],
  ['Ster-Kinekor', 'entertainment', 'ster kinekor'],
  ['Nu Metro', 'entertainment'],
  ['Computicket', 'entertainment'],
  ['Webtickets', 'entertainment'],
  ['Quicket', 'entertainment'],
  ['Ticketmaster', 'entertainment'],
  ['Steam', 'entertainment'],
  ['Betway', 'entertainment'],
  ['Hollywoodbets', 'entertainment', 'hollywood bets'],

  // Insurance, travel, fees
  ['OUTsurance', 'insurance', 'out surance'],
  ['Discovery Insure', 'insurance'],
  ['Santam', 'insurance'],
  ['MiWay', 'insurance', 'mi way'],
  ['King Price', 'insurance'],
  ['Naked Insurance', 'insurance'],
  ['Budget Insurance', 'insurance'],
  ['Old Mutual', 'insurance'],
  ['Sanlam', 'insurance'],
  ['Avbob', 'insurance'],
  ['FlySafair', 'travel', 'safair'],
  ['Airlink', 'travel'],
  ['LIFT Airline', 'travel'],
  ['CemAir', 'travel'],
  ['SAA', 'travel', 'south african airways'],
  ['Airbnb', 'travel', 'air bnb'],
  ['Booking.com', 'travel'],
  ['LekkeSlaap', 'travel', 'lekke slaap'],
  ['SANParks', 'travel'],
  ['Protea Hotel', 'travel'],
  ['City Lodge', 'travel'],
  ['Tsogo Sun', 'travel'],
  ['PostNet', 'fees', 'post net'],
  ['SARS', 'fees'],

  // Education
  ['UNISA', 'education'],
  ['Udemy', 'education'],
  ['Coursera', 'education'],
  ['Van Schaik', 'education'],
];

/** Lower-case, strip accents and punctuation, collapse spaces. */
export function normalizeMerchant(text) {
  return String(text || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9@+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ALIASES = LIST
  .flatMap(([name, category, ...others]) =>
    [name, ...others].map(alias => ({ alias: normalizeMerchant(alias), name, category })))
  .sort((a, b) => b.alias.length - a.alias.length);

const EXACT = new Map(ALIASES.map(a => [a.alias, a]));

// Merchants whose name is also an everyday word. In a sentence they only count
// after "at" or "from" ("jacket at jet"), so "rain jacket" is not a phone bill.
const EVERYDAY_WORDS = new Set([
  'game', 'rain', 'shell', 'jet', 'exact', 'bash', 'bolt', 'spur', 'tops', 'impala', 'typo',
  'midas', 'momo', 'vida', 'incredible', 'steam', 'vuma', 'boxer', 'claude', 'disney',
]);

/**
 * Find a known merchant.
 * @param {string} text
 * @param {{ isName?: boolean }} options - isName: the text is a merchant name
 *   (from a receipt), not a sentence, so everyday words are safe to match.
 * @returns {{ name: string, category: string, alias: string } | null}
 */
export function findMerchant(text, { isName = false } = {}) {
  const normalized = normalizeMerchant(text);
  if (!normalized) return null;
  const exact = EXACT.get(normalized);
  if (exact) return exact;
  const haystack = ` ${normalized} `;
  return ALIASES.find(({ alias }) => {
    if (!haystack.includes(` ${alias} `)) return false;
    if (isName || !EVERYDAY_WORDS.has(alias)) return true;
    return [' at ', ' from ', ' @ ', ' by '].some(cue => haystack.includes(`${cue}${alias} `));
  }) || null;
}

/** For names that were cut off: "virgin act" is Virgin Active. */
export function findMerchantByStart(text) {
  const start = normalizeMerchant(text);
  return start.length >= 6 ? ALIASES.find(({ alias }) => alias.startsWith(start)) || null : null;
}

/**
 * Key used to recognise "the same merchant" across receipts, so that
 * "WOOLWORTHS SANDTON 1234" and "Woolies" share one learned category.
 */
export function merchantKey(name) {
  const known = findMerchant(name, { isName: true });
  if (known) return normalizeMerchant(known.name);
  return normalizeMerchant(name)
    .replace(/\b(pty|ltd|cc|inc|t a|store|branch|sa|south africa)\b/g, ' ')
    .replace(/\b\d+\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || normalizeMerchant(name);
}
