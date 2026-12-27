import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCategory } from '../src/config/categories.js';
import {
  parseQuickAdd, extractAmount, extractFrequency, looksLikeQuestion, firstDueDate, readBillDay, takePrivate, takeSource,
} from '../src/bot/quickAdd.js';
import { looksPrivate } from '../src/bot/secrets.js';

const TODAY = '2026-12-26'; // a Saturday
const parse = (text, custom) => parseQuickAdd(text, { today: TODAY, custom });

// [message, expected fields of each entry]
const PHRASES = [
  // Plain "thing amount" in either order
  ['coffee 45', { amount: 45, category: 'dining', merchant: 'Coffee', date: TODAY }],
  ['45 coffee', { amount: 45, category: 'dining', merchant: 'Coffee' }],
  ['Coffee R45', { amount: 45, currency: 'ZAR', category: 'dining' }],
  ['R45 coffee', { amount: 45, category: 'dining' }],
  ['r45.50 coffee', { amount: 45.5, category: 'dining' }],
  ['coffee 45,50', { amount: 45.5, category: 'dining' }],
  ['coffee 45r', { amount: 45, currency: 'ZAR', category: 'dining' }],
  ['coffee 45 rand', { amount: 45, currency: 'ZAR', merchant: 'Coffee' }],
  ['parking 20 bucks', { amount: 20, currency: 'ZAR', category: 'transport' }],
  ['airtime 50', { amount: 50, category: 'airtime' }],
  ['electricity 500', { amount: 500, category: 'utilities' }],
  ['prepaid electricity R300', { amount: 300, category: 'utilities' }],
  ['school fees 4500', { amount: 4500, category: 'education' }],
  ['haircut 180', { amount: 180, category: 'personal' }],
  ['doctor 650', { amount: 650, category: 'health' }],
  ['stokvel 500', { amount: 500, category: 'savings' }],
  ['rent 8500', { amount: 8500, category: 'home' }],
  ['taxi 25', { amount: 25, category: 'transport' }],
  ['car guard 5', { amount: 5, category: 'transport' }],
  ['bank charges 120', { amount: 120, category: 'fees' }],
  ['tithe 1000', { amount: 1000, category: 'gifts' }],
  ['braai meat 340', { amount: 340, category: 'groceries' }],

  // Number formats
  ['shoes R1 299', { amount: 1299, category: 'shopping' }],
  ['shoes R1 299,50', { amount: 1299.5, category: 'shopping' }],
  ['shoes 1,299.50', { amount: 1299.5, category: 'shopping' }],
  ['shoes 1,299', { amount: 1299, category: 'shopping' }],
  ['laptop 12.5k', { amount: 12500, category: 'shopping' }],
  ['rent R8k', { amount: 8000, category: 'home' }],
  ['couch 2k', { amount: 2000 }],

  // Other currencies
  ['lunch $20', { amount: 20, currency: 'USD', category: 'dining' }],
  ['hotel 120 euros', { amount: 120, currency: 'EUR', category: 'travel' }],
  ['book £15', { amount: 15, currency: 'GBP', category: 'shopping' }],
  ['taxi 30 usd', { amount: 30, currency: 'USD', category: 'transport' }],
  ['fuel 400 pula', { amount: 400, currency: 'BWP', category: 'gas' }],

  // Merchants
  ['checkers 850', { amount: 850, merchant: 'Checkers', category: 'groceries' }],
  ['woolies 320', { amount: 320, merchant: 'Woolworths', category: 'groceries' }],
  ['pnp 455.90', { amount: 455.9, merchant: 'Pick n Pay', category: 'groceries' }],
  ["Pick 'n Pay R455.90", { amount: 455.9, merchant: 'Pick n Pay', category: 'groceries' }],
  ['sixty60 450', { amount: 450, merchant: 'Checkers Sixty60', category: 'groceries' }],
  ['engen 700', { amount: 700, merchant: 'Engen', category: 'gas' }],
  ['uber 89', { amount: 89, merchant: 'Uber', category: 'transport' }],
  ['uber eats 210', { amount: 210, merchant: 'Uber Eats', category: 'dining' }],
  ['nandos 185', { amount: 185, merchant: "Nando's", category: 'dining' }],
  ['dischem 240', { amount: 240, merchant: 'Dis-Chem', category: 'pharmacy' }],
  ['netflix 199', { amount: 199, merchant: 'Netflix', category: 'subscriptions' }],
  ['takealot 1499', { amount: 1499, merchant: 'Takealot', category: 'shopping' }],
  ['mr price 350', { amount: 350, merchant: 'Mr Price', category: 'shopping' }],
  ['mr d 145', { amount: 145, merchant: 'Mr D', category: 'dining' }],
  ['vodacom 599', { amount: 599, merchant: 'Vodacom', category: 'airtime' }],

  // Sentences
  ['spent 250 on petrol at Engen', { amount: 250, merchant: 'Engen', category: 'gas', note: 'petrol' }],
  ['paid R120 for lunch at Nandos', { amount: 120, merchant: "Nando's", category: 'dining', note: 'lunch' }],
  ['I bought shoes for R899 at Mr Price', { amount: 899, merchant: 'Mr Price', category: 'shopping', note: 'shoes' }],
  ['just paid 45 for a coffee', { amount: 45, merchant: 'Coffee', category: 'dining' }],
  ['groceries at the corner shop 230', { amount: 230, merchant: 'Corner Shop', category: 'groceries' }],
  ['dinner at The Codfather 780', { amount: 780, merchant: 'Codfather', category: 'dining' }],
  ['got new tyres 3200 at tiger wheel', { amount: 3200, merchant: 'Tiger Wheel & Tyre', category: 'transport' }],
  ['jacket at jet 400', { amount: 400, merchant: 'Jet', category: 'shopping' }],
  ['rain jacket 500', { amount: 500, category: 'shopping' }],

  // Dates
  ['uber 89 yesterday', { amount: 89, date: '2026-12-25', merchant: 'Uber' }],
  ['yesterday uber 89', { amount: 89, date: '2026-12-25' }],
  ['groceries 640 on friday', { amount: 640, date: '2026-12-25' }],
  ['groceries 640 on monday', { amount: 640, date: '2026-12-21' }],
  ['groceries 640 last saturday', { amount: 640, date: '2026-12-19' }],
  ['flight 1800 on 12 dec', { amount: 1800, date: '2026-12-12', category: 'travel' }],
  ['flight 1800 dec 12', { amount: 1800, date: '2026-12-12' }],
  ['flight 1800 12/12', { amount: 1800, date: '2026-12-12' }],
  ['flight 1800 on 28 nov', { amount: 1800, date: '2026-11-28' }],
  ['groceries 800 this weekend', { amount: 800, merchant: 'Groceries', date: TODAY }],
  ['groceries 800 last weekend', { merchant: 'Groceries', date: '2026-12-19' }],
  ['school fees 15 january 1850', { amount: 1850, merchant: 'School Fees' }],
  ['flight 1800 2026-11-03', { amount: 1800, date: '2026-11-03' }],
  ['flight 1800 03/11/2026', { amount: 1800, date: '2026-11-03' }],
  ['rent 8500 on the 1st', { amount: 8500, date: '2026-12-01' }],
  ['bread 22 3 days ago', { amount: 22, date: '2026-12-23', category: 'groceries' }],
  ['beers 160 last night', { amount: 160, date: '2026-12-25', category: 'dining' }],

  // Payment methods
  ['coffee 45 card', { amount: 45, paymentMethod: 'Card', merchant: 'Coffee' }],
  ['coffee 45 cash', { amount: 45, paymentMethod: 'Cash' }],
  ['cash 45 coffee', { amount: 45, paymentMethod: 'Cash', merchant: 'Coffee' }],
  ['paid 300 for dinner with my credit card', { amount: 300, paymentMethod: 'Credit card', category: 'dining' }],
  ['shoes 900 credit card', { amount: 900, paymentMethod: 'Credit card', merchant: 'Shoes' }],
  ['took 50 from my wallet for taxi', { amount: 50, paymentMethod: 'Cash', category: 'transport', merchant: 'Taxi' }],
  ['plumber 1200 eft', { amount: 1200, paymentMethod: 'EFT', category: 'home' }],
  ['market 90 snapscan', { amount: 90, paymentMethod: 'SnapScan' }],
  ['gardener 350 payshap', { amount: 350, paymentMethod: 'PayShap', category: 'home' }],
  ['lunch 120 paid by capitec pay', { amount: 120, paymentMethod: 'Capitec Pay', category: 'dining' }],
  ['birthday card 45', { amount: 45, paymentMethod: null }],
  ['credit card payment 2000', { amount: 2000, paymentMethod: null, category: 'fees' }],
  ['coffee 45 card yesterday', { amount: 45, paymentMethod: 'Card', date: '2026-12-25' }],

  // Quantities and units are not the price
  ['2 coffees 90', { amount: 90, category: 'dining' }],
  ['90 for 2 coffees', { amount: 90, category: 'dining' }],
  ['2l milk 35', { amount: 35, category: 'groceries' }],
  ['5kg rice 90', { amount: 90 }],
  ['10gb data 99', { amount: 99, category: 'airtime' }],
  ['2 x bread R44', { amount: 44, category: 'groceries' }],
  ['dinner R450 incl 10% tip', { amount: 450, category: 'dining' }],

  // Tags, notes, business
  ['lunch 230 #client-meeting', { amount: 230, tags: ['client-meeting'] }],
  ['printer ink 450 #business #office', { amount: 450, isBusiness: true, tags: ['business', 'office'] }],
  ['dog food 420', { amount: 420, category: 'pets', merchant: 'Dog Food' }],
  ['lunch with sam 240', { amount: 240, merchant: 'Lunch with Sam', category: 'dining' }],
  ['lunch 230 for work', { amount: 230, isBusiness: true, category: 'dining' }],
  ['lunch 230 (with Thabo)', { amount: 230, note: 'with Thabo' }],
  ['lunch 230 note: farewell for Sam', { amount: 230, note: 'farewell for Sam' }],

  // Income and refunds
  ['salary 25000', { type: 'income', amount: 25000, category: 'salary' }],
  ['got paid 25k', { type: 'income', amount: 25000 }],
  ['received 500 from mom', { type: 'income', amount: 500, merchant: 'Mom' }],
  ['income 3000 freelance', { type: 'income', amount: 3000, category: 'freelance' }],
  ['+1500 tutoring', { type: 'income', amount: 1500, merchant: 'Tutoring' }],
  ['refund 200 takealot', { type: 'expense', amount: -200, merchant: 'Takealot', category: 'shopping' }],
  ['pay 500 rent', { type: 'expense', amount: 500, category: 'home' }],

  // Recurring
  ['netflix 199 monthly', { amount: 199, merchant: 'Netflix', recurring: { frequency: 'monthly', day: null } }],
  ['internet 899 every month on the 15th', { amount: 899, category: 'airtime', recurring: { frequency: 'monthly', day: 15 } }],
  ['rent 8500 on the 1st of every month', { amount: 8500, category: 'home', recurring: { frequency: 'monthly', day: 1 } }],
  ['gym 450 pm', { amount: 450, category: 'health', recurring: { frequency: 'monthly', day: null } }],
  ['cleaner 300 every friday', { amount: 300, category: 'home', recurring: { frequency: 'weekly', weekday: 'friday' } }],
  ['car licence disc 620 yearly', { amount: 620, category: 'transport', recurring: { frequency: 'yearly' } }],

  // Afrikaans basics
  ['koffie 45 gister', { amount: 45, category: 'dining', date: '2026-12-25' }],
  ['krag 300', { amount: 300, category: 'utilities' }],

  // Several at once
  ['coffee 45, lunch 120 and uber 80', [{ amount: 45, category: 'dining' }, { amount: 120, category: 'dining' }, { amount: 80, merchant: 'Uber' }]],
  ['coffee 45\nlunch 120\nuber 80', [{ amount: 45 }, { amount: 120 }, { amount: 80 }]],
  ['- bread 22\n- milk 35', [{ amount: 22 }, { amount: 35 }]],
  ['bread and milk 45', { amount: 45, category: 'groceries' }],
  ['coffee 45, lunch 120 yesterday', [{ amount: 45, date: '2026-12-25' }, { amount: 120, date: '2026-12-25' }]],
  ['yesterday: coffee 45, lunch 120', [{ amount: 45, date: '2026-12-25' }, { amount: 120, date: '2026-12-25' }]],
  ['coffee 45,50 and lunch 120', [{ amount: 45.5 }, { amount: 120 }]],

  // "k" is thousands only when glued to the number
  ['2 kotas 60', { amount: 60, category: 'dining' }],
  ['couch 2 k', { amount: 2 }],
  // A year after a category is an amount
  ['groceries 2000', { amount: 2000, category: 'groceries', date: TODAY }],
  ['rent 2050', { amount: 2050, category: 'home' }],

  // Numbers that belong to the name
  ['unleaded 95 800', { amount: 800, merchant: 'Unleaded 95', category: 'gas' }],
  ['streetwise 5 189', { amount: 189, merchant: 'Streetwise 5' }],
  ['702 radio donation 100', { amount: 100, category: 'gifts' }],
  ['7 up 15', { amount: 15, merchant: '7 Up' }],
  ['bus 201 fare 18', { amount: 18, category: 'transport' }],
  ['2 coffees 90', { amount: 90, category: 'dining' }],
  ['school fees 12000 for 2 kids', { amount: 12000, category: 'education' }],
  ['laptop 12 500', { amount: 12500 }],
  ['rent 8 500', { amount: 8500 }],
  // A list without commas, when every part is known
  ['coffee 45 lunch 120', [{ amount: 45, merchant: 'Coffee' }, { amount: 120, merchant: 'Lunch' }]],
  ['bread 20 milk 35 eggs 60', [{ amount: 20 }, { amount: 35 }, { amount: 60 }]],

  // Quantity times price
  ['45 x 2 coffee', { amount: 90, merchant: 'Coffee' }],
  ['taxi 18 x 2', { amount: 36, category: 'transport' }],
  ['2 x 45 coffee', { amount: 90 }],
  ['3 @ 25 pies', { amount: 75, category: 'dining' }],
  ['3 beers at 35 each', { amount: 105 }],
  ['2x coffee 45', { amount: 45 }],

  // A list under a shop is one visit; a total line is not counted again
  ['Checkers\nmilk 35\nbread 20\ntotal 55', { amount: 55, merchant: 'Checkers', category: 'groceries', items: [{ name: 'Milk', total: 35 }, { name: 'Bread', total: 20 }], unsure: undefined }],
  ['Checkers\nmilk 35\nbread 20', { amount: 55, merchant: 'Checkers', items: [{ name: 'Milk', total: 35 }, { name: 'Bread', total: 20 }] }],
  ['Checkers\nmilk 35\nbread 20\ntotal 60', { amount: 60, merchant: 'Checkers', unsure: true }],
  ['milk 35\nbread 20\ntotal 55', [{ amount: 35, unsure: undefined }, { amount: 20, unsure: undefined }]],
  ['milk 35\nbread 20\ntotal 60', [{ amount: 35, unsure: true }, { amount: 20, unsure: true }]],

  // Dots for thousands, cents
  ['rent 8.500', { amount: 8500 }],
  ['tv 1.299,50', { amount: 1299.5 }],
  ['laptop R12.999', { amount: 12999 }],
  ['shoprite 2.500', { amount: 2500, merchant: 'Shoprite' }],
  ['pnp R1.234,56', { amount: 1234.56, merchant: 'Pick n Pay' }],
  ['50c sweet', { amount: 0.5 }],
  ['coffee 45.50', { amount: 45.5 }],
  ['sugar 0.750 kg 25', { amount: 25 }],
  ['milk 2 l 35', { amount: 35 }],

  // Money that came in
  ['Sam paid me back 200', { type: 'income', amount: 200, merchant: 'Sam' }],
  ['got 350 back from takealot', { type: 'expense', amount: -350, merchant: 'Takealot' }],
  ['sassa grant 2180', { type: 'income', amount: 2180, category: 'other-income' }],
  ['pension 4200', { type: 'income', category: 'other-income' }],
  ['nsfas allowance 1650', { type: 'income', category: 'other-income' }],
  ['got R500 from mom', { type: 'income', amount: 500, merchant: 'Mom' }],
  ['mom sent me 500', { type: 'income', amount: 500, merchant: 'Mom' }],
  ['won 300 on lotto', { type: 'income', amount: 300 }],
  ['client paid invoice 8500', { type: 'income', amount: 8500, category: 'freelance' }],
  ['got my deposit back 5000', { type: 'income', amount: 5000 }],
  ['tips 320', { type: 'income', amount: 320 }],
  ['pay day 15000', { type: 'income', amount: 15000, category: 'salary' }],
  ['tax refund 4200 from SARS', { type: 'income', amount: 4200, category: 'other-income' }],
  ['Thabo paid 500', { type: 'income', amount: 500, merchant: 'Thabo', unsure: true }],
  ['Thabo has just paid $50', { type: 'income', amount: 50, currency: 'USD', merchant: 'Thabo', unsure: true }],
  ['insurance paid 5000', { type: 'income', amount: 5000, unsure: true }],
  ['rent paid 9000', { type: 'expense', amount: 9000, merchant: 'Rent', category: 'home', unsure: undefined }],
  // A tip belongs to the meal
  ['lunch 120, R50 tip', { type: 'expense', amount: 170, tip: 50, merchant: 'Lunch' }],
  ['lunch 120 plus 20 tip', { amount: 140, tip: 20 }],
  ['dinner 450 incl tip 50', { amount: 450, tip: 50 }],
  // Paying someone for something is an expense
  ['paid Sam 300 for the tyres', { type: 'expense', amount: 300, merchant: 'Sam', note: 'tyres' }],

  // Times and litres are not amounts, shops or rhythms
  ['gym at 6 pm 50', { amount: 50, merchant: 'Gym', recurring: undefined }],
  ['car wash 120 at 3pm', { amount: 120, merchant: 'Car Wash' }],
  ['haircut 180 at 5', { amount: 180, merchant: 'Haircut' }],
  ['petrol 950 for 40 litres at 23.75', { amount: 950, category: 'gas' }],
  ['uber 14:30 R95', { amount: 95, merchant: 'Uber' }],
  ['gym 500 pm', { amount: 500, recurring: { frequency: 'monthly', day: null } }],

  // Dates
  ['nandos 1/4 chicken 79', { amount: 79, merchant: "Nando's", date: TODAY }],
  ['concert tickets 900 for 3 Jan', { amount: 900, merchant: 'Concert Tickets for 3 Jan', date: TODAY }],
  ['birthday present 250 for 14 Feb', { amount: 250, date: TODAY, category: 'gifts' }],
  ['flights 4500 tomorrow', { amount: 4500, date: TODAY }],
  ['gift 300 on 25-12', { amount: 300, date: '2026-12-25' }],
  ['taxi 20 mon', { amount: 20, date: '2026-12-21' }],
  ['groceries 800 last week', { amount: 800, date: '2026-12-19' }],
  ['taxi fare 18 izolo', { amount: 18, date: '2026-12-25' }],
  ['petrol 800 eergister', { amount: 800, date: '2026-12-24' }],

  // Rhythms of a bill
  ['gym 450 every 2 weeks', { amount: 450, recurring: { frequency: 'weekly', interval: 2 } }],
  ['gym 450 fortnightly', { recurring: { frequency: 'weekly', interval: 2 } }],
  ['insurance 900 quarterly', { recurring: { frequency: 'monthly', interval: 3 } }],
  ['insurance 900 every three months', { recurring: { frequency: 'monthly', interval: 3 } }],
  ['school fees 4500 per term', { recurring: { frequency: 'monthly', interval: 3 } }],
  ['levy 1200 every 6 months', { recurring: { frequency: 'monthly', interval: 6 } }],
  ['levy 1200 twice a year', { recurring: { frequency: 'monthly', interval: 6 } }],
  ['cleaner 400 twice a month', { recurring: { frequency: 'weekly', interval: 2 } }],
  ['gardener 300 every second friday', { recurring: { frequency: 'weekly', interval: 2, weekday: 'friday' } }],
  ['car licence 800 once a year', { recurring: { frequency: 'yearly' } }],
  ['domain 300 every 2 years', { recurring: { frequency: 'yearly', interval: 2 } }],
  ['rent 6500 last day of the month', { recurring: { frequency: 'monthly', day: 31 } }],
  ['rent 6500 month end', { recurring: { frequency: 'monthly', day: 31 } }],
  // Instalments
  ['couch 500 monthly for 12 months', { amount: 500, recurring: { frequency: 'monthly', day: null, remaining: 12 } }],
  ['couch 12 x 500 monthly', { amount: 500, recurring: { frequency: 'monthly', day: null, remaining: 12 } }],
  ['tv 300 weekly for 6 months', { amount: 300, recurring: { frequency: 'weekly', remaining: 26 } }],
  ['insurance 900 quarterly for 2 years', { recurring: { frequency: 'monthly', interval: 3, remaining: 8 } }],
  ['licence 700 yearly on 29 february', { recurring: { frequency: 'yearly', date: '2027-02-28', day: 29 } }],
  ['insurance 400 monthly for a year', { amount: 400, recurring: { frequency: 'monthly', day: null, remaining: 12 } }],
  // Until a day
  ['gym 500 monthly until june', { amount: 500, merchant: 'Gym', recurring: { frequency: 'monthly', day: null, until: '2027-06-30' } }],
  ['gym 500 monthly on the 1st until 15 june', { recurring: { frequency: 'monthly', day: 1, until: '2027-06-15' } }],
  ['dstv 900 every month till the end of march', { merchant: 'DStv', recurring: { frequency: 'monthly', day: null, until: '2027-03-31' } }],
  ['soccer 250 weekly, ends 15 march', { recurring: { frequency: 'weekly', until: '2027-03-15' } }],
  ['cleaner 350 weekly on fridays', { amount: 350, category: 'home', recurring: { frequency: 'weekly', weekday: 'friday' } }],

  // Somebody else pays it back
  ['flight 3500, claim from Acme', { amount: 3500, merchant: 'Flight', claimFrom: 'Acme' }],
  ['doctor 800, claim 600 from the medical aid', { amount: 800, category: 'health', claimFrom: 'Medical Aid', claimAmount: 600 }],
  ['taxi 250 claim it back from work', { amount: 250, merchant: 'Taxi', claimFrom: 'Work', isBusiness: false }],
  ['printing 90 bill to Khanya Consulting', { amount: 90, claimFrom: 'Khanya Consulting' }],
  ['hotel 1200 to be reimbursed by Acme', { amount: 1200, merchant: 'Hotel', claimFrom: 'Acme' }],
  ['insurance claim 500', { amount: 500, claimFrom: undefined }],
  ['hotel $200, claim $80 from Acme', { amount: 200, currency: 'USD', claimFrom: 'Acme', claimAmount: 80, claimCurrency: 'USD' }],
  ['hotel $200 acme pays R900 back', { amount: 200, currency: 'USD', claimFrom: 'Acme', claimAmount: 900, claimCurrency: 'ZAR' }],

  // Partly something else
  ['checkers 850 of which 200 gifts', { amount: 850, category: 'groceries', parts: [{ amount: 200, category: 'gifts' }] }],
  ['checkers 900, 200 of that was gifts and 100 for the dogs', { amount: 900, parts: [{ amount: 200, category: 'gifts' }, { amount: 100, category: 'pets' }] }],
  ['makro 1200, 300 of it was for work', { amount: 1200, isBusiness: false, parts: [{ amount: 300, isBusiness: true }] }],
  ['checkers 200 of which 200 gifts', { amount: 200, parts: [{ amount: 200, category: 'gifts' }] }],

  // Discounts
  ['pizza 189 less 20 discount', { amount: 169, merchant: 'Pizza', unsure: undefined }],
  ['shoes 800 less 10%', { amount: 720, merchant: 'Shoes', unsure: undefined }],
  ['shoes 800 less 90 at Spar', { amount: 710, unsure: true }],

  // Sentences that need a second opinion keep our reading, marked unsure
  ['petrol is always 900', { amount: 900, unsure: true }],
  ['my name is Thandi and I spent 200 on taxi', { amount: 200, unsure: true }],
  ['went to the mall yesterday and bought shoes for 800 then had lunch for 150 and paid 40 for parking', { unsure: true }],
  ['3 for 100', { amount: 100, unsure: true }],
  ['atm withdrawal 1000', { amount: 1000, unsure: true }],
  ['5km run entry 150', { amount: 150 }],
  ['10 km taxi 30', { amount: 30, category: 'transport' }],

  // Money that comes in
  ['made 800 from braiding hair', { type: 'income', amount: 800, merchant: 'Braiding Hair' }],
  ['made 350 selling vetkoek', { type: 'income', amount: 350 }],
  ['300 from mom', { type: 'income', amount: 300, merchant: 'Mom' }],
  ['got money from dad 500', { type: 'income', amount: 500, merchant: 'Dad' }],
  ['ewallet from dad 300', { type: 'income', amount: 300, merchant: 'Dad' }],
  ['dad ewallet me 300', { type: 'income', amount: 300, merchant: 'Dad' }],
  ['got my stokvel money 6000', { type: 'income', amount: 6000 }],
  ['tenant paid 4500 rent', { type: 'income', amount: 4500, merchant: 'Tenant', note: 'rent' }],
  ['tenant rent 4500', { type: 'income', amount: 4500 }],
  ['got rent from tenant 4500', { type: 'income', amount: 4500, merchant: 'Tenant' }],
  ['kids dad paid 1500 maintenance', { type: 'income', amount: 1500, merchant: 'Kids Dad' }],
  ['sold 20 vetkoek for 200', { type: 'income', amount: 200 }],
  ['deposit back 100 for bottles', { type: 'income', amount: 100 }],
  ['bread from spar 20', { type: 'expense', amount: 20, merchant: 'Spar' }],
  ['flowers from mom 300', { type: 'expense', amount: 300 }],
  ['took one item back, got 300', { type: 'expense', amount: -300 }],

  // A number that says which one, and words for thousands
  ['petrol 95 600', { amount: 600, category: 'gas', merchant: 'Petrol 95' }],
  ['shoes size 7 899', { amount: 899, category: 'shopping' }],
  ['school fees grade 4 950', { amount: 950, category: 'education' }],
  ['nappies size 4 299', { amount: 299 }],
  ['rent 8 500', { amount: 8500 }],
  ['lobola 45 thousand', { amount: 45000, merchant: 'Lobola' }],
  ['car 85 thousand', { amount: 85000, merchant: 'Car' }],
  ['house 1.2 million', { amount: 1200000, merchant: 'House', unsure: true }],
  ['electricity 65 units R200', { amount: 200, category: 'utilities' }],
  ['steam 9.99$', { amount: 9.99, currency: 'USD' }],
  ['dinner 120€', { amount: 120, currency: 'EUR' }],
  ['pub 23.50£', { amount: 23.5, currency: 'GBP' }],

  // The price of one, and how many: the note says how it was worked out
  ['hotel 800 a night for 3 nights', { amount: 2400, merchant: 'Hotel', note: '800 x 3' }],
  ['hotel 800 per night x 3', { amount: 2400, merchant: 'Hotel' }],
  ['domestic 350 per day for 2 days', { amount: 700, merchant: 'Domestic', note: '350 x 2' }],
  ['gardener 80 an hour 3 hours', { amount: 240, merchant: 'Gardener' }],
  ['coffee 35 x3', { amount: 105, merchant: 'Coffee', note: '35 x 3' }],
  ['coffee 3x35', { amount: 105, merchant: 'Coffee' }],
  ['3 coffees 35 each', { amount: 105, note: '3 x 35', unsure: undefined }],
  ['tyres 4 at 800', { amount: 3200, merchant: 'Tyres', note: '4 x 800' }],
  ['4 tyres at 800', { amount: 3200 }],
  ['meat 2kg @ 120', { amount: 240, category: 'groceries' }],
  ['lunch 85 x 4', { amount: 340, note: '85 x 4' }],
  ['lunch for 2 at 12', { amount: 2 }],

  // What only says something about the expense
  ['petrol 600 at 45210km', { amount: 600, merchant: 'Petrol', note: '45210km' }],
  ['petrol 600 at 23.45/l', { amount: 600, merchant: 'Petrol', note: '23.45/l' }],
  ['checkers 450 with a 100 voucher', { amount: 450, merchant: 'Checkers', note: '100 voucher', unsure: undefined }],
  ['doctor 650, discovery will refund', { amount: 650, merchant: 'Doctor', claimFrom: 'Discovery' }],
  ['hi, coffee 45', { amount: 45, merchant: 'Coffee' }],
  ['good morning lunch 120', { amount: 120, merchant: 'Lunch' }],
  ['morning coffee 45', { amount: 45, merchant: 'Morning Coffee' }],
  ['coffee 45 :)', { amount: 45, merchant: 'Coffee' }],
  ['please add coffee 45 thanks', { amount: 45, merchant: 'Coffee' }],
  ['ugh petrol 600 again', { amount: 600, merchant: 'Petrol' }],

  // Lists
  ['petrol 600 n lunch 85', [{ amount: 600, merchant: 'Petrol' }, { amount: 85, merchant: 'Lunch' }]],
  ['pick n pay 450', { amount: 450, merchant: 'Pick n Pay' }],
  ['petrol 600/lunch 85/airtime 50', [{ amount: 600 }, { amount: 85 }, { amount: 50, category: 'airtime' }]],
  ['petrol 600, lunch 85, total 685', [{ amount: 600, unsure: undefined }, { amount: 85 }]],
  ['petrol 600, lunch 85, total 700', [{ amount: 600, unsure: true }, { amount: 85, unsure: true }]],
  ['coffee 45 and muffin 30, 75 in total', [{ amount: 45 }, { amount: 30 }]],
  ['spar: bread 20, milk 35, eggs 48, total 103', { amount: 103, merchant: 'Spar', items: [{ name: 'Bread', total: 20 }, { name: 'Milk', total: 35 }, { name: 'Eggs', total: 48 }] }],
  ['at spar: bread 20, milk 35', { amount: 55, merchant: 'Spar' }],
  ['spar 103, bread 20, milk 35, eggs 48', { amount: 103, merchant: 'Spar' }],
  ['checkers 100, lunch 60, taxi 40', [{ amount: 100 }, { amount: 60 }, { amount: 40 }]],
  ['bread 20, milk 35, eggs 48, total 103 at spar', [{ amount: 20, merchant: 'Spar' }, { amount: 35, merchant: 'Spar' }, { amount: 48, merchant: 'Spar' }]],
  ['petrol 500 and coffee 35 at engen', [{ amount: 500, merchant: 'Engen', category: 'gas' }, { amount: 35, merchant: 'Engen', category: 'dining' }]],

  // A part of the amount, and never something on top of it
  ['checkers 450 including airtime 100', { amount: 450, merchant: 'Checkers', parts: [{ amount: 100, category: 'airtime' }] }],
  ['checkers 450 incl 100 airtime', { amount: 450, parts: [{ amount: 100, category: 'airtime' }] }],
  ['checkers 450, of which 100 was for mom', { amount: 450, merchant: 'Checkers', note: 'of which 100 was for mom', parts: undefined }],
  ['dinner 500 including drinks 150', { amount: 500, merchant: 'Dinner', parts: undefined }],
  ['dinner 500 of which 600 was for pets', { parts: undefined, unsure: true }], // more than the whole
  ['lunch 120 incl tip 20', { amount: 120, tip: 20 }],

  // Words from the shops and streets here, and a slip of the finger
  ...Object.entries({
    'mealie meal 129': 'groceries', 'maas 30': 'groceries', 'tripe 80': 'groceries', 'gas refill 350': 'utilities', 'paraffin 60': 'utilities', 'candles 20': 'utilities',
    'panado 45': 'pharmacy', 'apteek 150': 'pharmacy', 'castle lager 120': 'dining', 'six pack 150': 'dining', 'tuck shop 30': 'dining', 'padkos 150': 'dining',
    'shisa nyama 250': 'dining', 'umgalelo 500': 'savings', 'mashonisa 1000': 'fees', 'skoolfooie 950': 'education', 'kerk 200': 'gifts', 'discovery 3500': 'health',
    'cofee 45': 'dining', 'grocries 450': 'groceries', 'petrol 600': 'gas', 'peter 600': null, 'brad 20': null, 'heath 500': null, 'petro 600': null,
  }).map(([message, category]) => [message, { category }]),
  ['cofee 45', { merchant: 'Cofee' }],
];

