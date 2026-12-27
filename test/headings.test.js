// A list with something above it: "groceries / bread 20 / milk 35", "bills: rent 8500, netflix 199",
// and several things to take away in one message. What is saved is compared as a whole.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';
import { stored } from './helpers/stored.js';

const app = await startApp();
const { addDays, todayIn } = await import('../src/utils/dates.js');

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const talk = (...lines) => app.talk(user, lines);
const today = todayIn('Africa/Johannesburg');
/** Sends each message to somebody new, and compares what is stored afterwards. */
async function each(list) {
  for (const [message, ...expected] of list) {
    await newUser();
    await app.say(user, message);
    assert.deepEqual(await stored(app.prisma, today), expected, message);
    assert.equal(app.state.aiRequests.length, 0, `${message} went to the AI`);
  }
}

test('a shop, a meal or groceries above a list are one purchase with its lines', async () => {
  await each([
    ['groceries\nbread 20\nmilk 35', 'Groceries 55 groceries'],
    ['checkers: milk 35, bread 20', 'Checkers 55 groceries'],
    ['PICK N PAY: milk 30, bread 20', 'Pick n Pay 50 groceries'],
    ['lunch 205 (burger 120, coke 85)', 'Lunch 205 dining'],
  ]);
  await app.say(user, 'checkers\nmilk 35\nbread 20');
  const { entries: [{ id }] } = (await app.api(user, 'GET', '/receipts?limit=5')).data;
  assert.deepEqual((await app.api(user, 'GET', `/receipts/${id}`)).data.items.map(i => [i.description ?? i.name, i.total ?? i.amount ?? i.price]), [['Milk', 35], ['Bread', 20]]);
});

test('a purpose above a list goes with each purchase, a way of paying and a day too', async () => {
  const yesterday = addDays(today, -1);
  await each([
    ['weekend\npetrol 800\nhotel 2200', 'Petrol 800 gas "Weekend"', 'Hotel 2200 travel "Weekend"'],
    ['holiday spending\nhotel 2200\nice cream 60', 'Hotel 2200 travel "Holiday"', 'Ice Cream 60 dining "Holiday"'],
    ['in durban: hotel 2200, ice cream 60', 'Hotel 2200 travel "Durban"', 'Ice Cream 60 dining "Durban"'],
    ['kids: school 2000, clothes 500', 'School 2000 education "Kids"', 'Clothes 500 shopping "Kids"'],
    ['cash\ncoffee 45\nlunch 120', 'Coffee 45 dining Cash', 'Lunch 120 dining Cash'],
    ['work\nlunch 120\ntaxi 50', 'Lunch 120 dining for work', 'Taxi 50 transport for work'],
    ['business expenses: lunch 120, taxi 80', 'Lunch 120 dining for work', 'Taxi 80 transport for work'],
    ['today\ncoffee 45\nlunch 120', 'Coffee 45 dining', 'Lunch 120 dining'],
    ['yesterday\ncoffee 45\nlunch 120', `Coffee 45 dining ${yesterday}`, `Lunch 120 dining ${yesterday}`],
    ['expenses\ncoffee 45\nlunch 120', 'Coffee 45 dining', 'Lunch 120 dining'],
    ['i spent on: coffee 45, lunch 120', 'Coffee 45 dining', 'Lunch 120 dining'],
    ['my expenses are coffee 45 and lunch 120', 'Coffee 45 dining', 'Lunch 120 dining'],
    ["today's expenses are coffee 45, lunch 120", 'Coffee 45 dining', 'Lunch 120 dining'],
    ['45\ncoffee\n120\nlunch', 'Coffee 45 dining', 'Lunch 120 dining'],
  ]);
});

test('each day above a part of the list is about what is below it, also with its date', async () => {
  const [first, second] = [addDays(today, -3), addDays(today, -2)];
  const name = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }).toLowerCase();
  await each([
    [`${name(first)}\ncoffee 45\nlent sam 200\n${name(second)}\npetrol 600`, `Coffee 45 dining ${first}`, `Petrol 600 gas ${second}`, 'Sam 200 open'],
    [`${name(first)} ${Number(first.slice(8))}/${Number(first.slice(5, 7))}\ncoffee 45\nlunch 120`, `Coffee 45 dining ${first}`, `Lunch 120 dining ${first}`],
  ]);
});

