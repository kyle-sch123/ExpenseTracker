// Built-in categories. `key` is what is stored in the database, so existing keys
// must not change. Users can add their own on top (see services/categories.js).

export const EXPENSE_CATEGORIES = [
  { key: 'groceries',     label: 'Groceries',      emoji: '🛒', color: '#4ade80', words: ['grocery', 'grocery shopping', 'food shopping', 'supermarket', 'bread', 'milk', 'meat', 'veggies', 'vegetables', 'fruit', 'eggs', 'spaza', 'butchery', 'butcher', 'biltong', 'braai', 'braai meat', 'nappies', 'kos', 'brood', 'melk', 'vleis', 'braaivleis', 'boerewors', 'isinkwa', 'ukudla', 'chicken', 'mince', 'rice', 'sugar', 'maize meal', 'mielie meal', 'cooking oil'] },
  { key: 'dining',        label: 'Eating out',     emoji: '🍽️', color: '#fb923c', words: ['dining', 'eating out', 'restaurant', 'restaurants', 'takeaway', 'takeaways', 'take away', 'take aways', 'take out', 'takeout', 'lunch', 'dinner', 'supper', 'breakfast', 'brunch', 'coffee', 'cappuccino', 'latte', 'tea', 'pizza', 'burger', 'sushi', 'snack', 'snacks', 'drinks', 'beer', 'beers', 'wine', 'pub', 'bar', 'cafe', 'food', 'meal', 'ice cream', 'bottle store', 'liquor', 'gatsby', 'bunny chow', 'koffie', 'muffin', 'pie', 'kota', 'magwinya', 'amagwinya', 'vetkoek', 'pap', 'shisanyama', 'skhaftin', 'dop', 'drank', 'sweets', 'chips', 'cooldrink', 'chocolate'] },
  { key: 'gas',           label: 'Fuel',           emoji: '⛽', color: '#38bdf8', words: ['fuel', 'petrol', 'diesel', 'garage', 'filling station', 'gas', 'tank', 'unleaded'] },
  { key: 'transport',     label: 'Transport',      emoji: '🚕', color: '#22d3ee', words: ['taxi', 'taxi fare', 'cab', 'bus', 'bus fare', 'train', 'ride', 'lift', 'toll', 'tolls', 'e-toll', 'etoll', 'parking', 'car guard', 'car wash', 'carwash', 'car service', 'tyres', 'tyre', 'licence disc', 'fare', 'commute', 'public transport', 'itekisi', 'tekisi', 'school transport'] },
  { key: 'shopping',      label: 'Shopping',       emoji: '🛍️', color: '#c084fc', words: ['clothes', 'clothing', 'shoes', 'sneakers', 'shirt', 'jeans', 'dress', 'jacket', 'electronics', 'phone', 'laptop', 'headphones', 'book', 'books', 'toy', 'toys', 'lay-by', 'layby', 'laybye', 'lay bye', 'gadget'] },
  { key: 'home',          label: 'Home',           emoji: '🏠', color: '#a78bfa', words: ['rent', 'bond', 'mortgage', 'levy', 'levies', 'furniture', 'hardware', 'paint', 'garden', 'gardener', 'domestic', 'domestic worker', 'cleaner', 'cleaning', 'plumber', 'electrician', 'repairs', 'maintenance', 'appliance', 'huur'] },
  { key: 'utilities',     label: 'Utilities',      emoji: '💡', color: '#94a3b8', words: ['electricity', 'prepaid electricity', 'electricity token', 'power', 'units', 'water', 'rates', 'rates and taxes', 'municipality', 'municipal', 'refuse', 'sewage', 'gas bottle', 'lpg', 'krag', 'umbane', 'ugesi'] },
  { key: 'airtime',       label: 'Airtime & data', emoji: '📱', color: '#2dd4bf', words: ['data', 'data bundle', 'cellphone', 'cell phone', 'internet', 'fibre', 'fiber', 'wifi', 'wi-fi', 'phone bill', 'cellphone contract', 'lugtyd'] },
  { key: 'pharmacy',      label: 'Pharmacy',       emoji: '💊', color: '#f472b6', words: ['chemist', 'medicine', 'meds', 'medication', 'tablets', 'pills', 'prescription', 'script', 'vitamins', 'toiletries', 'muti'] },
  { key: 'health',        label: 'Health',         emoji: '🩺', color: '#fb7185', words: ['doctor', 'dr', 'gp', 'dentist', 'hospital', 'clinic', 'medical', 'medical aid', 'optometrist', 'glasses', 'physio', 'physiotherapist', 'therapy', 'therapist', 'psychologist', 'specialist', 'blood test', 'x-ray', 'gym', 'dokter', 'sangoma'] },
  { key: 'education',     label: 'Education',      emoji: '🎓', color: '#60a5fa', words: ['school', 'school fees', 'creche', 'daycare', 'aftercare', 'tuition', 'university', 'varsity', 'college', 'course', 'textbook', 'textbooks', 'stationery', 'school uniform', 'extra lessons', 'skool', 'uniform'] },
  { key: 'entertainment', label: 'Entertainment',  emoji: '🎬', color: '#facc15', words: ['movie', 'movies', 'cinema', 'concert', 'show', 'game', 'games', 'event', 'theatre', 'festival', 'lotto', 'betting', 'bet', 'hobby', 'fun', 'zoo', 'museum'] },
  { key: 'subscriptions', label: 'Subscriptions',  emoji: '🔁', color: '#e879f9', words: ['subscription', 'membership', 'streaming', 'software', 'app', 'cloud storage', 'domain', 'hosting'] },
  { key: 'insurance',     label: 'Insurance',      emoji: '🛡️', color: '#818cf8', words: ['car insurance', 'life insurance', 'life cover', 'funeral cover', 'funeral policy', 'household insurance', 'policy', 'burial society', 'society'] },
  { key: 'travel',        label: 'Travel',         emoji: '✈️', color: '#0ea5e9', words: ['flight', 'flights', 'hotel', 'airbnb', 'holiday', 'vacation', 'accommodation', 'visa', 'passport', 'car hire', 'car rental', 'luggage', 'guesthouse', 'lodge'] },
  { key: 'personal',      label: 'Personal care',  emoji: '💇', color: '#f9a8d4', words: ['haircut', 'hair', 'barber', 'salon', 'nails', 'spa', 'massage', 'cosmetics', 'makeup', 'beauty', 'personal care', 'grooming'] },
  { key: 'pets',          label: 'Pets',           emoji: '🐾', color: '#fbbf24', words: ['pet', 'pet food', 'dog food', 'cat food', 'vet', 'dog', 'cat', 'kennel', 'kennels', 'grooming parlour'] },
  { key: 'gifts',         label: 'Gifts & giving', emoji: '🎁', color: '#fda4af', words: ['gift', 'present', 'birthday', 'donation', 'donations', 'charity', 'tithe', 'offering', 'church', 'black tax', 'flowers', 'lobola'] },
  { key: 'savings',       label: 'Savings',        emoji: '🐖', color: '#86efac', words: ['stokvel', 'saving', 'investment', 'invest', 'unit trust', 'tfsa', 'retirement', 'annuity', 'ra contribution', 'notice deposit'] },
  { key: 'fees',          label: 'Fees & debt',    emoji: '🏦', color: '#cbd5e1', words: ['bank charges', 'bank fees', 'bank charge', 'bank fee', 'atm fee', 'atm fees', 'withdrawal fee', 'withdrawal fees', 'interest', 'loan', 'loan repayment', 'credit card payment', 'fine', 'speeding fine', 'penalty', 'tax', 'sars', 'accountant', 'lawyer', 'debt'] },
  { key: 'other',         label: 'Other',          emoji: '📦', color: '#9ca3af', words: ['misc', 'miscellaneous', 'general', 'uncategorised', 'uncategorized'] },
];

export const INCOME_CATEGORIES = [
  { key: 'salary',       label: 'Salary',       emoji: '💼', color: '#34d399', words: ['wage', 'wages', 'pay', 'paycheck', 'payslip', 'salaris', 'bonus', '13th cheque', 'overtime', 'payday', 'pay day'] },
  { key: 'freelance',    label: 'Freelance',    emoji: '🧑‍💻', color: '#2dd4bf', words: ['invoice', 'side hustle', 'consulting', 'commission'] },
  { key: 'other-income', label: 'Other income', emoji: '💰', color: '#a3e635', words: ['refund', 'cashback', 'rental income', 'dividend', 'dividends', 'interest earned', 'gift received', 'grant', 'sassa', 'stokvel payout', 'sold', 'pension', 'nsfas', 'allowance', 'bursary', 'uif', 'tax refund', 'sars refund', 'winnings', 'child support'] },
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