test('what is still to be paid is a single reminder, and what was paid is an expense', () => {
  // TODAY is Saturday 26 December 2026.
  const once = date => ({ frequency: 'monthly', date, day: Number(date.slice(8)), remaining: 1, isPlan: true });
  const plans = {
    'pay the plumber 850 on friday': ['Plumber', '2027-01-01'], 'must pay the plumber 850 by friday': ['Plumber', '2027-01-01'], 'plumber 850 this friday': ['Plumber', '2027-01-01'],
    'need to pay aunty 500 by friday': ['Aunty', '2027-01-01'], 'have to pay the garden guy 300 on monday': ['Garden Guy', '2026-12-28'],
    'pay aunty 500 on the 30th': ['Aunty', '2026-12-30'], 'electricity bill 1200 on the 30th': ['Electricity Bill', '2026-12-30'],
    'pay school trip 250 before friday': ['School Trip', '2026-12-31'], 'must pay aunty 500 by month end': ['Aunty', '2026-12-31'],
    'going to buy a gift for 300 tomorrow': ['Gift', '2026-12-27'],
  };
  for (const [text, [merchant, date]] of Object.entries(plans)) {
    assert.deepEqual(parse(text).map(e => [e.type, e.merchant, e.recurring]), [['expense', merchant, once(date)]], text);
  }
  const paid = {
    'paid the plumber 850 on friday': '2026-12-25', 'lunch 85 friday': '2026-12-25', 'lunch 85 on the 20th': '2026-12-20', 'pay the plumber 850': TODAY,
    'electricity bill 1200 on the 20th': '2026-12-20', 'lunch 85 this past sunday': '2026-12-20',
  };
  for (const [text, date] of Object.entries(paid)) assert.deepEqual(parse(text).map(e => [e.date, e.recurring]), [[date, undefined]], text);
  assert.equal(parse('must pay aunty 500'), null, 'without a day there is nothing to remind of, and nothing was paid');
});