test('goals, budgets, bills, income and debts can be a list too', async () => {
  await each([
    ['goals holiday 500, shoes 800', 'goal Holiday 500', 'goal Shoes 800'],
    ['my goals are holiday 10000 and car 50000', 'goal Holiday 10000', 'goal Car 50000'],
    ['goal holiday 10000\ncar 50000', 'goal Holiday 10000', 'goal Car 50000'],
    ['budgets:\ngroceries 3,000\npetrol R2 000\ndining 1.5k', 'budget groceries 3000', 'budget gas 2000', 'budget dining 1500'],
    ['budget groceries 3000\npetrol 1500', 'budget groceries 3000', 'budget gas 1500'],
    ['budget groceries 3000\ncoffee 45', 'Coffee 45 dining', 'budget groceries 3000'],
    ['my budgets are groceries 3000 and petrol 2000', 'budget groceries 3000', 'budget gas 2000'],
    ['goal holiday 10000\nbudget groceries 3000\ncoffee 45', 'Coffee 45 dining', 'budget groceries 3000', 'goal Holiday 10000'],
    ['my debit orders are netflix 199, gym 499', 'bill Netflix 199 monthly', 'bill Gym 499 monthly'],
    ['monthly bills:\nrent 8500\nnetflix 199', 'bill Rent 8500 monthly', 'bill Netflix 199 monthly'],
    ['weekly bills:\ngardener 350\npool 200 monthly', 'bill Gardener 350 weekly', 'bill Pool 200 monthly'],
    ['yearly subscriptions: disney 1200, licence 650', 'bill Disney+ 1200 yearly', 'bill Licence 650 yearly'],
    ['goals:\nholiday 10000\nbudget groceries 3000', 'budget groceries 3000', 'goal Holiday 10000'], // it says itself what it is
    ['bills:\nrent 8500 due 1st\nwater and lights 1200 due 5th\ninsurance 850 25th', 'bill Rent 8500 monthly', 'bill Water and Lights 1200 monthly', 'bill Insurance 850 monthly'],
    ['paid:\nrent 8500\nnetflix 199', 'Rent 8500 home', 'Netflix 199 subscriptions'],
    ['people who owe me: sam 200, lerato 300', 'Sam 200 open', 'Lerato 300 open'],
    ['lent sam 200, lent lerato 300', 'Sam 200 open', 'Lerato 300 open'],
    ['trip\noffice to sandton 45km', 'trip 45 sandton'],
    ['refund\nshoes 900', 'Shoes -900 shopping'],
    ['split\ndinner 640', 'Dinner 640 dining'],
    ['limits: groceries 3000, petrol 1500', 'budget groceries 3000', 'budget gas 1500'],
    // What differs from month to month is a limit, and what is always the same a bill. Two of one category share a limit.
    ['monthly: rent 8500, groceries 4000', 'bill Rent 8500 monthly', 'budget groceries 4000'],
    ['monthly: tithe 2500, uber 800, taxi R300, engen 1500, food 2k, checkers 1500', 'bill Tithe 2500 monthly', 'budget transport 1100', 'budget gas 1500', 'budget groceries 3500'],
  ]);
});

