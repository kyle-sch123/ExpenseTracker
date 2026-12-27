# Receipt Tracker

Keep track of your money by WhatsApp. Type `coffee 45`, send a photo of a slip, or talk. The bot files it, warns you when a budget runs out, reminds you of bills, and shows everything on a private web dashboard.

Made for South Africa (rand, SARS tax years, VAT, local shops and banks). Runs on free services.

## What you can do

| | For example |
|---|---|
| **Log** an expense by text, voice note, photo or PDF | `R250 petrol at Engen yesterday, card` · `coffee 45, taxi 30 and Sam paid me 200` |
| **Paste** a whole list, or an SMS from your bank | `groceries: bread 20, milk 35` · `weekend: petrol 800, hotel 2200` |
| **Fix** it by just saying so | `it was 50` · `change coffee to 50` · `category fuel` · `undo` · `delete coffee and lunch` · `bring back lunch` |
| **Ask** in your own words | `how much did I spend on fuel last month?` |
| **Budget**, with a warning at 80% and 100% | `budget groceries 3000` |
| **Never miss a bill**: monthly, once, or in parts | `bill netflix 199 monthly` · `remind me to pay the plumber 850 on friday` · `laptop 4800 in 10x` · `paid half the rent` |
| **Expect money**: a salary, or an invoice until it is paid | `my salary is 24500 on the 25th` · `invoiced Acme 15000 due 30 nov` |
| **Know what is left** after bills and savings | `left` · `can I afford shoes for 800?` · `am I on track?` |
| **See what is in your accounts**, and what you owe on a card or at a shop | `balance 12000` · `coffee 45 from Capitec` · `moved 500 to savings` · `credit card due on the 10th` · `jeans 899 on my Truworths account` |
| **Save** for something | `goal holiday 10000 by december` · `save 500 holiday` |
| **Share** with your household, or split a bill | `create household` · `gift 350 private` · `dinner 600 split with Sam and Kim 200 each` |
| **Get it back** from an employer, a client or the medical aid | `flight 2450, claim from Acme` · `claims` |
| **Divide** one slip over several categories | `200 of that was gifts` or `divide it: groceries 200, pets 150` |
| **Do your taxes**: business costs, VAT, travel logbook | `lunch 340 for work` · `adobe is for work` · `trip 45km to client` · `tax` |
| **Take it with you**: Excel, CSV, PDF, all your slips | `export` · `report last month` |
| **Bring in** a bank statement (CSV or PDF) | send the file |
| **Remember** warranties, return dates and what milk used to cost | `tv 8000 at Makro, 3 year warranty` · `price milk` |

Send `help` to the bot for the full list. How this compares with 39 other apps: [docs/competitive-analysis.md](docs/competitive-analysis.md).

## How it works

```
WhatsApp ──► /webhook ──► bot ───┐
                                 ├──► services ──► Postgres (Supabase)
Browser ───► /api ───────────────┘       │
   ▲                                     ├──► slip photos (Supabase Storage, private)
   └── dashboard/                        ├──► Gemini (reads slips, voice, long sentences)
                                         └──► exchange rates (Reserve Bank)
Every 5 minutes ──► /health ──► writes to the database, then sends due reminders
```

**In plain words:** think of a very neat bookkeeper with an assistant who can read bad handwriting.

- The **bookkeeper** is ordinary code. It understands short messages by itself, does every sum, and never guesses.
- The **assistant** is the AI. It gets only what the bookkeeper can't read: photos, voice notes and long sentences. It says what it sees, and the bookkeeper checks it. If the items on a slip don't add up to the total, you are asked to look.
- **`/health`** is a tap on the shoulder. Render puts a free service to sleep after 15 quiet minutes, and Supabase pauses a free database after a quiet week. One small write every 5 minutes keeps both awake.

| Folder | What is in it |
|---|---|
| `src/bot/` | Conversation: commands, typed expenses, corrections, buttons, undo |
| `src/services/` | The actual work: expenses, budgets, bills, imports, exports, reminders |
| `src/routes/` | Web addresses: webhook, API, downloads, health |
| `src/config/` | Categories, South African shops, tax rates, settings |
| `dashboard/` | The web page. Plain HTML, CSS and JavaScript, no build step |
| `prisma/` | Database tables and migrations |
| `test/` | Tests against a real database and pretend outside services |

## Try it on your computer

You need Node.js 22 or 24 and Postgres. No keys, no accounts.

```bash
createuser --createdb tracker && psql postgres -c "ALTER USER tracker PASSWORD 'tracker'"
createdb -O tracker tracker_test && createdb -O tracker tracker_demo_test

npm install && npx prisma generate
npm run demo     # the whole app with sample data; open the address it prints
npm test         # about 1,800 tests, three to four minutes
```

To run it for real, copy `.env.example` to `.env`, fill it in, then `npm run build && npm start`.

## Put it online

