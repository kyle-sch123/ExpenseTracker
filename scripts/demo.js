// Runs the whole app with sample data and pretend services (no keys needed):
//
//   npm run demo      then open the address it prints
//
// Uses the same local test database as the tests and empties it first.

import { pathToFileURL } from 'node:url';

const databaseUrl = process.env.TEST_DATABASE_URL || 'postgresql://tracker:tracker@localhost:5432/tracker_demo_test';
if (!/^postgres(?:ql)?:\/\/[^@]*@(?:localhost|127\.0\.0\.1)[:/].*test/i.test(databaseUrl)) {
  console.error('The demo only runs on a local database with "test" in its name.');
  process.exit(1);
}
process.env.DATABASE_URL = databaseUrl;

export const TOKEN = 'demo';

/** A drawn till slip, so the demo has something to show. */
function drawSlip({ merchant, date, items, total }) {
  const text = value => String(value).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const row = (y, left, right, bold) => `<g font-size="17"${bold ? ' font-weight="700"' : ''}><text x="30" y="${y}">${text(left)}</text><text x="370" y="${y}" text-anchor="end">${text(right)}</text></g>`;
  const lines = items.map((item, i) => row(200 + i * 34, item.name, item.price.toFixed(2)));
  const bottom = 200 + items.length * 34;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 ${bottom + 150}" width="400" height="${bottom + 150}" font-family="monospace" fill="#222"><rect width="400" height="${bottom + 150}" fill="#fbfaf6"/><text x="200" y="60" text-anchor="middle" font-size="26" font-weight="700">${text(merchant)}</text><text x="200" y="92" text-anchor="middle" font-size="15">TAX INVOICE</text><text x="200" y="118" text-anchor="middle" font-size="15">${text(date)}  14:05</text><path d="M30 150H370" stroke="#222" stroke-dasharray="6 5"/>${lines.join('')}<path d="M30 ${bottom}H370" stroke="#222" stroke-dasharray="6 5"/>${row(bottom + 40, 'TOTAL', `R ${total.toFixed(2)}`, true)}<text x="200" y="${bottom + 100}" text-anchor="middle" font-size="15">Thank you</text></svg>`);
}

/** What the pretend AI sees on every slip and statement uploaded in the demo. */
function answerAi(request) {
  const today = new Date().toISOString().slice(0, 10);
  if (request.generationConfig.responseJsonSchema.properties.transactions) {
    return { currency: 'ZAR', transactions: [
      { date: today, description: 'Checkers Sixty60', amount: 412.9, direction: 'out', category: 'groceries' },
      { date: today, description: 'Monthly account fee', amount: 119, direction: 'out', category: 'fees' },
      { date: today, description: 'Transfer from J Dlamini', amount: 500, direction: 'in', category: 'other-income' },
      { date: today, description: 'ATM cash withdrawal', amount: 400, direction: 'out', category: 'other' },
      { date: today, description: 'Transfer to savings', amount: 1500, direction: 'out', category: 'other' },
    ] };
  }
  const total = Math.round((90 + Math.random() * 400) * 100) / 100;
  return {
    document_type: 'receipt', readable: true, merchant: 'Food Lover\'s Market', merchant_address: null, vat_number: '4111222333', invoice_number: 'A-1021',
    date: today, time: '10:42', currency: 'ZAR', subtotal: null, vat: 12.4, tip: null, total, is_refund: false, payment_method: 'Card', category: 'groceries',
    items: [{ name: 'Birthday card', quantity: 1, unit_price: 39.99, total: 39.99, other_category: 'gifts' }, { name: 'Weekly shop', quantity: 1, unit_price: total - 39.99, total: Math.round((total - 39.99) * 100) / 100, other_category: 'none' }],
    warranty_months: null, return_days: null, unsure: [],
  };
}