test('a week ago is a day, and twice a week is a week of it', () => {
  assert.deepEqual(parse('lunch 85 a week ago').map(e => [e.merchant, e.date, e.recurring]), [['Lunch', '2026-12-19', undefined]]);
  assert.deepEqual(parse('petrol 600 a month ago').map(e => [e.merchant, e.date, e.recurring]), [['Petrol', '2026-11-26', undefined]]);
  assert.deepEqual(parse('domestic worker 350 every tuesday and friday').map(e => [e.merchant, e.note, e.amount, e.recurring]), [
    ['Domestic Worker', 'Tuesday', 350, { frequency: 'weekly', weekday: 'tuesday' }], ['Domestic Worker', 'Friday', 350, { frequency: 'weekly', weekday: 'friday' }],
  ]);
  assert.deepEqual(parse('domestic 350 twice a week').map(e => [e.merchant, e.note, e.amount, e.recurring]), [['Domestic', 'twice a week', 700, { frequency: 'weekly' }]]);
  assert.deepEqual(parse('huur 8500 elke maand op die 1ste').map(e => [e.merchant, e.amount, e.recurring]), [['Huur', 8500, { frequency: 'monthly', day: 1 }]]);
});

test('bought on terms, in whatever order it is said', () => {
  const plan = (remaining, total) => ({ frequency: 'monthly', interval: 1, remaining, total });
  assert.deepEqual(parse('laybye school shoes 600 3 months').map(e => [e.merchant, e.amount, e.recurring]), [['School Shoes', 200, plan(3, 600)]]);
  assert.deepEqual(parse('couch 9000 on account, 24 months').map(e => [e.merchant, e.amount, e.recurring]), [['Couch', 375, plan(24, 9000)]]);
  // The deposit is paid now, and is a part of the price.
  assert.deepEqual(parse('laybuy bicycle 1800 in 6 months, deposit 300').map(e => [e.merchant, e.amount, e.recurring]), [['Bicycle', 250, { ...plan(6, 1500), date: '2027-01-26' }], ['Bicycle deposit', 300, undefined]]); // the first part comes a month after the deposit
});

