// What the bot can do, in sentences that its own rules understand. Gemini gets this list and says in these words
// what somebody wants (services/gemini.js), so that the same tested rules carry it out. test/phrases.test.js plays
// every one of them without Gemini.

export const PHRASES = [
  ['The expense they just added or reply to', [
    'it was 50', 'category fuel', 'shop: Checkers', 'that was yesterday', 'paid cash', 'for work', 'for tax', 'private', 'not private', 'tag holiday', 'note with the team',
    'delete it', 'undo', 'make it monthly', '200 of that was gifts', 'split with Sam', 'split with Sam and Kim', 'Sam owes 200 of it', 'claim from Acme', 'it was refunded', 'got 100 back',
  ]],
  ['An older one, by its name or amount', ['change coffee to 50', 'coffee was yesterday', 'move coffee to groceries', 'coffee was cash', 'make coffee for work', 'delete coffee', 'the 45 was for groceries', 'split coffee with Sam', 'bring coffee back']],
  ['Money between people', [
    'lent Sam 200', 'borrowed 300 from Sam', 'I owe Kim 100 for dinner', 'Sam owes me 200 for tickets', 'Sam paid me 200', 'Sam paid me back', 'paid Kim 100', 'split dinner 640 with Sam', 'write off Sam', 'owed', 'claims',
  ]],
  ['Bills and reminders', [
    'bill gym 499 monthly on the 5th', 'remind me to pay the plumber 850 on friday', 'laptop 4800 in 10x', 'paid netflix', 'skip netflix', 'stop netflix', 'netflix is now 229', 'netflix is due on the 5th', 'bills',
  ]],
  ['Budgets and income', ['budget groceries 3000', 'budget total 15000', 'remove budget groceries', 'budgets', 'my income is 25000', 'left', 'can i afford shoes 800']],
  ['Saving', ['goal bike 10000 by december', 'save 500 holiday', 'took 200 out of holiday', 'remove goal holiday', 'goals']],
  ['Accounts', ['balance 12000', 'balance savings 5000', 'moved 500 to savings', 'withdrew 300', 'paid 2000 on my credit card', 'credit card due on the 10th', 'accounts']],
  ['Driving for work', ['trip 45km to client', 'private trip 20km', 'trips']],
  ['Looking things up', ['summary', 'last week', 'compare', 'recent', 'search spar', 'price milk', 'tax', 'export last month', 'report for tax', 'deleted', 'categories']],
  ['How it works', ['coffee is always groceries', 'add category hobby', 'stop reminders', 'stop summaries', 'currency usd', 'household', 'dashboard', 'settings', 'help']],
];

/** Names in the list above that stand for any other: somebody who did not say them did not mean them. */
export const EXAMPLE_NAMES = ['sam', 'kim', 'acme', 'netflix', 'plumber', 'coffee', 'checkers', 'spar', 'milk', 'gym', 'laptop', 'bike', 'holiday', 'hobby', 'dinner', 'tickets', 'client', 'team'];
