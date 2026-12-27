# Competitive analysis

December 2026. This compares the app with 39 others, lists what was missing, and records what was built and what was left out on purpose.

**In short:** the app could read a photo of a slip and show it on a web page. Nearly every rival could also take a typed expense, set budgets, track bills, export, and share with a household, and nearly every money app knows what is in your accounts. All of that is in now, plus three things that hardly any rival has: warranty and return dates, a price history per product, and South African tax rules.

## Who was compared

| Group | Apps |
|---|---|
| Chat bots (12) | Gasto Leve, Porquim IA, GranaZen, Meu Assessor, Gasti, Centimo, MoneyMinder, WhatsYourShare, SlipZapper, Smart Budget Bot, Receiptist, Rowan |
| Slip scanners (11) | Expensify, Dext, Shoeboxed, Zoho Expense, Wave, SparkReceipt, Smart Receipts, Veryfi, Fyle, Everlance, QuickBooks |
| Money apps (16) | YNAB, Monarch, Copilot, Rocket Money, PocketGuard, Goodbudget, Spendee, Wallet, Money Lover, Monefy, Toshl, Splitwise, Cashew, Firefly III, Actual, ezBookkeeping |

### The closest ones

| App | How it comes close | What is different |
|---|---|---|
| [SlipZapper](https://slipzapper.co.za) | South African, on WhatsApp | For businesses, R49 to R199 a month |
| [Auritrack](https://www.auritrack.com/expense-tracker-south-africa) | In rand, for private people, with some South African banks linked | Chat goes through Telegram; from $3 a month |
| [POQT](https://poqt.cloud/en) | On WhatsApp only: budgets, bills, goals, credit cards, instalments, reminders | Not South African; about $2.42 a month |
| [Receiptix](https://receiptix.io) | WhatsApp plus an app, slips by e-mail | Not South African; $8.99 a month |

No WhatsApp tracker made for private people in South Africa turned up. The last three were found late, so they are not in the counts below.

**How far to trust the numbers:** they count what each app advertises on its own site or in a credible listing. The apps were not tested by hand. A dash means "not counted in that group", not "nobody has it".

## What was missing

| Feature | Chat bots (of 12) | Scanners (of 11) | Money apps (of 16) | Before | Now |
|---|:-:|:-:|:-:|:-:|:-:|
| Read a photo of a slip | 11 | all | 3 | ✅ | ✅ |
| Type an expense the way you would say it | 10 | – | – | form only | ✅ |
| Share with a household | 10 | – | 8 | ❌ | ✅ |
| Budgets | 9 | – | 14 | ❌ | ✅ |
| A warning when a budget runs out | 9 | – | 5 | ❌ | ✅ |
| Ask questions in plain words | 9 | – | – | ❌ | ✅ |
| Bills, subscriptions and reminders | 8 | – | 16 | ❌ | ✅ |
| Accounts with a balance | 0 | – | 14 | ❌ | ✅ |
| Moving your own money is not spending | 0 | – | 15 | ❌ | ✅ |
| Put a balance right when it is off | 0 | – | 9 | ❌ | ✅ |
| What you have and what you owe in one place | 2 | – | 9 | ❌ | ✅ |
| Weekly and monthly summaries | 8 | – | – | ❌ | ✅ |
| Voice notes | 7 | – | – | ❌ | ✅ |
| Export (Excel, CSV, PDF, slips) | 7 | 9 | 13 | ❌ | ✅ |
| Foreign money at that day's rate | 6 | 4 | – | ❌ | ✅ |
| Income and what is left to spend | 5 | – | 13 | ❌ | ✅ |
| PDF slips and statements | 5 | 7, some by e-mail | – | ❌ | ✅ |
| Expenses that someone pays back | – | 8 | – | ❌ | ✅ |
| Fix or undo by chat, with buttons | 4 | – | – | ❌ | ✅ |
| Your own categories | 4 | 3 | 15 | ❌ | ✅ |
| Instalments | 3 | – | – | ❌ | ✅ |
| Credit card: what to pay by when, limit | 2 | – | 2 | ❌ | ✅ |
| Loans: when they are paid off | 1 | – | 5 | ❌ | ✅ |
| Savings goals | 2 | – | 9 | ❌ | ✅ |
| Split a bill, and who owes whom | 2 | – | – | ❌ | ✅ |
| Spot a slip sent twice | 2 | 5 | – | ❌ | ✅ |
| Travel logbook | – | 7 | – | ❌ | ✅ |
| VAT and business flags | – | 6 | – | ❌ | ✅ |
| Remember corrections per shop | – | 4 | 7 | ❌ | ✅ |
| A list of slips to check | – | 4 | – | ❌ | ✅ |
| Import a bank statement | – | – | 13 | ❌ | ✅ |
| Find the slip that belongs to a line on it | – | 4 | – | ❌ | ✅ |
| Tags | – | 3 | 8 | ❌ | ✅ |
| Carry over what is left of a budget | – | – | 7 | ❌ | ✅ |
| Divide one slip over several categories | – | 4 | 10 | ❌ | ✅ |
| Compare with the previous period | – | – | 6 | ❌ | ✅ |
| Forecast for the month | – | – | 5 | ❌ | ✅ |
| Calendar view | – | – | 3 | ❌ | ✅ |
| An address for your own scripts (API) | 1 | – | 5 | – | ✅ |
| Warranty and return dates | 0 | 0 | – | ❌ | ✅ |
| Price history per product | 0 | 0 | – | ❌ | ✅ |

## Left out on purpose

| Feature | Why |
|---|---|
| Live bank feeds | Needs a paid, licensed provider. Importing a statement, or pasting the bank's SMS, does most of the job for free. |
| Reading your inbox | Needs access to all your mail to find a few slips. |
| An address to forward slips to (6 rivals) | Useful, because many e-slips are a mail and not a PDF. It needs a domain name and a mail service, which are not free. Until then: send a screenshot or the PDF to the chat. |
| A login for your accountant (6) | The Excel file, the PDF report and the zip with all slips hand over the same. |
| Replies in other languages (5) | You may write or talk in Afrikaans, isiZulu or isiXhosa. The answers are in English. |
| Separate books for business and private (3) | Tags, "for work" and your own categories keep them apart in one book. |
| Sub-categories (3) | Your own categories and tags do the job. |
| Advice written by AI (3) | "Worth knowing" on the overview is calculated, so it can't be made up. |
| A widget, a fingerprint lock (3 each) | Need an app from a store. The dashboard can be put on the home screen. |
| Automatic trips by GPS | Needs a phone app. A trip takes one message: `trip 45km to client`. |
| Approvals, policies, daily allowances, accounting links | For companies with staff, not for a household. |
| Envelope budgets, investments, credit score | A different product. Budgets, goals and "left to spend" cover the everyday question. |
| Fewest payments to settle a group | `owed` keeps one balance per person. Helpful for a trip with many people, not for a household. |
| Sign-in with password and second factor | The private link can be replaced at any time with `new link`. Worth adding if more people join. |

## Ideas worth borrowing, and what became of them

- **The model reads, the code calculates.** Gasto Leve [describes this](https://www.tabnews.com.br/gastoleve/pitch-fiz-um-app-de-controle-de-gastos-pelo-whatsapp-em-que-a-ia-nao-faz-conta-nenhuma): an AI that adds up money gets it wrong now and then. Here Gemini only turns words and pictures into fields. Every total comes from the database.
- **Compare like with like.** Copilot [compares](https://help.copilot.money/en/articles/6045480-dashboard-tab) the first 12 days of this month with the first 12 of the last one, not with all of it. So does `compare`.
- **Find repeating payments, then ask.** Actual [looks for](https://actualbudget.org/docs/schedules/) the same shop, about the same day, about the same amount. The bot does that too, but only tracks the bill once you say yes.
- **Learn from corrections.** Change a category once and the shop remembers it, as in [Expensify](https://help.expensify.com/articles/new-expensify/workspaces/Workspace-Merchant-Rules) and [Actual](https://actualbudget.org/docs/budgeting/rules/).
- **Alert before it is too late, and only once.** Rivals warn at 75% to 90% and at 100% of a budget. Here it is 80% and 100%, one message each per month.
- **Only ask for what is missing.** `45` gets "What was it for?", and `coffee` can be followed by just `45`. No form with four steps.
- **Take messages the way people type them.** A heading above a list, `350 + 120`, five things in one message, `split with Sam and Kim 200 each`. Rules read these, not the AI, so the answer is free, immediate and the same every time. When it is not clear whether money was spent, the bot asks and saves nothing.

## South African rules the app uses

It helps to keep records in order. It is not tax advice.

| Rule | Source |
|---|---|
| The tax year for individuals runs from 1 March to the end of February. | [SARS travel logbook](https://www.sars.gov.za/types-of-tax/personal-income-tax/travel-e-log-book/) |
| Keep records for five years after you submit your return. Electronic copies are allowed under SARS's conditions. | [SARS record keeping](https://www.sars.gov.za/businesses-and-employers/record-keeping/) |
| VAT is 15%. Petrol, diesel and basic foods such as brown bread, milk, eggs, rice, fresh fruit and vegetables carry none, so grocery slips often show less than 15%. | [SARS VAT](https://www.sars.gov.za/types-of-tax/value-added-tax/), [VAT 404 guide](https://www.sars.gov.za/legal-pub-guide-vat404-vat-404-guide-for-vendors) |
| Above R5,000 a business needs a full tax invoice that also names the buyer. Below that a short one is enough. | [SARS tax invoices](https://www.sars.gov.za/businesses-and-employers/tax-invoices/) |
| A logbook needs the date, kilometres, start, destination and reason of each business trip, plus the odometer at the start and end of the year. Home to work is private. | [SARS travel logbook](https://www.sars.gov.za/types-of-tax/personal-income-tax/travel-e-log-book/) |
| Business travel: R4.95 per km from 1 March 2026, R4.76 the year before. | [SARS rate per kilometre](https://www.sars.gov.za/wp-content/uploads/Docs/PAYE/Tables/tables2026/PAYE-GEN-01-G03-A01-Rate-per-Kilometre-Schedule-External-Annexure.pdf) |
| People may see, correct and delete their data for free. | [POPIA section 23](https://popia.co.za/section-23-access-to-personal-information/), [section 14](https://popia.co.za/section-14-retention-and-restriction-of-records/) |

## Bank statement files

| Bank | Based on |
|---|---|
| FNB, Standard Bank | Layouts in a public open-source parser |
| Absa | A sample file in a public open-source converter |
| Capitec, Nedbank, Discovery Bank, Bank Zero | **Not confirmed.** No public example was found, so these rest on general knowledge. Try a real file and check the preview. |

An unknown layout is recognised by its contents: which column holds dates, which holds amounts. Nothing is saved before you have seen the preview.

**An SMS from the bank** is read by its words, not by a fixed layout. For FNB several public examples were found, for Absa and Capitec one each. Other banks are read by the same words, which is **not confirmed**. The AI has no part in it, so the balance and account number in such a message stay in the app.

## Limits of the free services

Checked on 26 December 2026. These shaped the design, and they change often.

| Service | Limit | What the app does |
|---|---|---|
| [Render](https://render.com/docs/free) | Stops a service after 15 minutes without visitors. 750 hours a month, shared by all free services in the workspace. | Calls its own `/health` every 5 minutes. That uses up to 744 hours, so only **one** free service can stay awake all month. |
| [Supabase](https://supabase.com/docs/guides/platform/free-project-pausing) | Pauses a database after about a week without activity. | Every `/health` call writes to the database. |
| [WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp) | 1,000 free replies a month per number since October 2026. Free messages only within 24 hours of the person's last one. | One reply per message, with alerts folded in. Reminders stop at 90% of the allowance. |
| [Gemini](https://aistudio.google.com/docs/deprecations) | Gemini 2.5 Flash, which the app used, was retired on 1 December 2026. Free limits per day; free use may help to improve Google's products. | Two current models, the second as a backup. Simple messages never reach the AI. |
| [Exchange rates](https://frankfurter.dev) | Free, no key. | Rates of the Reserve Bank for the day of the purchase, with a second source as a backup. |

## Worth doing next

1. Move to Prisma 7 or 8. Version 6 has had no support since November 2026. It works, but gets no more fixes.
2. Replace the Supabase `service_role` key with a new secret key before the old kind ends in 2027.
3. Raise the WhatsApp API version about once a year (`GRAPH_API_VERSION`). The previous one, v21.0, ends on 21 January 2027.
