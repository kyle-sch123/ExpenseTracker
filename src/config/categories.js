// Built-in categories. `key` is what is stored in the database, so existing keys
// must not change. Users can add their own on top (see services/categories.js).

import { findMerchant, normalizeMerchant } from './merchants.js';

// `words` are what people type for something in it, in the ways it is said here.
// The longest one that fits wins: "dry cleaning" is not "cleaning".
// "=ring" only counts when that is all they say, and "~fees" only when nothing else fits: "uct fees", "gym fees".
const list = words => words.split(',').map(w => w.trim());

export const EXPENSE_CATEGORIES = [
  { key: 'groceries',     label: 'Groceries',      emoji: '🛒', color: '#4ade80', words: list(`
    grocery, grocery shopping, food shopping, supermarket, bread, milk, meat, veggies, vegetables, fruit, eggs, spaza, butchery, butcher, biltong, braai, braai meat,
    nappies, kos, brood, melk, vleis, braaivleis, boerewors, isinkwa, ukudla, chicken, mince, rice, sugar, maize meal, mielie meal, cooking oil, oil, cheese, butter, margarine,
    yoghurt, yogurt, pasta, spaghetti, noodles, potatoes, tomatoes, onions, bananas, cereal, oats, flour, samp, beans, pilchards, bacon, polony, juice, peanut butter, jam,
    spices, baby food, baby formula, formula, coffee beans, ground coffee, instant coffee, tea bags, diapers, toilet paper, washing powder, dishwashing liquid, dish soap,
    dishwasher tablets, cleaning products, detergent, bleach, refuse bags, charcoal, firewood, braai wood, wood, briquettes, firelighters, ice, veg, groente,
    beef, steak, pork, lamb, lamb chops, mutton, fish, hake, tuna, prawns, snoek, sardines, viennas, sausage, sausages, wors, droewors, russians, ribeye, stewing meat, =ham, =turkey, =liver, offal,
    apples, oranges, naartjies, grapes, strawberries, peaches, pears, watermelon, pineapple, mangoes, =mango, avocado, avocados, avos, =avo, lemons, carrots, spinach, cabbage, lettuce, cucumber,
    peppers, broccoli, cauliflower, beetroot, butternut, pumpkin, sweet potatoes, garlic, =ginger, mushrooms, chillies, salad, macaroni, lentils, chickpeas, =salt, stock cubes, soup, mayonnaise, mayo,
    chutney, mustard, vinegar, tomato sauce, =honey, =cream, porridge, weetbix, muesli, rooibos, =milo, creamer, biscuits, cookies, rusks, crackers, nuts, peanuts, bottled water, =rolls, =buns, wraps,
    frozen food, fish fingers, tissues, serviettes, foil, black bags, bin bags, handy andy, jik, sunlight liquid, washing liquid, fabric softener, sta soft, sponges, cleaning stuff, =basics, matches, baby stuff, baby things, =waters,
    weekly shop, weekly shopping, monthly shop, monthly shopping, food shop, big shop, deli, fresh produce, kaas, eiers, hoender, imifino, mealie meal, maas, amasi, tripe, mogodu`) },
  { key: 'dining',        label: 'Eating out',     emoji: '🍽️', color: '#fb923c', words: list(`
    dining, eating out, restaurant, restaurants, takeaway, takeaways, take away, take aways, take out, takeout, lunch, dinner, supper, breakfast, brunch, coffee, cappuccino,
    latte, tea, pizza, burger, sushi, snack, snacks, drinks, beer, beers, wine, pub, bar, cafe, food, meal, ice cream, bottle store, liquor, gatsby, bunny chow, koffie,
    muffin, pie, kota, magwinya, amagwinya, vetkoek, pap, shisanyama, skhaftin, dop, drank, sweets, chips, cooldrink, chocolate, fish and chips, sandwich, toastie, smoothie,
    milkshake, hot chocolate, cider, gin, whisky, whiskey, brandy, vodka, rum, bier, wyn, cool drink, energy drink, wings, ribs, hot dog, boerie roll, doughnuts, donuts,
    coke, sprite, fanta, pepsi, red bull, =monster, popcorn, chewing gum, =gum, simba, flat white, espresso, americano, croissant, shawarma, =wrap, spathlo, sphatlho, samoosas, samosas,
    curry, chinese food, thai food, indian food, steakhouse, steak house, food court, school lunch, alcohol, booze, tequila, shooters, =shots, savanna, castle lite, black label, waiter, waitress, =thai, =indian, =chinese, =mexican, =italian, =greek, canteen, cafeteria,
    boerewors roll, wors roll, cake, pastries, dessert, buffet, cocktails, happy hour, middagete, aandete, ontbyt, lager, six pack, tuck shop, padkos, shisa nyama, fries, quick bite, bite to eat`) },
  { key: 'gas',           label: 'Fuel',           emoji: '⛽', color: '#38bdf8', words: list(`
    fuel, petrol, diesel, garage, filling station, gas, tank, unleaded`) },
  { key: 'transport',     label: 'Transport',      emoji: '🚕', color: '#22d3ee', words: list(`
    taxi, taxi fare, cab, bus, bus fare, train, ride, lift, toll, tolls, e-toll, etoll, parking, car guard, car wash, carwash, car service, tyres, tyre, licence disc, fare,
    commute, public transport, itekisi, tekisi, school transport, car licence, car license, vehicle licence, vehicle license, licence renewal, license renewal,
    drivers licence, drivers license, driving lesson, mechanic, car repair, car battery, car parts, car payment, car instalment, car installment, vehicle finance,
    car finance, car loan, panel beater, wheel alignment, windscreen, brakes, brake pads, oil change, engine oil, motor oil, brake fluid, wipers, wiper blades, exhaust, clutch, puncture, license disc, panelbeater, panel beating, =service, =aa, roadworthy, number plates, towing, tow truck, motorbike, bicycle, bike,
    scooter, bus ticket, train ticket, taxi ticket, shuttle`) },
  { key: 'shopping',      label: 'Shopping',       emoji: '🛍️', color: '#c084fc', words: list(`
    clothes, clothing, shoes, sneakers, shirt, jeans, dress, jacket, electronics, phone, laptop, headphones, book, books, toy, toys, lay-by, layby, laybye, lay bye, gadget,
    camera, charger, cable, earphones, earbuds, speaker, tv, television, computer, monitor, keyboard, printer, handbag, backpack, skirt, pants, trousers, shorts, socks,
    underwear, bra, pyjamas, hoodie, jersey, tracksuit, coat, suit, belt, hat, sunglasses, jewellery, jewelry, necklace, earrings, klere, skoene, cigarettes, smokes, vape,
    tobacco, hubbly, hookah, =weed, magazine, newspaper, pram, car seat, baby clothes, tshirt, tshirts, t shirt, takkies, tekkies, boots, sandals, slops, flip flops, slippers, heels, leggings, bikini, swimsuit,
    beanie, scarf, =cap, =bag, =wallet, purse, =watch, smartwatch, wristwatch, =ring, engagement ring, bracelet, airpods, earpods, =mouse, =ink, ink cartridge, cartridges, lego, =usb, flash drive,
    memory card, hard drive, power bank, powerbank, phone case, cellphone case, phone cover, cellphone cover, screen protector, =tablet, ipad, kindle, blanket, blankets`) },
  { key: 'home',          label: 'Home',           emoji: '🏠', color: '#a78bfa', words: list(`
    rent, bond, mortgage, levy, levies, furniture, hardware, paint, garden, gardener, domestic, domestic worker, cleaner, cleaning, plumber, electrician, repairs,
    maintenance, appliance, huur, fridge, freezer, stove, oven, microwave, kettle, toaster, air fryer, washing machine, dishwasher, tumble dryer, vacuum, couch, sofa,
    lounge suite, bed, mattress, bedding, linen, duvet, pillow, towel, curtains, blinds, carpet, rug, lamp, light bulb, globes, christmas lights, fairy lights, led lights, tiles, geyser, inverter, generator, solar,
    solar panels, battery, batteries, handyman, locksmith, pest control, armed response, alarm, security, pool, lawnmower, plants, tools, drill, maid, char, housekeeper, loodgieter,
    elektrisien, tuinier, huishulp, movers, storage unit, plumbing, renovations, builder, building materials, cement, heater, aircon, air conditioner, gate motor, crockery,
    cutlery, cookware, decor, =plates, =pots, =pans, pots and pans, =glass, wine glasses, =window, =windows, broken window, window repair, =sheets, =fan, vacuum cleaner, =keys, spare key, key cutting, screws, =nail, ladder, hosepipe, broom,
    mop, bucket, chlorine, pool chemicals, =helper, domestic helper, moving costs, moving company, moving truck, =storage, christmas tree, lightbulbs, extension cord, wardrobe, mirror, desk, chair, chairs`) },
  { key: 'utilities',     label: 'Utilities',      emoji: '💡', color: '#94a3b8', words: list(`
    electricity, elec, prepaid elec, prepaid electricity, electricity token, lights, power, units, water, rates, rates and taxes, municipality, municipal, refuse, sewage, gas bottle, lpg, krag, umbane,
    ugesi, prepaid power, gas cylinder, borehole, bin collection, waste removal, water en ligte, gas refill, paraffin, candles, sewerage, electricity bill, water bill, municipal account`) },
  { key: 'airtime',       label: 'Airtime & data', emoji: '📱', color: '#2dd4bf', words: list(`
    data, data bundle, cellphone, cell phone, internet, fibre, fiber, wifi, wi-fi, phone bill, cellphone contract, lugtyd, sim card, router, cell contract, phone contract, landline, =contract, airtime and data`) },
  { key: 'pharmacy',      label: 'Pharmacy',       emoji: '💊', color: '#f472b6', words: list(`
    chemist, medicine, meds, medication, tablets, pills, prescription, script, vitamins, toiletries, muti, painkillers, plasters, pads, sanitary pads, condoms,
    contraceptive, wipes, baby wipes, sunscreen, cough mixture, shampoo, soap, toothpaste, toothbrush, tooth brush, deodorant, razor, razors, lotion, medisyne, panado, apteek, cough syrup, cough medicine, flu meds, antibiotics, painkiller, bandage,
    bandages, first aid, eye drops, tampons, sanitary towels, body wash, shower gel, face wash, face cream, hand cream, moisturiser, moisturizer, conditioner, shaving cream, roll on, mouthwash, floss, insulin,
    inhaler, supplements, protein powder, toilet bag, chemist items`) },
  { key: 'health',        label: 'Health',         emoji: '🩺', color: '#fb7185', words: list(`
    doctor, dr, gp, dentist, hospital, clinic, medical, medical aid, optometrist, glasses, physio, physiotherapist, therapy, therapist, psychologist, specialist, blood test,
    x-ray, gym, dokter, sangoma, contact lenses, vaccination, vaccine, covid test, ambulance, pilates, yoga, gym membership, braces, orthodontist, dermatologist, gynae,
    paediatrician, chiropractor, checkup, sonar, surgery, co payment, copayment, spectacles, tandarts, discovery, xray, =scan, mri, ct scan, flu shot, flu vaccine, biokineticist, dietician, dietitian,
    crossfit, personal trainer, audiologist, hearing aid, hearing aids, wheelchair, crutches, circumcision, maternity`) },
  { key: 'education',     label: 'Education',      emoji: '🎓', color: '#60a5fa', words: list(`
    school, school fees, creche, daycare, aftercare, tuition, university, varsity, college, course, textbook, textbooks, stationery, school uniform, extra lessons, skool,
    uniform, lessons, swimming lessons, music lessons, tutor, tutoring, exam fees, preschool, pre school, nursery school, nanny, babysitter, au pair, childcare, child care,
    day care, day mother, skoolfooie, skoolgeld, exam fee, school trip, school camp, school shoes, school bag, play school, playschool, matric dance, study material, study materials, civvies day, =civvies,
    registration fee, registration fees, matric, graduation, res fees, student accommodation`) },
  { key: 'entertainment', label: 'Entertainment',  emoji: '🎬', color: '#facc15', words: list(`
    movie, movies, cinema, concert, show, game, games, event, theatre, festival, lotto, betting, bet, hobby, fun, zoo, museum, ticket, movie ticket, concert ticket, padel,
    golf, tennis, bowling, soccer, rugby, cricket, squash, netball, party, playstation, xbox, theme park, aquarium, karaoke, night out, gambling, casino, hiking, fishing,
    swimming, entrance fee, entry fee, race entry, lottery, powerball, putt putt, mini golf, arcade, escape room, park run, parkrun, =club, =music, =puzzle, board game, board games, comedy show, =match`) },
  { key: 'subscriptions', label: 'Subscriptions',  emoji: '🔁', color: '#e879f9', words: list(`
    subscription, membership, streaming, software, app, cloud storage, domain, hosting, tv licence, tv license`) },
  { key: 'insurance',     label: 'Insurance',      emoji: '🛡️', color: '#818cf8', words: list(`
    car insurance, life insurance, income protection, income protector, life cover, funeral cover, funeral policy, household insurance, policy, burial society, society, gap cover, car cover, funeral plan,
    disability cover, begrafnispolis`) },
  { key: 'travel',        label: 'Travel',         emoji: '✈️', color: '#0ea5e9', words: list(`
    flight, flights, hotel, airbnb, holiday, vacation, accommodation, visa, passport, car hire, car rental, luggage, guesthouse, lodge, bed and breakfast, plane ticket,
    air ticket, flight ticket, airport transfer, travel agent, tour, safari, camping, campsite, resort, backpackers, hostel, timeshare, cruise, forex, guest house, bnb, b&b, suitcase, suitcases,
    =airport, conference, game drive, weekend away, =booking, road trip, weekend trip, ~trip`) },
  { key: 'personal',      label: 'Personal care',  emoji: '💇', color: '#f9a8d4', words: list(`
    haircut, hair, barber, salon, nails, spa, massage, cosmetics, makeup, beauty, personal care, grooming, laundry, laundromat, dry cleaning, drycleaning, tailor,
    alterations, perfume, cologne, waxing, tattoo, piercing, facial, manicure, pedicure, braids, wig, weave, lashes, hairdresser, haarkapper, eyelashes, eyebrows, hair dye, relaxer, threading,
    beard trim, =shave, =shaving, skincare, skin care, hair products, botox, ironing`) },
  { key: 'pets',          label: 'Pets',           emoji: '🐾', color: '#fbbf24', words: list(`
    pet, pet food, dog food, cat food, vet, dog, cat, kennel, kennels, grooming parlour, puppy, kitten, dog groomer, dog walker, pet insurance, hondekos, katkos, bird seed, fish food, fish tank, dog grooming, cat litter, flea treatment, tick and flea, horse feed, chicken feed, =hay, =rabbit, =hamster, vet bill`) },
  { key: 'gifts',         label: 'Gifts & giving', emoji: '🎁', color: '#fda4af', words: list(`
    gift, present, birthday, donation, donations, charity, tithe, offering, church, black tax, flowers, lobola, wedding, wedding gift, baby shower, funeral, gift card,
    hamper, secret santa, pocket money, sponsorship, fundraiser, geskenk, kersgeskenke, kerk, =beggar, homeless, =collection, valentines, valentines day, mothers day, fathers day, stocking fillers, xmas gifts,
    christmas presents, wedding present, baby gift, tithes, zakat, collekte, kollekte, umemulo, umabo`) },
  { key: 'savings',       label: 'Savings',        emoji: '🐖', color: '#86efac', words: list(`
    stokvel, saving, investment, invest, unit trust, tfsa, retirement, annuity, ra contribution, notice deposit, emergency fund, etf, shares, crypto, bitcoin,
    retirement annuity, fixed deposit, spaargeld, umgalelo, =ra, unit trusts, investments, tax free savings`) },
  { key: 'fees',          label: 'Fees & debt',    emoji: '🏦', color: '#cbd5e1', words: list(`
    ~fee, ~fees, card fee, account fee, admin fee, late fee, bank charges, bank fees, bank charge, bank charged, bank costs, bankkoste, bank fee, atm fee, atm fees, withdrawal fee, withdrawal fees, interest, loan, loan repayment, credit card payment, fine,
    speeding fine, penalty, tax, sars, accountant, lawyer, debt, personal loan, student loan, payday loan, store card, store account, overdraft, debt review, court order,
    traffic fine, parking fine, parking ticket, speeding ticket, traffic ticket, late fee, admin fee, service fee, legal fees, attorney, id card, id document, smart id, birth certificate, police clearance,
    courier, postage, stamps, printing, photocopies, mashonisa`) },
  { key: 'other',         label: 'Other',          emoji: '📦', color: '#9ca3af', words: list(`
    misc, miscellaneous, general, uncategorised, uncategorized`) },
];