test('a rate of interest is no expense', () => {
  assert.equal(parse('home loan interest 11.5'), null);
  assert.deepEqual(parse('interest 12.45 charged by bank').map(e => e.amount), [12.45]);
});

// Everyday messages must never need AI.
const CERTAIN = ['coffee 45', 'R250 petrol at Engen yesterday card', 'taxi 18', 'rent 8500', 'pnp 455.90', 'lunch at nandos 120', 'salary 25000', 'netflix 199 monthly'];
for (const message of CERTAIN) test(`is sure about "${message}"`, () => assert.ok(parse(message).every(e => !e.unsure)));

// [what follows "bill", the bill]
const BILLS = [
  ['rent 6500 on the 1st', { frequency: 'monthly', day: 1 }],
  ['rent 6500 on the 31st', { frequency: 'monthly', day: 31 }],
  ['car insurance 1200 debit order 3rd', { frequency: 'monthly', day: 3 }],
  ['rent 6500 last day of the month', { frequency: 'monthly', day: 31 }],
  ['rent 6500 end of the month', { frequency: 'monthly', day: 31 }],
  ['rent 6500 month end', { frequency: 'monthly', day: 31 }],
  ['netflix 199', { frequency: 'monthly', day: null }],
  ['couch 12 x 500', { frequency: 'monthly', day: null, remaining: 12 }],
  ['couch 500 x 12', { frequency: 'monthly', day: null, remaining: 12 }],
  ['couch 500 for 6 payments', { frequency: 'monthly', day: null, remaining: 6 }],
  ['car 4500 over 24 months', { frequency: 'monthly', day: null, remaining: 24 }],
  ['gym 450 every 2 weeks', { frequency: 'weekly', interval: 2 }],
];
for (const [message, recurring] of BILLS) {
  test(`reads the bill "${message}"`, () => {
    const [entry, ...more] = parseQuickAdd(message, { today: TODAY, asBill: true });
    assert.equal(more.length, 0);
    const { isGuess, ...found } = entry.recurring;
    assert.deepEqual(found, recurring);
    assert.ok(entry.amount > 0 && entry.merchant);
  });
}