test('a budget, a goal or a bill among purchases, in any order', async () => {
  await each([
    ['coffee 45, budget groceries 3000', 'Coffee 45 dining', 'budget groceries 3000'],
    ['budget groceries 3000, coffee 45', 'Coffee 45 dining', 'budget groceries 3000'],
    ['coffee 45 and budget groceries 3000 and goal holiday 10000', 'Coffee 45 dining', 'budget groceries 3000', 'goal Holiday 10000'],
    ['petrol 600. goal holiday 10000', 'Petrol 600 gas', 'goal Holiday 10000'],
    ['coffee 45, bill netflix 199 monthly', 'Coffee 45 dining', 'bill Netflix 199 monthly'],
    ['budget groceries 3000, sam owes me 200', 'budget groceries 3000', 'Sam 200 open'],
    // These belong to the budget.
    ['budget groceries 3000, petrol 1500', 'budget groceries 3000', 'budget gas 1500'],
    ['budget groceries 3000 and eating out 500', 'budget groceries 3000', 'budget dining 500'],
    ['budget water and lights 1200', 'budget utilities 1200'],
    ['budget groceries 3000, eating out 80', 'budget groceries 3000', 'budget dining 80'],
    ['budget groceries 3000 and water and lights 1200 and petrol 1500', 'budget groceries 3000', 'budget utilities 1200', 'budget gas 1500'],
    // And this was paid.
    ['budget groceries 3000, kfc 120', 'KFC 120 dining', 'budget groceries 3000'],
    ['shoes 900 and my shoe budget is 1500', 'Shoes 900 shopping', 'budget shopping 1500'],
    ['woolies 650 & my savings goal is 20000 for a deposit', 'Woolworths 650 groceries', 'goal Deposit 20000'],
    ['my limit for petrol is 1500, coffee 45', 'Coffee 45 dining', 'budget gas 1500'],
    ['my limits are groceries 3000 and petrol 1500, coffee 45', 'Coffee 45 dining', 'budget groceries 3000', 'budget gas 1500'],
    ['i want to limit eating out to 800, coffee 45', 'Coffee 45 dining', 'budget dining 800'],
    ['coffee 45, i want to spend less than 800 on eating out', 'Coffee 45 dining', 'budget dining 800'],
    ['i want to spend 3000 on groceries and 1500 on petrol', 'budget groceries 3000', 'budget gas 1500'],
    ['my goal is 10000 for a holiday, petrol 600, coffee 45', 'Petrol 600 gas', 'Coffee 45 dining', 'goal Holiday 10000'],
    ['my goal is 10000 for a holiday and 50000 for a car', 'goal Holiday 10000', 'goal Car 50000'],
    ['coffee 45 and my holiday goal is 10000', 'Coffee 45 dining', 'goal Holiday 10000'],
    ['bill at nandos 450, coffee 45', 'Nando\'s 450 dining "bill"', 'Coffee 45 dining'],
  ]);
  await newUser();
  await talk(['budget rent and rates 9000', 'can be *Home* or *Utilities*'], ['[🏠 Home]', 'Budget set']);
  assert.deepEqual(await stored(app.prisma, today), ['budget home 9000']);
  // What was bought before it counts, and is told once.
  for (const limit of ['budget water 500', 'my water budget is 500', 'my limit for water is 500', 'limit water to 500']) {
    await newUser();
    const [{ text }] = await app.say(user, `water bill 450, ${limit}`);
    assert.match(text, /R 450\.00[\s\S]*Budget set[\s\S]*90% of R 500 used/, limit);
    assert.equal(text.match(/% of/g).length, 1);
  }
});

test('a limit or a goal is never an expense, also when the AI cannot be reached', async () => {
  for (const message of ['petrol 600, limits: groceries 3000, petrol 1500', 'coffee 45, max 1500 for petrol', 'my step goal is 10000']) {
    await newUser();
    await talk([message, 'I saved nothing']);
    assert.deepEqual(await stored(app.prisma, today), [], message);
  }
  await newUser();
  await talk(['coffee 45, my step goal is 10000', "I didn't get *my step goal is 10000*. Please send that by itself.", '*Coffee*: *R 45.00*']);
  assert.deepEqual(await stored(app.prisma, today), ['Coffee 45 dining']);
  await newUser();
  await talk(['coffee 45, my card limit is 20000', '*Coffee*: *R 45.00*', 'how much do you owe on your credit card'], ['3500', '*Credit card*', 'R 20,000']);
  await each([
    ['nike air max 2400', 'Nike 2400 shopping "air max"'],
    ['limited edition shoes 900', 'Limited Edition Shoes 900 shopping'],
    ['lunch for max 200, coffee 45', 'Lunch for Max 200 dining', 'Coffee 45 dining'],
  ]);
});

test('a budget for one shop can be for all of its category', async () => {
  await talk(['budget uber 800', '*Uber* is part of *Transport*', '*R 800 a month* for all of Transport'], ['yes', 'Budget set', '*Transport*']);
  assert.deepEqual(await stored(app.prisma, today), ['budget transport 800']);
  await talk(['my budget for checkers is 3000', '*Checkers* is part of *Groceries*'], ['no', 'OK']);
  assert.deepEqual(await stored(app.prisma, today), ['budget transport 800']);
  await talk(['budget groceries 3000, uber 900', '*uber* is part of *Transport*']);
  assert.deepEqual(await stored(app.prisma, today), ['budget transport 800']);
});

