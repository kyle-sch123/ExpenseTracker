/**
 * All that is stored, in short: "Coffee 45 dining", "bill Rent 8500 monthly", "bill Fridge 450 monthly 12 times", "expects Salary 25000 monthly"
 * for money that comes in, "budget gas 1500", "goal Car 50000", "Sam 200 open", "account Savings 5000", "earns 25000". What was not on
 * `today` has its day behind it.
 */
export async function stored(prisma, today) {
  const { toYmd } = await import('../../src/utils/dates.js');
  const inOrder = { orderBy: { createdAt: 'asc' } };
  const [entries, bills, budgets, goals, debts, trips, accounts, users] = await Promise.all([
    prisma.receipt.findMany(inOrder), prisma.recurring.findMany({ where: { active: true }, ...inOrder }), prisma.budget.findMany(inOrder),
    prisma.goal.findMany(inOrder), prisma.debt.findMany(inOrder), prisma.trip.findMany(inOrder), prisma.account.findMany(inOrder), prisma.user.findMany(inOrder),
  ]);
  return [
    ...entries.map(e => [
      e.type === 'income' && 'income', e.merchant, e.total, e.category, toYmd(e.date) !== today && toYmd(e.date), e.paymentMethod, e.isBusiness && 'for work', e.note && `"${e.note}"`,
    ]),
    ...bills.map(b => [b.type === 'income' ? 'expects' : 'bill', b.merchant, b.amount, b.remaining === 1 ? 'once' : b.frequency, b.remaining > 1 && `${b.remaining} times`]),
    ...budgets.map(b => ['budget', b.category, b.amount]),
    ...goals.map(g => ['goal', g.name, g.target]),
    ...debts.map(d => [d.person, d.amount, d.settledAt ? 'settled' : 'open']),
    ...trips.map(t => ['trip', t.km, t.destination]),
    ...accounts.map(a => ['account', a.name, a.balance]),
    ...users.map(u => u.monthlyIncome && ['earns', u.monthlyIncome]),
  ].filter(Boolean).map(words => words.filter(word => word || word === 0).join(' '));
}