// [the message, the amount of one payment, how many, the price or none, how often]
const IN_PARTS = [
  ['laptop 4800 over 10 months', 480, 10, 4800, 'monthly'],
  ['Bought a laptop for R4,800 in 10x on my credit card', 480, 10, 4800, 'monthly'],
  ['fridge 6000 over 12 months from 1 feb', 500, 12, 6000, 'monthly'],
  ['dress 900 in 3 interest-free payments', 300, 3, 900, 'monthly'],
  ['shoes 900 in 4 instalments every 2 weeks', 225, 4, 900, 'weekly', 2],
  ['shoes 900 in 4 payments over 6 weeks', 225, 4, 900, 'weekly', 2],
  ['jacket 4 payments of 250', 250, 4, undefined, 'monthly'],
  ['laptop 480 a month for 10 months', 480, 10, undefined, 'monthly'],
  ['laptop 480 monthly over 10 months', 480, 10, undefined, 'monthly'],
  ['loan 5000 over 3 months at 10%', 1666.67, 3, 5000, 'monthly'],
];
for (const [message, amount, times, price, frequency, interval = 1] of IN_PARTS) {
  test(`reads what is paid in parts: "${message}"`, () => {
    const [entry, ...more] = parse(message);
    const { recurring } = entry;
    assert.deepEqual([more.length, entry.amount, recurring.remaining, recurring.total, recurring.frequency, recurring.interval || 1], [0, amount, times, price, frequency, interval]);
  });
}

test('a price is not paid in parts because it has a number in it', () => {
  for (const message of ['2x coffee 45', 'milk 2 x 20', 'spent 4800 over 3 months on petrol', 'holiday 5000 in 3 months', 'uber 53.90']) {
    assert.ok(parse(message).every(e => !e.recurring || e.recurring.remaining === 1), message);
  }
});

// [message, name, day]
const AHEAD = [
  ['dentist 800 tomorrow', 'Dentist', '2026-12-27'], ['taxi 80 môre', 'Taxi', '2026-12-27'], ['flight 2500 next friday', 'Flight', '2027-01-01'],
  ['rent 8000 next week', 'Rent', '2027-01-02'], ['car service 3200 in 3 days', 'Car Service', '2026-12-29'], ['holiday 5000 in 3 months', 'Holiday', '2027-03-26'],
  ['plumber 850 5 january 2027', 'Plumber', '2027-01-05'], ['school fees 5 jan 1850', 'School Fees', '2027-01-05'], ['flight 1800 on 28 dec', 'Flight', '2026-12-28'],
];
for (const [message, name, date] of AHEAD) {
  test(`a day that is still to come makes it a plan: "${message}"`, () => {
    const [entry, ...more] = parse(message);
    assert.deepEqual([more.length, entry.merchant, entry.recurring.remaining, entry.recurring.isPlan, entry.recurring.date], [0, name, 1, true, date]);
  });
}

test('what they did not buy is not spending', () => {
  for (const text of ["I didn't buy coffee 45", 'we never paid 500', 'i have not paid the plumber 500', "lunch wasn't 50", 'it wasnt 50', "haven't paid the 300 yet", 'cannot pay 500']) assert.equal(parse(text), null, text);
  for (const text of ['forget me not flowers 80', 'lets not cook takeaways 120', 'coffee 45 not cash']) assert.ok(parse(text), text);
});

test('what was paid for a day ahead, or on a day that has passed, is spending', () => {
  for (const message of ['booked a flight 2500 next friday', 'paid 900 for tickets tomorrow', 'tickets 900 for tomorrow', 'hotel 3200 for 3 jan', 'coffee 45 on friday', 'groceries 800 on the 28th', 'gift 300 on 15 march']) {
    assert.ok(parse(message).every(e => !e.recurring && e.date <= TODAY), message);
  }
  assert.equal(parse('booked a flight 2500 next friday')[0].date, TODAY);
});

test('"starting next month" comes back every month', () => {
  for (const message of ['gym 450 starting next month', 'gym 450 from 26 january']) {
    const { merchant, recurring } = parse(message)[0];
    assert.deepEqual([merchant, recurring.frequency, recurring.remaining, recurring.isGuess, recurring.date], ['Gym', 'monthly', undefined, true, '2027-01-26'], message);
  }
});

test('wages someone pays are not income', () => {
  assert.deepEqual(['domestic wages 1200', "gardener's wages 400", 'nanny salary 6000', 'salary 25000', 'my wages 5000'].map(m => parse(m)[0].type), ['expense', 'expense', 'expense', 'income', 'income']);
});

test('everyday words find their category', () => {
  const cases = {
    groceries: ['cheese', 'toilet paper', 'dishwasher tablets', 'coffee beans'], dining: ['sandwich', 'fish and chips', 'bier'], transport: ['car licence', 'mechanic', 'bus ticket'],
    home: ['fridge', 'couch', 'inverter', 'armed response', 'loodgieter', 'batteries', 'home loan'], shopping: ['tv', 'skoene', 'baby clothes'], personal: ['dry cleaning', 'laundry'],
    fees: ['personal loan', 'speeding ticket', 'courier'], health: ['gym membership', 'yoga'], entertainment: ['padel', 'movie tickets'], travel: ['flight tickets', 'bed and breakfast'],
    subscriptions: ['tv licence'], airtime: ['cell contract'], education: ['swimming lessons', 'nanny'], pharmacy: ['shampoo'], gifts: ['baby shower', 'pocket money'],
  };
  for (const [category, words] of Object.entries(cases)) for (const word of words) assert.equal(parse(`${word} 100`)[0].category, category, word);
});

test('how often: the rhythm, every how many, and the day', () => {
  const read = text => { const { rest, ...found } = extractFrequency(text) || {}; return found; };
  assert.deepEqual(read('gym 450 monthly'), { frequency: 'monthly', day: null });
  assert.deepEqual(read('gym 450 every 2 weeks'), { frequency: 'weekly', interval: 2 });
  assert.deepEqual(read('gym 450 every other week'), { frequency: 'weekly', interval: 2 });
  assert.deepEqual(read('fees 900 every quarter'), { frequency: 'monthly', interval: 3 });
  assert.deepEqual(read('fees 900 half-yearly'), { frequency: 'monthly', interval: 6 });
  assert.deepEqual(read('fees 900 every twelve months'), { frequency: 'monthly', interval: 12 });
  assert.deepEqual(read('rent 6500 end of every month'), { frequency: 'monthly', day: 31 });
  assert.deepEqual(read('rent 6500 monthly on the 25th'), { frequency: 'monthly', day: 25 });
  assert.equal(extractFrequency('gym 450 every 2 weeks').rest, 'gym 450');
  assert.equal(extractFrequency('gym at 6 pm 50'), null);
  assert.equal(extractFrequency('lunch 120'), null);
});

test('the day a bill is due, as an answer', () => {
  assert.deepEqual(['the 1st', '25', 'on the 3rd', 'month end', 'last day of the month', 'end of the month', 'friday', '32', 'lunch'].map(readBillDay),
    [1, 25, 3, 31, 31, 31, null, null, null]);
});