1. **Supabase**: create a project. Under Connect, copy the *session pooler* address (port 5432). Copy a secret key. The app creates its tables and a private bucket by itself.
2. **Gemini**: create a key on [aistudio.google.com](https://aistudio.google.com) and restrict it to the Gemini API.
3. **Meta**: create an app with WhatsApp. You need a permanent token, the phone number ID and the app secret.
4. **Render**: New > Blueprint, pick this repository, and fill in the values it asks for. [.env.example](.env.example) explains each one. Render puts a service in Oregon unless [render.yaml](render.yaml) names a region. The closer it is to your database, the faster the answers, and it can't be moved later.
5. **Webhook**: in the Meta app, set the callback address to `https://your-app.onrender.com/webhook` with your `VERIFY_TOKEN`, and subscribe to `messages`.
6. **Keep it awake**: this works by itself. As a safety net, add your address as a repository secret called `APP_URL` (Settings > Secrets and variables > Actions), or point an uptime monitor at `/health`.

Open `/health` to check. It shows the version that is running and the last write to the database:

```json
{ "status": "ok", "db": "ok", "pings": 128, "lastWrite": "2026-12-26T17:04:47.349Z", "commit": "31644b5" }
```

To check everything else, run `npm run smoke -- https://your-app.onrender.com YOUR_TOKEN` on your computer. The token is the part behind `#token=` in your dashboard link. It logs a few expenses, has a [sample slip](test/fixtures/slip.png) read by the AI, downloads every kind of export, and removes it all again.

If the service was made by hand in Render, check these on its Settings page: build command `npm install && npm run build`, start command `npm start`, health check path `/livez`. Don't use `/health` as the health check path: Render restarts the service when that address fails, which can't fix a database.

> While a Meta app is in development mode, it only delivers to a few numbers you add by hand. For more people, publish the app and verify your business (free).

## Use it from your own scripts

The dashboard gets everything from an API that you can use too: a shortcut on your phone, a spreadsheet, a home automation. Your token is the part behind `#token=` in your dashboard link. It opens everything you have, so treat it like a password.

```bash
API=https://your-app.onrender.com/api
AUTH="Authorization: Bearer YOUR_TOKEN"

curl -H "$AUTH" "$API/overview?month=2026-12"                       # totals, categories, what is left
curl -H "$AUTH" "$API/receipts?from=2026-12-01&search=spar&limit=50"  # entries
curl -H "$AUTH" "$API/bills"                                        # bills and what is coming up
curl -H "$AUTH" "$API/accounts"                                     # balances

# Log something. Only the amount is required.
curl -H "$AUTH" -H "Content-Type: application/json" -d '{ "amount": 45, "merchant": "Coffee" }' "$API/receipts"
```

Answers are JSON. The other addresses are in [src/routes/api.js](src/routes/api.js), one line each. They may change with the dashboard.

## Who can use it

It is private. The number in `ADMIN_PHONE` is the admin, and decides about everyone else.

| The admin sends | |
|---|---|
| `approve <number> [name]` | Let someone in. New people also show up with a button. |
| `invite <number> [name]` | Let someone in before they write |
| `block <number>` | Stop answering someone |
| `remove <number>` | Delete someone and everything stored about them |
| `users` · `status` · `adminhelp` | Who is in, how the service is doing, this list |

Someone the admin has not approved gets one answer, once. Send `dashboard` for your private link. Whoever has the link sees your expenses, so keep it to yourself; `new link` replaces it.

In a household everyone sees what the others share, but only the person who logged an expense can change it. Shared budgets belong to all: every member can change them.

## Privacy and safety

- Messages count only when Meta signed them. Without `META_APP_SECRET`, a live server refuses all messages.
- Slips are in a private bucket and shown through links that expire. The tables can't be reached through Supabase's public API.
- `my data` sends you a copy. `delete my data` erases all of it, slips included.
- Anything else you delete can come back for 7 days, and is then erased with its slips. *Erase these now*, in Settings on the dashboard, does that at once.
- A message is stored only until it is answered, so a restart loses nothing. PINs, passwords and codes that you type are not kept.
- Photos, voice notes and long sentences go to Google Gemini, but no PINs, codes, account numbers or balances that you type. On its free plan Google may use them to improve its products, so tell the people you invite.

## Limits of the free plans

| | Limit | Good to know |
|---|---|---|
| Render | 750 hours a month for **all** free services together | Enough to keep one awake. With a second one awake too, both stop before the month ends. |
| Supabase | Two active free projects per person | A paused one can be restored for up to a year. |
| WhatsApp | 1,000 free replies a month | One message per answer. Reminders stop at 90%, answers at 100%, and everything you send is still saved. `MAX_WHATSAPP_MESSAGES_PER_MONTH` changes that; more than 1,000 costs money. |
| Gemini | A number of requests per day | Short messages never use it. `MAX_RECEIPTS_PER_DAY` and `MAX_AI_MESSAGES_PER_DAY` limit each person, `MAX_AI_CALLS_PER_DAY` everyone together. |

This helps to keep records. It is not tax advice, and the AI can misread a slip.