test('a budget for something without a category is asked about, and none of the list is set', async () => {
  await talk(['budgets\nfood 3000\nkids 500\npetrol 2000', /I set none of these yet:\n• \*food\* can be \*Groceries\* or \*Eating out\*\.\n• There is no category called \*kids\*/]);
  assert.deepEqual(await stored(app.prisma, today), []);
});

test('"bills:" with a list can be what was paid, or what comes back every month', async () => {
  const list = 'bills\nrent 8500\nnetflix 199';
  const question = ['Did you pay these, or do they come back every month?', '• Rent 8500', '• Netflix 199'];
  const paid = ['Rent 8500 home', 'Netflix 199 subscriptions'];
  const monthly = ['bill Rent 8500 monthly', 'bill Netflix 199 monthly'];
  for (const [answer, expected] of [['[Every month]', monthly], ['every month', monthly], ['[I paid them]', paid], ['paid', paid], ['no', []]]) {
    await newUser();
    await talk([list, ...question], [answer, '']);
    assert.deepEqual(await stored(app.prisma, today), expected, answer);
  }
});

test('a rhythm or a day at the end is for the whole list', async () => {
  const [RENT, GYM, NETFLIX] = ['bill Rent 8500 monthly', 'bill Gym 450 monthly', 'bill Netflix 199 monthly'];
  await each([
    ['bills: rent 8500, gym 450 and netflix 199 a month', RENT, GYM, NETFLIX], ['bills: rent 8500, gym 450, all on the 1st', RENT, GYM], ['debit orders: gym 450, netflix 199 on the 5th', GYM, NETFLIX],
    ['bill rent 8500, gym 450', RENT, GYM], ['bill gym 450 monthly, coffee 45', 'Coffee 45 dining', GYM],
  ]);
  await newUser();
  await talk(['bills: rent 8500, gym 450 and netflix 199 a month on the 1st', /^🔁 \*Rent\*: R 8,500\.00 monthly\n🔁 \*Gym\*: R 450\.00 monthly\n🔁 \*Netflix\*: R 199\.00 monthly\nNext due: [^\n]*\b1 [A-Z]/]);
  await newUser();
  await talk(['bill rent 8500 monthly on the 1st and netflix 199 monthly on the 5th', /\*Rent\*: R 8,500\.00 monthly\nNext due: [^\n]*\b1 [A-Z]/, /\*Netflix\*: R 199\.00 monthly\nNext due: [^\n]*\b5 [A-Z]/]);
});

test('the day of a bill can come in the next message', async () => {
  const due = async () => (await app.prisma.recurring.findMany({ orderBy: { createdAt: 'asc' } })).map(b => b.anchorDay);
  await talk(['bill rent 8500 monthly'], ['its due on the 1st', /\*Rent\*[^\n]*\n?[^\n]*\b1 [A-Z]/]);
  assert.deepEqual(await due(), [1]);
  await talk(['bill gym 450 monthly'], ['rent on the 3rd, gym on the 5th', '*Rent*', '*Gym*']);
  assert.deepEqual(await due(), [3, 5]);
  // A day that has passed is one to look at.
  const next = async () => (await app.prisma.recurring.findMany({ orderBy: { createdAt: 'asc' } })).map(b => b.nextDue);
  const before = await next();
  await talk(['bill netflix 199 monthly'], ['yesterday', '📊 *Yesterday*']);
  assert.deepEqual((await next()).slice(0, 2), before);
  assert.equal((await stored(app.prisma, today)).length, 3);
  // Without those bills it is unknown what they mean.
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' });
  await talk(['rent on the 3rd, gym on the 5th', "I didn't get that"]);
});

test('one question asks when several things must be paid', async () => {
  await talk(['must pay\nrent 8500\nplumber 900\ngardener 300', 'When must *Rent*, *Plumber* and *Gardener* be paid?'], ['friday', '*Rent*', '*Plumber*', '*Gardener*']);
  assert.deepEqual(await stored(app.prisma, today), ['bill Rent 8500 once', 'bill Plumber 900 once', 'bill Gardener 300 once']);
  await talk(['undo', 'Rent is no longer tracked', 'Gardener is no longer tracked']);
  assert.deepEqual(await stored(app.prisma, today), []);
  await newUser();
  await talk(['must pay\nrent 8500\nplumber 900 on friday', 'When must *Rent* be paid?', '*Plumber*: R 900.00 once']);
  await newUser();
  await talk(['must pay\nrent 8500\nplumber 900', 'When must *Rent* and *Plumber*'], ['coffee 45', '✅ *Coffee*']);
  assert.deepEqual(await stored(app.prisma, today), ['Coffee 45 dining'], 'it can be left open');
});