test('what the others must not see is said in many ways, and is no part of the name', () => {
  for (const text of [
    'gift 350 private', 'private gift 350', 'private: gift 350', 'Private - gift 350', 'gift 350 (private)', 'gift 350, private', 'gift 350 *private*', 'gift 350 #private',
    'gift 350, keep it private', 'gift 350 please keep this private', "gift 350 don't tell Sipho", "gift 350 don't show it to thandi", 'gift 350 just for me', 'just for me: gift 350',
    'gift 350 keep it a secret', 'gift 350 hide it', 'gift 350 hide this from sipho', 'private 350 gift',
    'secret gift 350', 'gift 350 secret', 'gift R350 (secret)', 'gift 350 rand, secretly', 'gift 350 privately', 'gift 350 hidden', "gift 350, it's a secret", 'gift 350 this is private',
  ]) assert.deepEqual(parse(text).map(e => [e.merchant, e.amount, e.isPrivate, e.note, e.tags]), [['Gift', 350, true, null, []]], text);
  assert.deepEqual(parse('geskenk 350 privaat').map(e => [e.merchant, e.isPrivate]), [['Geskenk', true]]);

  const [entry] = parse('gift 350 private yesterday at typo for work, claim from Acme');
  assert.deepEqual([entry.merchant, entry.isPrivate, entry.date, entry.isBusiness, entry.claimFrom], ['Typo', true, '2026-12-25', true, 'Acme']);
  assert.deepEqual(parse('gift 350 not private').map(e => [e.merchant, e.isPrivate]), [['Gift', undefined]]);
});

test('private about one line, or about all of them', () => {
  const read = text => parse(text).map(e => [e.merchant, Boolean(e.isPrivate)]);
  const [coffee, gift, flowers] = ['Coffee', 'Gift', 'Flowers'];
  assert.deepEqual(read('coffee 45, gift 350 private'), [[coffee, false], [gift, true]]);
  assert.deepEqual(read('gift 350 private, coffee 45'), [[gift, true], [coffee, false]]);
  assert.deepEqual(read('coffee 45\ngift 350, private\nflowers 90'), [[coffee, false], [gift, true], [flowers, false]]);
  for (const text of ['private: gift 350, flowers 200', 'gift 350, flowers 200, private', 'gift 350 and flowers 200, keep both private', 'private:\ngift 350\nflowers 200', 'gift 350\nflowers 200\nkeep these private']) {
    assert.deepEqual(read(text), [[gift, true], [flowers, true]], text);
  }
  assert.deepEqual(parse('Checkers private\nmilk 35\nbread 20\ntotal 55').map(e => [e.merchant, e.amount, e.isPrivate, e.items.length]), [['Checkers', 55, true, 2]]);
});

test('a private school is not a secret', () => {
  for (const text of ['private school 5000', 'private lessons 300', 'private doctor 800', 'netcare private hospital 12000', 'private label cola 20', 'rmb private bank fee 250', 'private party 2000', 'privaat skool 5000', 'secret santa 200', 'coffee 45 for me']) {
    assert.deepEqual(parse(text).map(e => e.isPrivate), [undefined], text);
  }
  assert.deepEqual(parse('doctor 800 private').map(e => [e.merchant, e.isPrivate]), [['Doctor', true]]);
  assert.deepEqual(['private', 'keep it private', 'not private', 'no longer private', 'private school'].map(text => takePrivate(text)), [
    { isPrivate: true, rest: '' }, { isPrivate: true, rest: '' }, { isPrivate: false, rest: '' }, { isPrivate: false, rest: '' }, { isPrivate: false, rest: 'private school' },
  ]);
});

test('PINs, codes and phone numbers are kept away from AI', () => {
  for (const text of ['my pin is 1234', 'otp 482913', 'the code is 482913', 'call me on 082 555 0100']) assert.equal(looksPrivate(text), true, text);
  for (const text of ['coffee 45', 'lunch at spar 120', 'how much did I spend']) assert.equal(looksPrivate(text), false, text);
});

for (const [message, expected] of PHRASES) {
  test(`parses "${message.replace(/\n/g, ' ⏎ ')}"`, () => {
    const entries = parse(message);
    assert.ok(entries, 'expected the message to be recognised');
    const want = Array.isArray(expected) ? expected : [expected];
    assert.equal(entries.length, want.length, `entries: ${JSON.stringify(entries)}`);
    want.forEach((fields, i) => {
      for (const [key, value] of Object.entries(fields)) {
        // The parts of a slip have a name too, and a note when the category does not say it.
        const found = key === 'parts' ? entries[i].parts?.map(({ name, note, ...part }) => part) : entries[i][key];
        assert.deepEqual(found, value, `${key} in ${JSON.stringify(entries[i])}`);
      }
    });
  });
}

// [the message, who pays it back, how much of it when not all]
const PAID_BACK = [
  ['uber 240 claim from acme', 'Acme'],
  ['uber 240 acme will pay me back', 'Acme'],
  ['uber 240, acme pays me back', 'Acme'],
  ['uber 240 but acme pays me back', 'Acme'],
  ['uber 240 acme pays', 'Acme'],
  ['uber 240 the client is paying', 'Client'],
  ['taxi 90 my work covers it', 'Work'],
  ['lunch 300 my boss is paying me back', 'Boss'],
  ['Uber R240 - Acme will refund me', 'Acme'],
  ['doctor 800 medical aid pays 600 back', 'Medical Aid', 600],
];
for (const [message, who, part] of PAID_BACK) {
  test(`somebody pays it back: "${message}"`, () => {
    const [entry, ...more] = parse(message);
    assert.deepEqual([more.length, entry.type, entry.claimFrom, entry.claimAmount], [0, 'expense', who, part]);
    assert.ok(!/pay|cover|refund|back/i.test(entry.merchant), entry.merchant);
  });
}

test('words that look like somebody paying it back are still what was bought', () => {
  assert.deepEqual(parse('car 450 seat covers').map(e => [e.merchant, e.claimFrom]), [['Car Seat Covers', undefined]]);
  assert.deepEqual(parse('lunch 120 paid by capitec pay').map(e => [e.paymentMethod, e.claimFrom]), [['Capitec Pay', undefined]]);
});

// [the message, what was bought, warranty until, return by, who pays it back, how much of it when not all]
const WITH_PROMISES = [
  ['tv 8000 at Makro, 3 year warranty', 'Makro', '2029-12-26'],
  ['fridge 12000 at Hirschs with 2 years warranty', "Hirsch's", '2028-12-26'],
  ['kettle 400 (2 year guarantee)', 'Kettle', '2028-12-26'],
  ['kettle 400 yesterday, warranty 24 months', 'Kettle', '2028-12-25'], // from the day it was bought
  ['laptop 15000 warranty until 3 march 2028', 'Laptop', '2028-03-03'],
  ['phone 8000, return by 15 jan', 'Phone', undefined, '2027-01-15'],
  ['shoes 900 at Zara, can return within 30 days', 'Zara', undefined, '2027-01-25'],
  ['iphone 18000 at istore on 3 dec, 1 year warranty, return by 5 jan', 'iStore', '2027-12-03', '2027-01-05'],
  ['laptop 15000 at Incredible, claim from Acme, warranty 1 year, for work, card', 'Incredible Connection', '2027-12-26', undefined, 'Acme'],
  ['fridge 12000 at hirschs, 2 year warranty, claim 5000 from Acme', "Hirsch's", '2028-12-26', undefined, 'Acme', 5000],
  ['flight 2450, claim from Acme, for work', 'Flight', undefined, undefined, 'Acme'],
  ['flight 2450 claim from Acme for work', 'Flight', undefined, undefined, 'Acme'],
];
for (const [message, name, warrantyUntil, returnBy, claimFrom, claimAmount] of WITH_PROMISES) {
  test(`a purchase with all that belongs to it: "${message}"`, () => {
    const [entry, ...more] = parse(message);
    assert.deepEqual([more.length, entry.merchant, entry.warrantyUntil, entry.returnBy, entry.claimFrom, entry.claimAmount, entry.unsure], [0, name, warrantyUntil, returnBy, claimFrom, claimAmount, undefined]);
    assert.equal(entry.isBusiness, / work/.test(message));
  });
}

test('several purchases keep what belongs to each of them', () => {
  const read = text => parse(text).map(e => [e.merchant, e.amount, e.warrantyUntil, e.claimFrom, e.isBusiness, e.isPrivate]);
  assert.deepEqual(read('tv 8000, 3 year warranty, kettle 400'), [['Tv', 8000, '2029-12-26', undefined, false, undefined], ['Kettle', 400, undefined, undefined, false, undefined]]);
  assert.deepEqual(read('hotel 1800, claim from acme, breakfast 90'), [['Hotel', 1800, undefined, 'Acme', false, undefined], ['Breakfast', 90, undefined, undefined, false, undefined]]);
  assert.deepEqual(read('lunch 120, for work, coffee 45'), [['Lunch', 120, undefined, undefined, true, undefined], ['Coffee', 45, undefined, undefined, false, undefined]]);
  assert.deepEqual(read('gift 350, private, coffee 45'), [['Gift', 350, undefined, undefined, false, true], ['Coffee', 45, undefined, undefined, false, undefined]]);
});

test('a warranty or a return can also be what was paid for', () => {
  const read = text => parse(text).map(e => [e.merchant, e.amount, e.warrantyUntil, e.returnBy]);
  assert.deepEqual(read('extended warranty 1200'), [['Extended Warranty', 1200, undefined, undefined]]);
  assert.deepEqual(read('return ticket 500'), [['Return Ticket', 500, undefined, undefined]]);
  assert.equal(parse('car warranty 350 monthly')[0].recurring.frequency, 'monthly');
});

