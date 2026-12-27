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
  ['Spar', 'groceries', 'superspar', 'kwikspar', 'super spar', 'kwik spar', 'spar2u'],
  ["Food Lover's Market", 'groceries', 'food lovers', 'food lovers market', "food lover's", 'fruit & veg city', 'fruit and veg city'],
  ['Makro', 'groceries'],
  ['OK Foods', 'groceries', 'ok grocer', 'ok minimark'],
  ['Cambridge Food', 'groceries'],
  ['Choppies', 'groceries'],
  ['Impala Fruit & Veg', 'groceries', 'impala'],
  ['Eskort', 'groceries'],
  ['Saverite', 'groceries', 'save rite'],
  ['President Hyper', 'groceries'],
  ['Meat World', 'groceries'],
  ['UCOOK', 'groceries'],
  ['Faithful to Nature', 'groceries'],
  ['Tops at Spar', 'dining', 'tops', 'spar tops'],
  ['Checkers LiquorShop', 'dining', 'liquorshop'],
  ['Liquor City', 'dining'],
  ['Ultra Liquors', 'dining'],
  ['Norman Goodfellows', 'dining'],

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
  ['Hi-Q', 'transport', 'hiq'],
  ['Kwik Fit', 'transport', 'kwikfit'],
  ['Battery Centre', 'transport'],
  ['PG Glass', 'transport', 'pg glass'],
  ['Glasfit', 'transport'],
  ['Autoglass', 'transport'],
  ['Dekra', 'transport'],
  ['Bakwena', 'transport'],
  ['Putco', 'transport'],
  ['Admyt', 'transport'],
  ['Netstar', 'transport'],
  ['Tracker', 'transport'],
  ['Cartrack', 'transport'],
  ['WesBank', 'transport'],
  ['MFC', 'transport'],
  ['Motus', 'transport'],

  // Pharmacy and health
  ['Clicks', 'pharmacy'],
  ['Dis-Chem', 'pharmacy', 'dischem', 'dis chem'],
  ['Medirite', 'pharmacy'],
  ['Alpha Pharm', 'pharmacy', 'alphapharm'],
  ['Link Pharmacy', 'pharmacy'],
  ['Wellness Warehouse', 'pharmacy'],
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
  ['GEMS', 'health'],
  ['Medihelp', 'health'],
  ['Bestmed', 'health'],
  ['Fedhealth', 'health'],
  ['Medshield', 'health'],
  ['Profmed', 'health'],
  ['Polmed', 'health'],
  ['Bankmed', 'health'],
  ['Discovery Vitality', 'health', 'vitality'],
  ['Intercare', 'health'],
  ['Mellins', 'health'],
  ['Torga Optical', 'health', 'torga'],
  ['Execuspecs', 'health'],
  ['Zone Fitness', 'health'],

  // Eating out
  ["Nando's", 'dining', 'nandos'],
  ['KFC', 'dining'],
  ["McDonald's", 'dining', 'mcdonalds', 'mcd', 'maccas', 'maccies', 'mcdees'],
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
  ['Col’Cacchio', 'dining', "col'cacchio", 'colcacchio', 'col cacchio'],
  ['Panarottis', 'dining'],
  ["Krispy Kreme", 'dining'],
  ['Subway', 'dining'],
  ['Barcelos', 'dining'],
  ["Pedros", 'dining'],
  ['Mochachos', 'dining'],
  ["Zebro's", 'dining', 'zebros'],
  ['Chesanyama', 'dining', 'chesa nyama'],
  ['King Pie', 'dining'],
  ['Scooters Pizza', 'dining'],
  ['Andiccio24', 'dining', 'andiccio'],
  ["John Dory's", 'dining', 'john dorys'],
  ['Hussar Grill', 'dining', 'the hussar grill'],
  ['Cattle Baron', 'dining'],
  ["Turn 'n Tender", 'dining', 'turn n tender'],
  ['Doppio Zero', 'dining', 'doppio'],
  ['Primi', 'dining', 'primi piatti'],
  ['Wiesenhof', 'dining'],
  ['Fego Caffe', 'dining', 'fego'],
  ['Fournos', 'dining'],
  ['Milky Lane', 'dining', 'milkylane'],
  ["Marcel's", 'dining', 'marcels'],
  ['Wakaberry', 'dining'],
  ['Sausage Saloon', 'dining'],
  ['Anat', 'dining'],
  ['Beerhouse', 'dining'],
  ['Uber Eats', 'dining', 'ubereats'],
  ['Mr D', 'dining', 'mr d food', 'mrd', 'mr delivery'],

  // Shopping
  ['Takealot', 'shopping', 'take a lot', 'takealot.com'],
  ['Amazon', 'shopping', 'amazon.co.za'],
  ['Temu', 'shopping'],
  ['Shein', 'shopping'],
  ['Superbalist', 'shopping'],
  ['Bash', 'shopping'],
  ['Mr Price', 'shopping', 'mrp', 'mr price sport', 'mr p'],
  ['Mr Price Home', 'home', 'mrp home'],
  ['Mr Price Mobile', 'airtime', 'mrp mobile'],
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
  ['HiFi Corp', 'shopping', 'hifi corporation', 'hi-fi corp', 'hi-fi corporation'],
  ['iStore', 'shopping', 'i store'],
  ['Exclusive Books', 'shopping'],
  ['CNA', 'shopping'],
  ['PNA', 'education'],
  ['Toys R Us', 'shopping', 'toysrus'],
  ['Baby City', 'shopping'],
  ['Crazy Store', 'shopping', 'the crazy store'],
  ['Typo', 'shopping'],
  ['Adidas', 'shopping'],
  ['Nike', 'shopping'],
  ['Puma', 'shopping'],
  ['Skechers', 'shopping'],
  ['Levi’s', 'shopping', "levi's", 'levis'],
  ['Studio 88', 'shopping', 'studio88'],
  ['Side Step', 'shopping', 'sidestep'],
  ['Tekkie Town', 'shopping'],
  ['Shoe City', 'shopping'],
  ['Sneaker Factory', 'shopping'],
  ['Factorie', 'shopping'],
  ['Refinery', 'shopping'],
  ['Legit', 'shopping'],
  ['Rage', 'shopping'],
  ['Queenspark', 'shopping'],
  ['Miladys', 'shopping'],
  ['Donna Claire', 'shopping'],
  ['Fabiani', 'shopping'],
  ['Dunns', 'shopping'],
  ['Zando', 'shopping'],
  ['Sterns', 'shopping'],
  ['American Swiss', 'shopping'],
  ['Pandora', 'shopping'],
  ['Lovisa', 'shopping'],
  ['Outdoor Warehouse', 'shopping'],
  ['Kids Emporium', 'shopping'],
  ['Toy Kingdom', 'shopping'],
  ['Bargain Books', 'shopping'],
  ['China Mall', 'shopping', 'china town'],
  ['Cash Crusaders', 'shopping', 'cashcrusaders'],
  ['Cash Converters', 'shopping', 'cashconverters'],
  ['Computer Mania', 'shopping'],
  ['Matrix Warehouse', 'shopping'],
  ['Evetech', 'shopping'],
  ['Wootware', 'shopping'],
  ['Loot', 'shopping', 'loot.co.za'],
  ['Bob Shop', 'shopping', 'bidorbuy', 'bid or buy'],
  ['Gumtree', 'shopping'],
  ['Facebook Marketplace', 'shopping', 'fb marketplace', 'marketplace'],
  ['AliExpress', 'shopping', 'ali express'],
  ['eBay', 'shopping'],
  ['Etsy', 'shopping'],
  ['Clicks Baby', 'shopping'],

  // Home
  ['Builders', 'home', 'builders warehouse', 'builders express'],
  ['Cashbuild', 'home'],
  ['Leroy Merlin', 'home'],
  ['Build It', 'home'],
  ['BUCO', 'home'],
  ['@home', 'home', 'at home store'],
  ['Coricraft', 'home'],
  ['Sheet Street', 'home', 'sheetstreet'],
  ['Volpes', 'home'],
  ['OK Furniture', 'home'],
  ['Russells', 'home'],
  ['SweepSouth', 'home', 'sweep south'],
  ['Yuppiechef', 'home', 'yuppie chef'],
  ['IKEA', 'home'],
  ['Weylandts', 'home'],
  ['Wetherlys', 'home'],
  ['Rochester', 'home'],
  ['Bradlows', 'home'],
  ['Beares', 'home'],
  ['Joshua Doore', 'home'],
  ['HomeChoice', 'home', 'home choice'],
  ['Decofurn', 'home'],
  ['Tafelberg Furnishers', 'home', 'tafelberg'],
  ["Hirsch's", 'home', 'hirschs'],
  ['Mambo’s Plastics', 'home', 'mambos'],
  ['Mica', 'home', 'mica hardware'],
  ['CTM', 'home'],
  ['Italtile', 'home'],
  ['Tile Africa', 'home'],
  ['Plumblink', 'home'],
  ['Voltex', 'home'],
  ['Stodels', 'home'],
  ['Fidelity ADT', 'home', 'adt', 'fidelity'],
  ['Chubb', 'home'],

  // Utilities, airtime and data
  ['Eskom', 'utilities'],
  ['City Power', 'utilities'],
  ['City of Cape Town', 'utilities'],
  ['City of Joburg', 'utilities', 'city of johannesburg', 'joburg water'],
  ['City of Tshwane', 'utilities', 'tshwane'],
  ['eThekwini', 'utilities', 'ethekwini municipality'],
  ['City of Ekurhuleni', 'utilities', 'ekurhuleni'],
  ['Nelson Mandela Bay', 'utilities'],
  ['Buffalo City', 'utilities'],
  ['Mangaung', 'utilities'],
  ['Msunduzi', 'utilities'],
  ['Prepaid24', 'utilities', 'prepaid 24'],
  ['Easigas', 'utilities'],
  ['Afrox', 'utilities'],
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
  ['Axxess', 'airtime'],
  ['MWEB', 'airtime'],
  ['RSAWEB', 'airtime'],
  ['Supersonic', 'airtime'],
  ['Vox', 'airtime', 'vox telecom'],
  ['Frogfoot', 'airtime'],
  ['Octotel', 'airtime'],
  ['MetroFibre', 'airtime', 'metrofibre networx'],
  ['Herotel', 'airtime'],
  ['Starlink', 'airtime'],
  ['Lycamobile', 'airtime', 'lyca'],
  ['FNB Connect', 'airtime'],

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
  ['Microsoft 365', 'subscriptions', 'microsoft365', 'office 365', 'office365'],
  ['DStv', 'subscriptions', 'multichoice'],
  ['Xbox Game Pass', 'subscriptions', 'game pass'],
  ['PlayStation Plus', 'subscriptions', 'ps plus', 'psn'],
  ['Apple services', 'subscriptions', 'apple.com/bill', 'itunes', 'apple one'],
  ['Apple TV', 'subscriptions', 'apple tv+'],
  ['Google Play', 'subscriptions'],
  ['Adobe', 'subscriptions'],
  ['Dropbox', 'subscriptions'],
  ['GitHub', 'subscriptions'],
  ['Notion', 'subscriptions'],
  ['LinkedIn', 'subscriptions', 'linkedin premium'],
  ['Patreon', 'subscriptions'],
  ['Deezer', 'subscriptions'],
  ['BritBox', 'subscriptions'],
  ['Crunchyroll', 'subscriptions'],
  ['Kindle Unlimited', 'subscriptions'],
  ['News24', 'subscriptions', 'news 24'],
  ['Daily Maverick', 'subscriptions'],
  ['SABC', 'subscriptions'],
  ['Ster-Kinekor', 'entertainment', 'ster kinekor'],
  ['Nu Metro', 'entertainment'],
  ['Computicket', 'entertainment'],
  ['Webtickets', 'entertainment'],
  ['Quicket', 'entertainment'],
  ['Ticketmaster', 'entertainment'],
  ['Steam', 'entertainment'],
  ['Betway', 'entertainment'],
  ['Hollywoodbets', 'entertainment', 'hollywood bets'],
  ['Sportingbet', 'entertainment'],
  ['Supabets', 'entertainment'],
  ['Easybet', 'entertainment', 'easy bet'],
  ['Lottostar', 'entertainment'],
  ['Ithuba', 'entertainment', 'powerball'],
  ['Ticketpro', 'entertainment'],
  ['Howler', 'entertainment'],
  ['Montecasino', 'entertainment'],
  ['GrandWest', 'entertainment', 'grand west'],
  ['Suncoast', 'entertainment'],
  ['Gold Reef City', 'entertainment'],
  ['uShaka Marine World', 'entertainment', 'ushaka'],
  ['Acrobranch', 'entertainment'],
  ['Nintendo', 'entertainment'],
  ['Roblox', 'entertainment'],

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
  ['Hollard', 'insurance'],
  ['Liberty', 'insurance', 'liberty life'],
  ['Momentum', 'insurance'],
  ['Metropolitan', 'insurance'],
  ['Discovery Life', 'insurance'],
  ['Auto & General', 'insurance', 'auto and general'],
  ['Dial Direct', 'insurance'],
  ['1st for Women', 'insurance', 'first for women', 'firstforwomen'],
  ['1Life', 'insurance', '1 life'],
  ['Clientèle', 'insurance', 'clientele'],
  ['Assupol', 'insurance'],
  ['Virseker', 'insurance'],
  ['Bryte', 'insurance'],
  ['iWYZE', 'insurance'],
  ['Dotsure', 'insurance'],
  ['Telesure', 'insurance'],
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
  ['Tsogo Sun', 'travel', 'tsogosun'],
  ['Southern Sun', 'travel', 'southernsun'],
  ['Sun International', 'travel'],
  ['Garden Court', 'travel'],
  ['Kruger National Park', 'travel', 'kruger park', 'kruger'],
  ['SafariNow', 'travel', 'safari now'],
  ['Travelstart', 'travel'],
  ['Agoda', 'travel'],
  ['Expedia', 'travel'],
  ['Kulula', 'travel'],
  ['Emirates', 'travel'],
  ['British Airways', 'travel'],
  ['Qatar Airways', 'travel'],
  ['Turkish Airlines', 'travel'],
  ['Ethiopian Airlines', 'travel'],
  ['Kenya Airways', 'travel'],
  ['Avis', 'travel'],
  ['Hertz', 'travel'],
  ['Europcar', 'travel'],
  ['Intercape', 'travel'],
  ['Greyhound', 'travel'],
  ['Translux', 'travel'],
  ['Eldo Coaches', 'travel', 'eldo'],
  ['Shosholoza Meyl', 'travel', 'shosholoza'],
  ['PostNet', 'fees', 'post net'],
  ['SARS', 'fees'],
  ['Home Affairs', 'fees'],
  ['SA Post Office', 'fees', 'post office', 'sapo'],
  ['The Courier Guy', 'fees', 'courier guy'],
  ['PUDO', 'fees'],
  ['Pargo', 'fees'],
  ['PAXI', 'fees'],
  ['Aramex', 'fees'],
  ['Fastway', 'fees'],
  ['DHL', 'fees'],
  ['Capfin', 'fees'],
  ['Bayport', 'fees'],
  ['Wonga', 'fees'],
  ['RCS', 'fees'],
  ['Mobicred', 'fees'],
  ['PayJustNow', 'fees', 'pay just now'],
  ['Payflex', 'fees'],

  // Personal care, pets, giving, savings
  ['Sorbet', 'personal', 'sorbet man'],
  ['Placecol', 'personal'],
  ['Skin Renewal', 'personal'],
  ['Perfect 10', 'personal', 'perfect10'],
  ['Mangwanani', 'personal'],
  ['The Body Shop', 'personal', 'body shop'],
  ['Rituals', 'personal'],
  ['Dermalogica', 'personal'],
  ['Absolute Pets', 'pets'],
  ['Petworld', 'pets', 'pet world'],
  ['Petzone', 'pets', 'pet zone'],
  ['Petshop Science', 'pets', 'pet shop science'],
  ['Vetsmart', 'pets'],
  ['Epol', 'pets'],
  ['Montego', 'pets'],
  ['Royal Canin', 'pets'],
  ['SPCA', 'pets'],
  ['NetFlorist', 'gifts', 'net florist'],
  ['Bloomable', 'gifts'],
  ['Cardies', 'gifts'],
  ['BackaBuddy', 'gifts', 'back a buddy'],
  ['Gift of the Givers', 'gifts'],
  ['Red Cross', 'gifts'],
  ['Salvation Army', 'gifts'],
  ['Doctors Without Borders', 'gifts', 'msf'],
  ['Mukuru', 'gifts'],
  ['Mama Money', 'gifts'],
  ['Hello Paisa', 'gifts', 'hellopaisa'],
  ['EasyEquities', 'savings', 'easy equities'],
  ['Satrix', 'savings'],
  ['Allan Gray', 'savings'],
  ['Coronation', 'savings'],
  ['Sygnia', 'savings'],
  ['Ninety One', 'savings'],
  ['10X Investments', 'savings', '10xinvestments'],
  ['Luno', 'savings'],
  ['VALR', 'savings'],
  ['Binance', 'savings'],

  // Education
  ['UNISA', 'education'],
  ['Udemy', 'education'],
  ['Coursera', 'education'],
  ['Van Schaik', 'education'],
  ['UCT', 'education'],
  ['UJ', 'education'],
  ['Wits', 'education'],
  ['UKZN', 'education'],
  ['NWU', 'education'],
  ['CPUT', 'education'],
  ['Curro', 'education'],
  ['SPARK Schools', 'education', 'sparkschools'],
  ['Stadio', 'education'],
  ['Damelin', 'education'],
  ['Boston City Campus', 'education'],
  ['Kumon', 'education'],
  ['GetSmarter', 'education', 'get smarter'],
  ['Snapplify', 'education'],
  ['Duolingo', 'education'],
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