test('several expenses are deleted by their names, after a question', async () => {
  for (const words of ['delete coffee and lunch', 'delete coffee, lunch', 'delete coffee 45 and lunch 120', 'delete\ncoffee 45\nlunch 120', 'delete the coffee and the lunch']) {
    await newUser();
    await talk(['coffee 45', '✅'], ['petrol 600', '✅'], ['lunch 120', '✅'], [words, 'Remove these 2?', '*Coffee*: R 45.00', '*Lunch*: R 120.00'], ['[Remove both]', 'Removed 2 entries, R 165.00 in total']);
    assert.deepEqual(await stored(app.prisma, today), ['Petrol 600 gas'], words);
    await talk(['undo', 'Back again', 'R 165.00 in total']);
    assert.equal((await stored(app.prisma, today)).length, 3, `undo ${words}`);
  }
});

test('names with "and" in them, names that are not there, and a slip that was divided', async () => {
  await talk(['water and lights 1200', '✅'], ['coffee 45', '✅'], ['delete water and lights', 'Delete this one?', '*Water and Lights*'], ['delete water and lights and coffee', 'Remove these 2?', '*Water and Lights*', '*Coffee*']);
  await newUser();
  await talk(['coffee 45', '✅'], ['delete:\n- coffee\n- sushi', 'Delete this one?', '*Coffee*', "I can't find *sushi*"], ['delete sushi and wine', "can't find", 'sushi and wine']);
  await newUser();
  await talk(['checkers 350', '✅'], ['divide it: groceries 200, pets 150', '➗'], ['coffee 45', '✅'], ['delete checkers and coffee', 'Remove these 2?', '*Checkers*: R 350.00'], ['[Remove both]', 'R 395.00 in total']);
  assert.deepEqual(await stored(app.prisma, today), [], 'with all of its parts');
  await newUser();
  await talk(['coffee 45', '✅'], ['bill netflix 199 on the 5th', '🔁'], ['delete coffee and netflix', 'Delete this one?', '*Coffee*', 'Netflix is a bill: *stop netflix*']);
});

test('what somebody else at home logged stays, and the answer says so', async () => {
  const home = await app.prisma.household.create({ data: { name: 'Home', inviteCode: 'HEADING1', ownerId: user.id } });
  await app.prisma.user.update({ where: { id: user.id }, data: { householdId: home.id } });
  const naledi = await app.user({ name: 'Naledi Dube', householdId: home.id });
  await app.say(user, 'coffee 45');
  await app.talk(naledi, [['lunch 120', '✅'], ['delete coffee and lunch', 'Delete this one?', '*Lunch*', 'Thabo Nkosi logged this one', '*Coffee*'], ['[Delete]', 'Removed']]);
  assert.deepEqual(await stored(app.prisma, today), ['Coffee 45 dining']);
});

test('two bills stop at once, and undo brings both back', async () => {
  for (const words of ['cancel netflix and gym', 'stop netflix, gym', 'delete netflix and gym']) {
    await newUser();
    await talk(['bill netflix 199 on the 5th', '🔁'], ['bill gym 499 on the 1st', '🔁'], [words, 'Stopped tracking Netflix', 'Stopped tracking Gym']);
    assert.deepEqual(await stored(app.prisma, today), [], words);
    await talk(['undo', 'Netflix is back', 'Gym is back']);
    assert.equal((await stored(app.prisma, today)).length, 2, `undo ${words}`);
  }
});

