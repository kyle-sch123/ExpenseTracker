import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickAdd, extractAmount, looksLikeQuestion, matchCategory, firstDueDate } from '../src/bot/quickAdd.js';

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
  ['flight 1800 on 28 dec', { amount: 1800, date: '2025-12-28' }],
  ['flight 1800 2026-11-03', { amount: 1800, date: '2026-11-03' }],
  ['flight 1800 03/11/2026', { amount: 1800, date: '2026-11-03' }],
  ['rent 8500 on the 1st', { amount: 8500, date: '2026-12-01' }],
  ['bread 22 3 days ago', { amount: 22, date: '2026-12-23', category: 'groceries' }],
  ['beers 160 last night', { amount: 160, date: '2026-12-25', category: 'dining' }],

  // Payment methods
  ['coffee 45 card', { amount: 45, paymentMethod: 'Card', merchant: 'Coffee' }],
  ['coffee 45 cash', { amount: 45, paymentMethod: 'Cash' }],
  ['cash 45 coffee', { amount: 45, paymentMethod: 'Cash', merchant: 'Coffee' }],
  ['paid 300 for dinner with my credit card', { amount: 300, paymentMethod: 'Card', category: 'dining' }],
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
];

for (const [message, expected] of PHRASES) {
  test(`parses "${message.replace(/\n/g, ' ⏎ ')}"`, () => {
    const entries = parse(message);
    assert.ok(entries, 'expected the message to be recognised');
    const want = Array.isArray(expected) ? expected : [expected];
    assert.equal(entries.length, want.length, `entries: ${JSON.stringify(entries)}`);
    want.forEach((fields, i) => {
      for (const [key, value] of Object.entries(fields)) {
        assert.deepEqual(entries[i][key], value, `${key} in ${JSON.stringify(entries[i])}`);
      }
    });
  });
}

const NOT_EXPENSES = [
  'hello', 'thanks!', 'help', 'summary', 'how much did I spend in december?', 'what did I spend on 12 december',
  'how much on coffee in 2026', 'can I afford shoes for 500?', 'show me groceries over 200', 'what is my biggest expense',
  'happy new year 🎉', '', '   ', 'where did my 5000 go?',
];
for (const message of NOT_EXPENSES) {
  test(`does not log "${message}"`, () => assert.equal(parse(message), null));
}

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