// "Studio 88 450" is not R 88 450, "cash crusaders" does not say how it was paid, "tops at spar" is not the Spar, and nobody called Pick n pays.
const ONE_WORD = [
  [/\b(studio)[\s-]+(88)\b/gi, '$1$2'], [/\b(perfect)\s+(10)\b/gi, '$1$2'], [/\b(microsoft|office)\s+(365)\b/gi, '$1$2'],
  [/\b(prepaid|news|andiccio)\s+(24)\b/gi, '$1$2'], [/\b(1)\s+(life)\b/gi, '$1$2'], [/\b(10x)\s+(investments)\b/gi, '$1$2'],
  [/\b(cash)\s+(crusaders|converters|build)\b/gi, '$1$2'], [/\b(tops)\s+(?:at|@)\s+spar\b/gi, '$1'],
  [/\bhi[\s-]?(fi\s+corp(?:oration)?)\b/gi, 'hi$1'], [/\bhi[\s-]q\b/gi, 'hiq'], [/\b(pick)[\s-]*(?:['’]?n['’]?|and|&|en)[\s-]*(pay)\b/gi, '$1n$2'],
  [/\b(save|shop)\s+(rite)\b/gi, '$1$2'], [/\b(pay)\s+(just)\s+(now)\b/gi, '$1$2$3'], [/\b(hello)\s+(paisa)\b/gi, '$1$2'], [/\bat\s+(home)\s+store\b/gi, '@$1'],
  // "450 Milky Lane" is no address, "450 grand west" not R 450,000, and the Southern Sun no Sunday.
  [/\b(milky)\s+(lane)\b/gi, '$1$2'], [/\b(sheet)\s+(street)\b/gi, '$1$2'], [/\b(in)\s+(drive)\b/gi, '$1$2'], [/\b(mi)\s+(way)\b/gi, '$1$2'], [/\b(grand)\s+(west)\b/gi, '$1$2'],
  [/\b(tsogo|southern)\s+(sun)\b/gi, '$1$2'], [/\b(?:1st|first)\s+(for)\s+(women)\b/gi, 'first$1$2'], [/\b(cotton)\s+(on)\b/gi, '$1$2'],
  [/\b(roll)\s+(on)(?=\s+(?:deodorant|r?\s?\d)|\s*[:=,]|\s*$)/gim, '$1-$2'],
];