export const INCOME_CATEGORIES = [
  { key: 'salary',       label: 'Salary',       emoji: '💼', color: '#34d399', words: list(`
    wage, wages, pay, paycheck, payslip, salaris, bonus, 13th cheque, overtime, payday, pay day, boss, employer`) },
  { key: 'freelance',    label: 'Freelance',    emoji: '🧑‍💻', color: '#2dd4bf', words: list(`
    invoice, side hustle, consulting, commission`) },
  { key: 'other-income', label: 'Other income', emoji: '💰', color: '#a3e635', words: list(`
    refund, cashback, rental income, dividend, dividends, interest earned, gift received, grant, sassa, stokvel payout, sold, takings, pension, nsfas, allowance, stipend, bursary, uif,
    tax refund, sars refund, winnings, child support`) },
];

const FALLBACK = { emoji: '📦', color: '#9ca3af' };

const BY_KEY = new Map(
  [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].map(c => [c.key, c])
);

export function builtInCategory(key) {
  return BY_KEY.get(String(key || '').toLowerCase()) || null;
}

export function isIncomeCategory(key) {
  return INCOME_CATEGORIES.some(c => c.key === key);
}

/** Label for display. Falls back to a tidied key for user-defined categories. */
export function categoryLabel(key) {
  const known = builtInCategory(key);
  if (known) return known.label;
  const text = String(key || 'other').replace(/[-_]+/g, ' ').trim() || 'other';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function categoryEmoji(key, custom = []) {
  return custom.find(c => c.name === key)?.emoji || builtInCategory(key)?.emoji || FALLBACK.emoji;
}

// ── Which category do words mean? ────────────────────────────────────────────

const singular = w => w.replace(/(?:es|s)$/, '');
const firstWord = w => w.split(' ')[0];
// "Taxi to the doctor", "bus home": the ride, and not where it goes.
const RIDE = /^((?:taxi|cab|bus|train|uber|bolt|lift|shuttle|gautrain|minibus)(?:\s+(?:fare|ticket|trip|ride))?)\s+(?:to|from|home|back)\b.*$/;
const asWord = (key, text, weight) => {
  const w = normalizeMerchant(text);
  return w ? [{ key, w, one: singular(w), weight, isWhole: text.startsWith('='), isWeak: text.startsWith('~') }] : [];
};
const wordsOf = categories => categories.flatMap(c => {
  const name = c.key.replace(/-/g, ' ');
  return [...asWord(c.key, c.words.includes(`~${name}`) ? `~${name}` : name, 2), ...asWord(c.key, c.label, 2), ...c.words.flatMap(w => asWord(c.key, w, 1))];
});
/** Ready to be looked up: whole names by their singular, and the others by their first word, so that a text is not held against all of them. */
const lookUp = words => ({ words, bySingular: Map.groupBy(words, c => c.one), byFirstWord: Map.groupBy(words.filter(c => !c.isWhole), c => firstWord(c.w)) });
const EXPENSE = lookUp(wordsOf(EXPENSE_CATEGORIES));
const INCOME = lookUp(wordsOf(INCOME_CATEGORIES));

/**
 * Match a category by its name, label or everyday words.
 * @param {string} text
 * @param {{name:string}[]} custom - the user's own categories
 * @param {{ exact?: boolean, income?: boolean }} options
 */
export function matchCategory(text, custom = [], { exact = false, income = false } = {}) {
  const haystack = normalizeMerchant(text).replace(RIDE, '$1');
  if (!haystack) return null;
  const padded = ` ${haystack} `;
  const own = custom.flatMap(c => asWord(c.name, c.name.replace(/-/g, ' '), 3));
  const lists = income ? [INCOME, EXPENSE] : [EXPENSE, INCOME];

  const one = singular(haystack);
  const direct = [...own.filter(c => c.one === one), ...lists.flatMap(list => list.bySingular.get(one) || [])]
    .sort((a, b) => b.weight - a.weight || (b.w === haystack) - (a.w === haystack))[0]; // "tablets" are not a "tablet"
  if (direct) return direct.key;
  if (exact) return null;

  const starts = [...new Set(haystack.split(' ').flatMap(word => [word, word.replace(/s$/, '')]))];
  const inside = [...own, ...lists.flatMap(list => starts.flatMap(word => list.byFirstWord.get(word) || []))]
    .filter(c => padded.includes(` ${c.w} `) || padded.includes(` ${c.w}s `))
    .sort((a, b) => a.isWeak - b.isWeak || b.w.length - a.w.length || b.weight - a.weight);
  // Their own category wins ("kids party"), unless a longer name has that word in it ("cat food" is not "food").
  const mine = inside.find(c => own.includes(c));
  const best = mine && !` ${inside[0].w} `.includes(` ${mine.w} `) ? mine : inside[0];
  if (best) return best.key;
  // "Tablet for the kids" is a tablet, also for the words that only count by themselves.
  const what = singular(haystack.replace(/ (?:for|vir) .*$/, ''));
  return EXPENSE.bySingular.get(what)?.[0].key || misspelt(haystack);
}

const LONG_WORDS = EXPENSE.words.filter(c => /^[a-z]{6,}$/.test(c.w));
/**
 * "cofee" has lost one of the two f's of "coffee", "grocries" a vowel, and "grocereis" has two letters the wrong way round.
 * Another lost letter makes a name as often as a slip: Heath is not health, and Petro is not petrol.
 */
const isSlipOf = (typed, word) => {
  let i = 0;
  while (i < typed.length && typed[i] === word[i]) i++;
  if (typed.length === word.length - 1) return typed.slice(i) === word.slice(i + 1) && (/[aeiou]/.test(word[i]) || word[i] === word[i - 1]);
  return typed.length === word.length && typed[i] === word[i + 1] && typed[i + 1] === word[i] && typed.slice(i + 2) === word.slice(i + 2);
};

/**
 * The category of a word with one typing slip, when all that it could be is in one category.
 * Only the category: the name stays as it was typed, and a shop is never a slip.
 */
function misspelt(haystack) {
  if (findMerchant(haystack)) return null;
  const keys = new Set(haystack.split(' ').filter(typed => /^[a-z]{5,}$/.test(typed))
    .flatMap(typed => LONG_WORDS.filter(c => isSlipOf(typed, c.w) || isSlipOf(typed, c.one)).map(c => c.key)));
  return keys.size === 1 ? [...keys][0] : null;
}