/** Fill the database with half a year of believable spending. */
export async function seed(prisma, state) {
  const { addDays, addMonths, fromYmd, todayIn } = await import('../src/utils/dates.js');
  const { createHousehold, joinHousehold, findByCode } = await import('../src/services/household.js');
  const { createEntry } = await import('../src/services/expenses.js');
  const { addTransfer, createAccount } = await import('../src/services/accounts.js');
  const { divideEntry } = await import('../src/services/parts.js');
  const { createRecurring } = await import('../src/services/recurring.js');
  const { setBudget } = await import('../src/services/budgets.js');
  const { createGoal, contribute } = await import('../src/services/goals.js');
  const { addDebt } = await import('../src/services/debts.js');
  const { addTrip, recordOdometer } = await import('../src/services/trips.js');
  const { addCategory } = await import('../src/services/categories.js');
  const { learnRule } = await import('../src/services/rules.js');

  const today = todayIn();
  // The same numbers every time, so screenshots can be compared.
  let n = 7;
  const random = () => { n = (n * 16807) % 2147483647; return n / 2147483647; };
  const pick = list => list[Math.floor(random() * list.length)];
  const between = (a, b) => Math.round((a + random() * (b - a)) * 100) / 100;

  let user = await prisma.user.create({ data: { phone: '27820000001', name: 'Thandi', status: 'active', welcomed: true, dashboardToken: TOKEN, monthlyIncome: 38000, lastInboundAt: new Date() } });
  let partner = await prisma.user.create({ data: { phone: '27820000002', name: 'Sipho', status: 'active', welcomed: true, dashboardToken: 'demo-partner' } });
  const home = await createHousehold(user, 'Our home');
  await joinHousehold(partner, (await findByCode(home.inviteCode)).inviteCode);
  user = await prisma.user.findUnique({ where: { id: user.id } });
  partner = await prisma.user.findUnique({ where: { id: partner.id } });
  await addCategory(user.id, 'Kids', { emoji: '🧸' });

  // Accounts come first, so that every entry below finds its own. The balances were "said" ten days ago:
  // what is logged for the days since then has moved them.
  const bank = await createAccount(user, { name: 'FNB cheque', kind: 'bank', balance: 9800 });
  const cash = await createAccount(user, { name: 'Cash', kind: 'cash', balance: 1500 });
  const savings = await createAccount(user, { name: 'Savings pocket', kind: 'savings', balance: 42000 });
  const card = await createAccount(user, { name: 'Credit card', kind: 'card', balance: -6200, interest: 21.75, monthly: 900, creditLimit: 25000, statementDay: Number(addDays(today, -12).slice(8)), dueDay: Number(addDays(today, 3).slice(8)) });
  await createAccount(user, { name: 'Car loan', kind: 'loan', balance: -86400, interest: 11.75, monthly: 3150 });
  await prisma.account.updateMany({ where: { userId: user.id }, data: { balanceDay: fromYmd(addDays(todayIn(), -10)) } });

  const monthStart = `${today.slice(0, 7)}-01`;
  const bills = [
    ['Rent', 11500, 'home', 1, 'EFT'], ['City Power', 1350, 'utilities', 5, 'EFT'], ['Discovery', 2890, 'insurance', 1, 'Debit order'],
    ['Netflix', 199, 'subscriptions', 12, 'Card'], ['Spotify', 69.99, 'subscriptions', 18, 'Card'], ['Afrihost', 997, 'airtime', 25, 'Debit order'],
    ['Virgin Active', 859, 'personal', 28, 'Debit order'],
  ];
  for (const [merchant, amount, category, day, paymentMethod] of bills) {
    await createRecurring(user, { merchant, amount, category, paymentMethod, frequency: 'monthly', nextDue: addDays(addMonths(monthStart, -5), day - 1), anchorDay: day });
  }
  await createRecurring(user, { merchant: 'Pool service', amount: 850, category: 'home', paymentMethod: 'EFT', frequency: 'monthly', interval: 3, nextDue: addDays(today, 16) });
  await createRecurring(user, { merchant: 'School fees', amount: 4200, category: 'education', paymentMethod: 'EFT', frequency: 'monthly', nextDue: addDays(today, 2), remaining: 10 });
  await createRecurring(user, { merchant: 'Plumber', amount: 850, category: 'home', nextDue: addDays(today, 4), remaining: 1 });
  await createRecurring(user, { merchant: 'Dentist', amount: 950, category: 'health', nextDue: addDays(today, -6), remaining: 1 });
  await createRecurring(user, { type: 'income', merchant: 'Salary', amount: 38000, category: 'salary', nextDue: addDays(addMonths(monthStart, -5), 24), anchorDay: 25 });

  const everyday = [
    ['Checkers', 'groceries', 180, 1450], ['Woolworths', 'groceries', 120, 980], ['Pick n Pay', 'groceries', 90, 1100], ['Engen', 'gas', 450, 1100],
    ['Shell', 'gas', 400, 950], ["Nando's", 'dining', 110, 420], ['Vida e Caffè', 'dining', 38, 96], ['Uber Eats', 'dining', 120, 380],
    ['Uber', 'transport', 45, 210], ['Clicks', 'pharmacy', 60, 420], ['Dis-Chem', 'pharmacy', 80, 650], ['Takealot', 'shopping', 150, 1600],
    ['Mr Price', 'shopping', 120, 780], ['Builders', 'home', 90, 1300], ['Ster-Kinekor', 'entertainment', 110, 340], ['Kids party', 'kids', 150, 600],
  ];
  for (let day = addMonths(monthStart, -5); day <= today; day = addDays(day, 1)) {
    for (const [merchant, amount, category, dueDay, paymentMethod] of bills) {
      if (Number(day.slice(8)) === dueDay) {
        await createEntry(user, { amount: merchant === 'City Power' ? between(1050, 1600) : amount, merchant, category, paymentMethod, date: day }, { source: 'text', today: day });
      }
    }
    if (day.endsWith('-25')) await createEntry(user, { type: 'income', amount: 38000, merchant: 'Salary', category: 'salary', date: day }, { today: day });
    const count = Math.floor(random() * 3);
    for (let i = 0; i < count; i++) {
      const [merchant, category, low, high] = pick(everyday);
      const who = random() < 0.28 ? partner : user;
      if (who === partner && category === 'kids') continue;
      await createEntry(who, {
        amount: between(low, high), merchant, category, categoryIsExplicit: true, date: day, paymentMethod: pick(['Card', 'Card', 'Card', 'Cash', 'SnapScan']),
        ...(category === 'groceries' && { tax: between(5, 60), items: [
          { name: 'Full cream milk 2L', quantity: 1, unitPrice: between(32, 41) }, { name: 'Brown bread', quantity: 2, unitPrice: between(16, 21) }, { name: 'Bananas', quantity: between(0.5, 1.6), unitPrice: 24.99 },
        ] }),
        ...(random() < 0.12 && { tags: [pick(['weekend', 'holiday', 'birthday'])] }),
        ...(random() < 0.1 && who === user && { isBusiness: true, vatNumber: '4123456789', invoiceNumber: `INV-${Math.floor(random() * 9000)}` }),
      }, { source: pick(['photo', 'text', 'text', 'voice']), today: day });
    }
  }
  await createEntry(user, { amount: 42.5, currency: 'USD', merchant: 'Apple', category: 'subscriptions', date: addDays(today, -4) }, { source: 'web', today });
  await createEntry(user, { amount: 8999, merchant: 'Incredible Connection', category: 'shopping', date: addDays(today, -9), warrantyUntil: addMonths(today, 11), returnBy: addDays(today, 5), note: 'Laptop for work', isBusiness: true, vatNumber: '4000111222', tax: 1173.78 }, { source: 'photo', today });
  await createEntry(user, { amount: 2000, merchant: 'School fees', category: 'education', paymentMethod: 'EFT', date: addDays(today, -1) }, { source: 'text', today });
  // Groceries with a present between them: one divided already, one still to do.
  const makro = await createEntry(user, { amount: 1249.5, merchant: 'Makro', category: 'groceries', paymentMethod: 'Card', date: addDays(today, -3), tax: 121.4, items: [
    { name: 'Rice 10kg', quantity: 1, unitPrice: 219 }, { name: 'Washing powder 5kg', quantity: 1, unitPrice: 230.5 }, { name: 'Board game', quantity: 1, unitPrice: 449 }, { name: 'Braai wood', quantity: 3, unitPrice: 117 },
  ] }, { source: 'photo', today });
  await divideEntry(user, makro.entry.id, [{ items: makro.entry.items.filter(i => i.name === 'Board game').map(i => i.id), category: 'gifts' }], { today });
  await createEntry(user, { amount: 612.4, merchant: 'Woolworths', category: 'groceries', paymentMethod: 'Card', date: today, tax: 61.2, items: [
    { name: 'Chicken breasts', quantity: 1, unitPrice: 129.99 }, { name: 'Salad and vegetables', quantity: 1, unitPrice: 182.43 }, { name: 'Bath salts gift set', quantity: 1, unitPrice: 249.99, category: 'gifts' }, { name: 'Sourdough bread', quantity: 1, unitPrice: 49.99 },
  ] }, { source: 'photo', today });
  await createEntry(user, { amount: 1349, merchant: 'Takealot', category: 'shopping', paymentMethod: 'Credit card', date: addDays(today, -3) }, { source: 'text', today });
  await createEntry(user, { amount: 950, merchant: 'Dentist', category: 'health', paymentMethod: 'Card', date: addDays(today, -6) }, { source: 'text', today });
  await addTransfer(user, { from: bank.id, to: card.id, amount: 1500, date: addDays(today, -5) });
  await addTransfer(user, { from: bank.id, to: savings.id, amount: 2000, date: addDays(today, -1), note: 'Monthly saving' });
  await addTransfer(user, { from: bank.id, to: cash.id, amount: 1000, date: addDays(today, -5), note: 'ATM' });
  await addTransfer(user, { from: bank.id, to: card.id, amount: 900, date: addDays(today, -2) });
  // Paid by Thandi, but not hers to carry: the medical aid pays most of the doctor, her employer the flight.
  await createEntry(user, { amount: 640, merchant: 'Dr Naidoo', category: 'health', taxCategory: 'medical', date: addDays(today, -12), claimFrom: 'Medical aid', claimAmount: 480 }, { source: 'pdf', today });
  await createEntry(user, { amount: 2450, merchant: 'FlySafair', category: 'travel', paymentMethod: 'Credit card', date: addDays(today, -6), note: 'Flight to the Cape Town office', claimFrom: 'Khanya Consulting' }, { source: 'photo', today });
  await createEntry(user, { amount: 389.9, merchant: 'Spar', category: 'groceries', date: addDays(today, -1), reviewReasons: ['items-total', 'date'] }, { source: 'photo', today });
  await createEntry(user, { amount: 215, merchant: "Nando's", category: 'dining', date: addDays(today, -2) }, { source: 'text', today });
  await createEntry(user, { amount: 215, merchant: "Nando's", category: 'dining', date: addDays(today, -2) }, { source: 'photo', today, findDuplicates: true });
  await createEntry(user, { amount: 0, isUnread: true, merchant: 'Unknown merchant', date: today, reviewReasons: ['unread'] }, { source: 'photo', today });

  await setBudget(user, { category: 'total', amount: 32000 });
  await setBudget(user, { category: 'groceries', amount: 6500, rollover: true });
  await setBudget(user, { category: 'dining', amount: 1500 });
  await setBudget(user, { category: 'gas', amount: 2600, shared: false });
  const goal = await createGoal(user, { name: 'Holiday in Durban', target: 15000, deadline: addMonths(today, 6) });
  await contribute(user, goal.id, 5200);
  const fund = await createGoal(user, { name: 'Emergency fund', target: 40000 });
  await contribute(user, fund.id, 12500);
  await addDebt(user, { person: 'Lerato', amount: 180, note: 'Lunch' });
  await addDebt(user, { person: 'James', amount: -350, note: 'Concert ticket' });
  await addTrip(user, { km: 46, origin: 'Office', destination: 'Sandton', reason: 'Client meeting', date: addDays(today, -6) });
  await addTrip(user, { km: 112, origin: 'Office', destination: 'Pretoria', reason: 'Site visit', date: addDays(today, -20) });
  await recordOdometer(user, 45210, fromYmd(today).getUTCMonth() >= 2 ? `${today.slice(0, 4)}-03-01` : `${Number(today.slice(0, 4)) - 1}-03-01`);
  await learnRule(user.id, 'Uber', 'transport');
  // Give the slips a picture.
  const slips = await prisma.receipt.findMany({ where: { source: { in: ['photo', 'pdf'] } }, include: { items: true } });
  for (const slip of slips) {
    const file = `demo-${slip.id}.svg`;
    const items = slip.items.length ? slip.items.map(i => ({ name: i.name, price: i.total })) : [{ name: slip.category, price: slip.total }];
    state.files.set(file, { type: 'image/svg+xml', body: drawSlip({ merchant: slip.merchant, date: slip.date.toISOString().slice(0, 10), items, total: slip.total }) });
    await prisma.receipt.update({ where: { id: slip.id }, data: { imageUrl: file, fileType: 'image/svg+xml' } });
  }
  // Everything above was made just now; the budget alerts of past months are noise.
  await prisma.notice.deleteMany({});
  return { user, partner };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { spawnSync } = await import('node:child_process');
  const deploy = spawnSync(process.execPath, ['scripts/db-deploy.js'], { stdio: 'inherit', env: { ...process.env, DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl } });
  if (deploy.status) process.exit(deploy.status);
  const { startApp } = await import('../test/helpers/app.js');
  const app = await startApp({ copyDatabase: false, port: Number(process.env.PORT) || 3000 });
  await app.reset();
  await seed(app.prisma, app.state);
  app.state.answerAi = answerAi;
  // Not console.log: the test helpers keep that quiet.
  process.stdout.write(`\nDemo is ready: ${app.base}/#token=${TOKEN}\nPress Ctrl+C to stop it.\n\n`);
}