/** Names of shops that hold a number, or a word that means something else, in one word: that is how they are found again. */
export const inOneWord = text => ONE_WORD.reduce((said, [name, word]) => said.replace(name, word), text);

const ALIASES = LIST
  .flatMap(([name, category, ...others]) =>
    [name, ...others].map(alias => ({ alias: normalizeMerchant(alias), name, category })))
  .sort((a, b) => b.alias.length - a.alias.length);

const EXACT = new Map(ALIASES.map(a => [a.alias, a]));
// So that a text is not held against all of them.
const BY_FIRST_WORD = Map.groupBy(ALIASES.map((shop, i) => ({ shop, i })), ({ shop }) => shop.alias.split(' ')[0]);

// Merchants whose name is also an everyday word. In a sentence they only count
// after "at" or "from" ("jacket at jet"), so "rain jacket" is not a phone bill.
const EVERYDAY_WORDS = new Set([
  'game', 'rain', 'shell', 'jet', 'exact', 'bash', 'bolt', 'spur', 'tops', 'impala', 'typo',
  'midas', 'momo', 'vida', 'incredible', 'steam', 'vuma', 'boxer', 'claude', 'disney', 'subway', 'puma', 'legit', 'rage', 'loot', 'refinery',
  'marketplace', 'tracker', 'gems', 'vitality', 'torga', 'primi', 'mica', 'fidelity', 'supersonic', 'vox', 'notion', 'howler', 'liberty', 'momentum',
  'metropolitan', 'emirates', 'greyhound', 'sorbet', 'rituals', 'body shop', 'coronation', 'pandora', 'anat', 'eldo', 'motus', 'mfc', 'rcs',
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
  const candidates = [...new Set(normalized.split(' '))].flatMap(word => BY_FIRST_WORD.get(word) || []).sort((a, b) => a.i - b.i);
  return candidates.find(({ shop: { alias } }) => {
    if (!haystack.includes(` ${alias} `)) return false;
    if (isName || !EVERYDAY_WORDS.has(alias)) return true;
    return [' at ', ' from ', ' @ ', ' by '].some(cue => haystack.includes(`${cue}${alias} `));
  })?.shop || null;
}

/** For names that were cut off: "virgin act" is Virgin Active. */
export function findMerchantByStart(text) {
  const start = normalizeMerchant(text);
  return start.length >= 6 ? ALIASES.find(({ alias }) => alias.startsWith(start)) || null : null;
}

// "Truworths store card", "Mr Price clothing account"
const AT_A_SHOP = /^(.{2,30}?)(?: (?:store|clothing|clothes|shop))? (?:account|acc|card)$/;
const SELLS_ON_ACCOUNT = new Set(['shopping', 'groceries', 'home', 'pharmacy']);
/** Whether people buy on account at this shop. */
export const sellsOnAccount = shop => SELLS_ON_ACCOUNT.has(findMerchant(shop, { isName: true })?.category);

/** The shop of a store account: "Woolies card" is one at Woolworths. Null for any other account: "FNB card", "Telkom account". */
export function shopOfAccount(name) {
  const [, shop] = normalizeMerchant(name).match(AT_A_SHOP) || [];
  return shop && sellsOnAccount(shop) ? findMerchant(shop, { isName: true }).name : null;
}

/** "Edgars account 250", "edgars instalment 250": what is paid off there, and nothing that was bought. */
export const PAYS_IT_OFF = /^(?:(?:store|clothing|clothes|shop)\s+)?(?:account|acc|card)?\s*(?:(?:re)?payment|instal+ment|bill)?$/i;

/** What an account or its bill is called, whatever they call the shop: "Woolies account" and "Woolworths account" are one. */
export function accountKey(name) {
  const shop = shopOfAccount(name);
  return normalizeMerchant(shop ? `${shop} account` : name);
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