test('everyday names with a word that could mean something else', () => {
  const read = text => { const [e] = parse(text); return [e.merchant, e.amount, Boolean(e.unsure)]; };
  assert.deepEqual(read('half chicken 90'), ['Half Chicken', 90, false]);
  assert.deepEqual(read('double cheeseburger 120'), ['Double Cheeseburger', 120, false]);
  assert.deepEqual(read('paid off the couch 3000'), ['Couch', 3000, false]);
  assert.deepEqual(read("yesterday's lunch 90"), ['Lunch', 90, false]);
  assert.deepEqual(read('lunch was actually 90'), ['Lunch', 90, false]);
  assert.equal(parse('half of 900 at spar')[0].unsure, true, 'how much was it?');
});

// [the message, one payment, every how many months, how many payments when it ends]
const A_YEAR_IN_PARTS = [
  ['school fees 18000 a year in 4 parts', 4500, 3],
  ['school fees 18000 a year in 2 parts', 9000, 6],
  ['school fees 18000 a year in 3 parts', 6000, 4],
  ['school fees 18000 per year in 6 payments', 3000, 2],
  ['school fees 18000 a year in 12 parts', 1500, 1],
  ['school fees 18000 a year in 10 parts', 1800, 1, 10],
  ['skoolgeld 18000 a year in 11 instalments', 1636.36, 1, 11],
];
for (const [message, amount, interval, remaining] of A_YEAR_IN_PARTS) {
  test(`a year in parts: "${message}"`, () => {
    const [entry] = parse(message);
    assert.deepEqual([entry.amount, entry.recurring.frequency, entry.recurring.interval || 1, entry.recurring.remaining, Boolean(entry.unsure)], [amount, 'monthly', interval, remaining, false]);
  });
}

test('a year in a number of parts that fits no rhythm gets a second opinion', () => {
  assert.equal(parse('school fees 18000 a year in 5 parts')[0].unsure, true);
});

const ON_TERMS = ['tv 6000 on lay-by 6 months', 'tv 6000 on lay-bye 6 months', 'tv 6000 layby 6 months', 'tv 6000 6 months lay-by', 'tv 6000 on terms 6 months', 'tv 6000 on account over 6 months', 'tv 6000 on credit 6 months', 'tv 6000 over 6 months'];
for (const message of ON_TERMS) {
  test(`bought on terms: "${message}"`, () => {
    const [entry] = parse(message);
    assert.deepEqual([entry.merchant, entry.amount, entry.recurring.frequency, entry.recurring.remaining, entry.recurring.total], ['Tv', 1000, 'monthly', 6, 6000]);
  });
}

test('an amount and a number of months alone is still not a plan for certain', () => {
  const [entry] = parse('tv 6000 6 months');
  assert.ok(!entry.recurring || entry.unsure, JSON.stringify(entry));
});

// [the message, the day of the month]
const DEBIT_ORDERS = [
  ['bond 8500 debit order on the 1st', 1], ['bond 8500 comes off on the 1st', 1], ['bond 8500 goes off every 25th', 25],
  ['insurance 900 debit order 1st of the month', 1], ['gym 450 debietorder op die 3de', 3], ['bond 8500 by debit order on the 31st', 31],
];
for (const [message, day] of DEBIT_ORDERS) {
  test(`a debit order on a day is a monthly bill: "${message}"`, () => {
    const [entry] = parse(message);
    assert.deepEqual([entry.recurring.frequency, entry.recurring.day, entry.paymentMethod], ['monthly', day, 'Debit order']);
    assert.ok(!/debit|off|order/i.test(entry.merchant), entry.merchant);
  });
}

test('a debit order without a day, or one that went off already, is an expense', () => {
  for (const message of ['bond 8500 debit order', 'bond 8500 went off yesterday', 'gym 450 came off on the 1st']) {
    const [entry] = parse(message);
    assert.deepEqual([entry.recurring, entry.paymentMethod, /off/i.test(entry.merchant)], [undefined, 'Debit order', false], message);
  }
  assert.equal(parse('gym 450 came off on the 1st')[0].date, '2026-12-01');
});

test('the end of a month is a day to pay by, and no part of the name', () => {
  const due = message => { const [e] = parseQuickAdd(message, { today: TODAY, asBill: true, once: true }); return [e.merchant, e.recurring.date]; };
  assert.deepEqual(due('sars 12000 by end of feb'), ['SARS', '2027-02-28']);
  assert.deepEqual(due('sars 12000 end feb'), ['SARS', '2027-02-28']);
  assert.deepEqual(due('sars 12000 by the end of the month'), ['SARS', '2026-12-31']);
  assert.deepEqual(due('sars 12000 by month end'), ['SARS', '2026-12-31']);
  assert.deepEqual(due('sars 12000 end of next month'), ['SARS', '2027-01-31']);
  assert.deepEqual(due('sars 12000 einde van die maand'), ['SARS', '2026-12-31']);
});

test('money from an account they do not keep here leaves the bank alone', () => {
  const bank = [{ id: 'a', name: 'Bank account', kind: 'bank' }];
  const savings = [...bank, { id: 'b', name: 'Savings', kind: 'savings' }];
  const from = (text, accounts) => { const { rest, ...found } = takeSource(text, accounts); return found; };
  assert.deepEqual(from(' sars 12000 from savings', bank), { accountId: null, unkept: 'savings', from: 'from savings' });
  assert.deepEqual(from(' sars 12000 from savings', savings), { accountId: 'b' });
  assert.deepEqual(from(' sars 12000 from my credit card', bank), { paymentMethod: 'Credit card', unkept: 'credit card' });
  assert.deepEqual(from(' sars 12000 out of my cash', bank), { paymentMethod: 'Cash', unkept: 'cash' });
  assert.deepEqual(from(' sars 12000', bank), {});
  assert.deepEqual(parseQuickAdd('coffee 45 from savings', { today: TODAY, accounts: bank }).map(e => [e.merchant, e.accountId]), [['Coffee', null]]);
});

test('an invoice that came in is an expense named after who sent it', () => {
  for (const message of ['invoice 1500 from the plumber', 'paid invoice 1500 plumber']) assert.deepEqual(parse(message).map(e => [e.type, e.merchant, e.amount]), [['expense', 'Plumber', 1500]], message);
});

const QUESTIONS = [
  'can we afford a holiday for 15000', 'should we buy a tv for 6000', 'could i get a loan of 5000', 'will i have 2000 left', 'would it cost 500 more',
  'do we have 300 for petrol', 'is there 500 left', 'are we over 2000 on food', 'have i paid the 450 for gym', 'must i pay 1200 now', 'kan ek 500 spandeer',
  'what happens if i spend 300', 'when did i pay 450',
];
for (const message of QUESTIONS) {
  test(`a question is no expense: "${message}"`, () => assert.equal(parse(message), null));
}

test('things that only start like a question are expenses', () => {
  assert.deepEqual(parse('can of coke 15').map(e => [e.merchant, e.amount]), [['Can of Coke', 15]]);
  assert.deepEqual(parse('will 500').map(e => [e.merchant, e.amount]), [['Will', 500]]);
  assert.deepEqual(parse('may rent 8500').map(e => e.amount), [8500]);
});

const NOT_EXPENSES = [
  'hello', 'thanks!', 'help', 'summary', 'how much did I spend in december?', 'what did I spend on 12 december',
  'how much on coffee in 2026', 'can I afford shoes for 500?', 'show me groceries over 200', 'what is my biggest expense',
  'happy new year 🎉', '', '   ', 'where did my 5000 go?',
  // Numbers that are not money
  'my pin is 1234', 'otp 482913', 'the code is 482913', 'see you at 5', 'meeting at 3', 'turning 30 tomorrow',
  '12 Main Road Sandton', 'i live at 45 Long Street', 'room 12', '5 stars', 'load shedding stage 6', 'bafana won 2-0',
  'I wish I had 1000000', 'can you lend me 200', 'I need 200 for taxi', 'bread is now R20', 'petrol went up by 2 rand',
  'call me on 082 555 0100', 'lotto numbers 5 12 23 34 41 49', 'I have 2 kids',
  // Plans, loans and corrections have their own commands
  'i want to save 10000 for a holiday by december', 'saving for a car 80000', 'i want to spend max 2000 on groceries',
  'limit groceries to 2000', 'remind me to pay 6500 rent on the 1st', 'if I save 500 a month for 12 months', 'save 500 holiday',
  'saved 200 on groceries', 'lent my brother 1000', 'borrowed 500 from my mom', 'I owe the bank 50000', 'my brother owes me 1000',
  'was 50 not 45', '45 should be 54', 'i meant 54', 'nee dit was 50', 'ag sorry it was 54', 'it was 60 for 2',
];
for (const message of NOT_EXPENSES) {
  test(`does not log "${message}"`, () => assert.equal(parse(message), null));
}