test('numbers with a unit, a sum that is worked out, and what one of them cost', async () => {
  await each([
    ['coffee=45', 'Coffee 45 dining'],
    ['petrol = 600, lunch = 85', 'Petrol 600 gas', 'Lunch 85 dining'],
    ['electricity 65 units 200', 'Electricity 200 utilities "65 units"'],
    ['electricity 200 = 65 units', 'Electricity 200 utilities "65 units"'], ['petrol 650, 32.5 litres', 'Petrol 650 gas "32.5 litres"'], ['petrol 650 for 30l', 'Petrol 650 gas "30l"'], ['prepaid electricity: 200, 78.4 kWh', 'Prepaid Electricity 200 utilities "78.4 kWh"'], ['coke 2l 32', 'Coke 2l 32 dining'],
    ['total 685: petrol 600, lunch 85', 'Petrol 600 gas', 'Lunch 85 dining'],
    ['200 for 2 tickets at 100 each', '2 Tickets 200 entertainment "2 x 100"'],
    ['tickets 200 for 2 at 100 each', 'Tickets 200 entertainment "2 x 100"'],
    ['3 shirts at 150 each = 450', '3 Shirts 450 shopping "3 x 150"'],
    ['450 case of beer', 'Case of Beer 450 dining'],
    ['450 day trip', 'Day Trip 450 travel'],
    ['45 m&ms', 'M&ms 45 other'],
  ]);
});

test('a shop is never a person, and what has "card" or "tap" in its name was not paid with it', async () => {
  await each([
    ['pick n pay 450', 'Pick n Pay 450 groceries'],
    ['coffee 45, Pick n Pay 450', 'Coffee 45 dining', 'Pick n Pay 450 groceries'],
    ["pick 'n pay 450", 'Pick n Pay 450 groceries'],
    ['450 at tsogo sun', 'Tsogo Sun 450 travel'],
    ['450 at 1st for women', '1st for Women 450 insurance'],
    ['450 grand west', 'GrandWest 450 entertainment'],
    ['450 milky lane', 'Milky Lane 450 dining'],
    ['save rite 450', 'Saverite 450 groceries'],
    ['typo 450', 'Typo 450 shopping'],
    ['fnb connect 450 card', 'FNB Connect 450 airtime Card'],
    ['45 sim card', 'Sim Card 45 airtime'],
    ['45 sim card cash', 'Sim Card 45 airtime Cash'],
    ['450 hard drive', 'Hard Drive 450 shopping'],
    ['450 new tap', 'New Tap 450 other'],
    ['450 airport transfer', 'Airport Transfer 450 travel'],
    ['450 schengen visa', 'Schengen Visa 450 travel'],
    ['gift card 450', 'Gift Card 450 gifts'],
    ['takealot 450 voucher', 'Takealot 450 shopping Voucher'],
    ['450 credit card payment', 'Credit Card Payment 450 fees'],
    ['450 taxi one way', 'Taxi One Way 450 transport'],
    ['day care 450 yesterday', `Day Care 450 education ${addDays(today, -1)}`],
    ['moving costs 4500', 'Moving Costs 4500 home'],
    ['service fee 45', 'Service Fee 45 fees'],
    ['payday loan 450', 'Payday Loan 450 fees'],
    ['bank charged me 45', 'Bank Charges 45 fees'],
    ['tablet for the kids 1500', 'Tablet for the Kids 1500 shopping'],
  ]);
  await talk(['coffee 45', '✅'], ['typo 54', 'Updated', 'R 54.00']);
});

test('what somebody usually spends is no expense and no bill: it can become a limit', async () => {
  await talk(['my expenses are around 5000 a month', 'I saved nothing', '*R 5,000 a month* your limit for everything together'], ['[Yes, set it]', 'Budget set']);
  assert.deepEqual(await stored(app.prisma, today), ['budget total 5000']);
  await newUser();
  await talk(['we spend about 1200 a week on food', 'your limit for *Groceries*'], ['yes', 'Budget set', 'I turned R 1,200 a week into this']);
  assert.deepEqual(await stored(app.prisma, today), ['budget groceries 5200']);
  await newUser();
  await talk(['petrol is about 2000 a month', 'your limit for *Fuel*'], ["it's a monthly bill", '*Petrol*: R 2,000.00 monthly']);
  assert.deepEqual(await stored(app.prisma, today), ['bill Petrol 2000 monthly']);
  await newUser();
  await talk(['i usually spend 3000 on groceries a month', 'your limit for *Groceries*'], ['no', 'left it as it is']);
  assert.deepEqual(await stored(app.prisma, today), []);
  await each([
    ['my gym costs 450 a month', 'bill Gym 450 monthly'],
    ['netflix is 199 a month', 'bill Netflix 199 monthly'],
    ['i want to spend 3000 a month on groceries', 'budget groceries 3000'],
  ]);
  await newUser();
  await talk(['netflix 199', '✅'], ['it is 199 a month', '*Netflix* is now a bill'], ['i want to spend less on takeaways', 'budget eating out 1000']);
});