test('their own accounts are known by name', () => {
  const accounts = [{ id: 'a', name: 'FNB Cheque' }, { id: 'b', name: 'Savings' }, { id: 'c', name: 'Credit card' }, { id: 'd', name: 'Capitec' }];
  const read = (text, own = accounts) => { const [e] = parseQuickAdd(text, { today: TODAY, accounts: own }); return [e.merchant, e.amount, e.accountId]; };
  assert.deepEqual(read('coffee 45 fnb'), ['Coffee', 45, 'a']);
  assert.deepEqual(read('lunch 120 from my fnb cheque account'), ['Lunch', 120, 'a']);
  assert.deepEqual(read('shoes 900 with my capitec card yesterday'), ['Shoes', 900, 'd']);
  assert.deepEqual(read('airtime 50 out of savings'), ['Airtime', 50, 'b']);
  assert.deepEqual(read('salary 25000 into capitec'), ['Salary', 25000, 'd']);
  assert.deepEqual(read('capitec fees 45'), ['Capitec Fees', 45, undefined], 'the bank itself');
  assert.deepEqual(read('shoes 900 credit card'), ['Shoes', 900, undefined], 'a way of paying leads to its account');
  assert.deepEqual(read('coffee 45 fnb', []), ['Coffee', 45, undefined]);
  assert.deepEqual(read('coffee 45 fnb', [{ id: 'a', name: 'FNB Cheque', kind: 'bank' }, { id: 'e', name: 'FNB Premier', kind: 'bank' }])[2], undefined, 'which of the two?');
  assert.deepEqual(read('coffee 45 fnb', [{ id: 'a', name: 'FNB Cheque', kind: 'bank' }, { id: 'e', name: 'FNB Savings', kind: 'savings' }])[2], 'a', 'nobody buys coffee from savings');
});

test('custom categories win over built-in words', () => {
  const custom = [{ name: 'pets' }, { name: 'coffee' }];
  assert.equal(parse('pets 300', custom)[0].category, 'pets');
  assert.equal(parse('coffee 45', custom)[0].category, 'coffee');
});

test('unknown things are left uncategorised rather than guessed', () => {
  assert.equal(parse('flurbo 300')[0].category, null);
  assert.equal(parse('flurbo 300')[0].merchant, 'Flurbo');
});

test('extractAmount ignores absurd and zero values', () => {
  assert.equal(extractAmount('call 0821234567'), null);
  assert.equal(extractAmount('free 0'), null);
});

test('questions are recognised with or without a question mark', () => {
  assert.ok(looksLikeQuestion('how much did I spend'));
  assert.ok(looksLikeQuestion('groceries this month?'));
  assert.ok(!looksLikeQuestion('coffee 45'));
});

test('category names, labels and plurals match', () => {
  assert.equal(matchCategory('eating out', [], { exact: true }), 'dining');
  assert.equal(matchCategory('Fuel', [], { exact: true }), 'gas');
  assert.equal(matchCategory('takeaway', [], { exact: true }), 'dining');
  assert.equal(matchCategory('nonsense', [], { exact: true }), null);
  const own = [{ name: 'kids' }, { name: 'food' }];
  assert.deepEqual(['kids party', 'party', 'cat food', 'food for the braai'].map(text => matchCategory(text, own)), ['kids', 'entertainment', 'pets', 'food']);
});

test('first due date of a recurring bill', () => {
  assert.equal(firstDueDate({ frequency: 'monthly', day: 15 }, TODAY), '2027-01-15');
  assert.equal(firstDueDate({ frequency: 'monthly', day: 28 }, TODAY), '2026-12-28');
  assert.equal(firstDueDate({ frequency: 'monthly', day: null }, TODAY), null); // nothing said about it
  assert.equal(firstDueDate({ frequency: 'weekly', weekday: 'friday' }, TODAY), '2027-01-01');
});

test('bills keep the date they are first due', () => {
  const due = text => {
    const [entry] = parseQuickAdd(text, { today: TODAY });
    return [entry.merchant, entry.amount, entry.recurring.frequency, firstDueDate(entry.recurring, TODAY)];
  };
  assert.deepEqual(due('car licence 800 yearly on 3 march'), ['Car Licence', 800, 'yearly', '2027-03-03']);
  assert.deepEqual(due('gym 500 monthly starting 1 feb'), ['Gym', 500, 'monthly', '2027-02-01']);
  assert.deepEqual(due('school fees 4500 every month from january'), ['School Fees', 4500, 'monthly', '2027-01-01']);
  assert.deepEqual(due('tv licence 265 every june'), ['Tv Licence', 265, 'yearly', '2027-06-01']);
  assert.deepEqual(due('mom birthday 500 every 14 june'), ['Mom Birthday', 500, 'yearly', '2027-06-14']);
  assert.deepEqual(due('phone 599 monthly due the 28th'), ['Phone', 599, 'monthly', '2026-12-28']);
  assert.deepEqual(due('cleaner 350 every friday starting 8 jan'), ['Cleaner', 350, 'weekly', '2027-01-08']);
  assert.deepEqual(due('insurance 1200 monthly from Discovery'), ['Discovery', 1200, 'monthly', null]);
});

test('a phone, meter or account number is a note, and never the amount or a part of the name', () => {
  const read = text => parse(text)?.map(e => [e.merchant, e.amount, e.note]);
  const cases = {
    'airtime 50 mtn 0821234567': ['MTN', 50, '0821234567'],
    'airtime 50 for 0821234567': ['Airtime', 50, '0821234567'],
    '0821234567 airtime 50': ['Airtime', 50, '0821234567'],
    'airtime 50 082 123 4567': ['Airtime', 50, '082 123 4567'],
    'airtime 50 +27 82 123 4567': ['Airtime', 50, '+27 82 123 4567'],
    'airtime 50 to 27821234567 yesterday': ['Airtime', 50, '27821234567'],
    'lunch with sam (0821234567) 200': ['Lunch with Sam', 200, '0821234567'],
    'electricity 200 meter 04123456789': ['Electricity', 200, 'meter 04123456789'],
    'electricity 200 token 1234 5678 9012 3456 7890': ['Electricity', 200, 'token 1234 5678 9012 3456 7890'],
    'electricity 200, token: 12345678901234567890': ['Electricity', 200, 'token 12345678901234567890'],
    'paid plumber 850 to account 62001234567': ['Plumber', 850, 'account 62001234567'],
    'eft 850 plumber fnb 62001234567 branch 250655': ['Plumber', 850, 'fnb 62001234567, branch 250655'],
    'sent 500 to 0821234567': [null, 500, '0821234567'],
    // These are no such numbers.
    'water meter 12500': ['Water Meter', 12500, null],
    'car 1200500.50': ['Car', 1200500.5, null],
    'petrol 600 12/12/2026': ['Petrol', 600, null],
  };
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(read(text), [expected], text);
  assert.deepEqual(read('airtime 50 0821234567, airtime 30 0837654321'), [['Airtime', 50, '0821234567'], ['Airtime', 30, '0837654321']]);
  for (const text of ['0821234567', 'call sam 0821234567', 'my number is 0821234567']) assert.equal(read(text), undefined, text);
  const [bill] = parse('rent 8500 to account 62001234567 monthly');
  assert.deepEqual([bill.merchant, bill.amount, bill.note, bill.recurring.frequency], ['Rent', 8500, null, 'monthly'], 'the note of a bill is a part of its name');
});

test('an emoji says what it was when no word does', () => {
  const read = text => parse(text).map(e => [e.merchant, e.amount, e.category]);
  const cases = {
    '☕ 45': [['Coffee', 45, 'dining']], '45 ☕️': [['Coffee', 45, 'dining']], '⛽ 600': [['Petrol', 600, 'gas']], '🍔🍟 95': [['Burger', 95, 'dining']],
    '🛒 850': [['Groceries', 850, 'groceries']], '💇🏽‍♀️ 250': [['Haircut', 250, 'personal']], '✈️ 2500': [['Flight', 2500, 'travel']],
    '☕ 45, 🍕 120': [['Coffee', 45, 'dining'], ['Pizza', 120, 'dining']], 'lunch 120, ☕ 45': [['Lunch', 120, 'dining'], ['Coffee', 45, 'dining']],
    'lunch 🍔 120': [['Lunch', 120, 'dining']], '☕ 45 at spar': [['Spar', 45, 'groceries']], '😀 45': [[null, 45, null]], '👍 45': [[null, 45, null]],
  };
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(read(text), expected, text);
  const custom = [{ name: 'car', label: 'Car', emoji: '🚗' }];
  assert.equal(parse('🚗 600', custom)[0].merchant, 'Car', 'the emoji of a category of their own');
});

test('a surprise is not for the others to see', () => {
  const read = text => parse(text).map(e => [e.merchant, Boolean(e.isPrivate)]);
  const hidden = {
    'ring 9000 surprise for naledi': 'Ring', 'ring 9000 its a surprise': 'Ring', "ring 9000, it's a surprise for my wife": 'Ring', 'ring 9000 as a surprise': 'Ring', 'surprise gift 350': 'Gift',
    'surprise party 3000': 'Surprise Party', 'surprise for naledi 500': 'Surprise for Naledi', 'ring for naledi surprise 9000': 'Ring for Naledi Surprise',
  };
  for (const [text, name] of Object.entries(hidden)) assert.deepEqual(read(text), [[name, true]], text);
  for (const text of ['kinder surprise 25', '25 kinder surprise']) assert.deepEqual(read(text), [['Kinder Surprise', false]], text);
});
