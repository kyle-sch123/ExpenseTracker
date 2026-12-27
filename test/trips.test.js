// The travel logbook: what somebody types about a trip, and what SARS wants to see of it.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { heard, startApp } from './helpers/app.js';

const app = await startApp();

let user;
const newUser = async () => { await app.reset(); user = await app.user({ name: 'Thabo Nkosi' }); };
beforeEach(async () => {
  await newUser();
  app.state.answerAi = () => heard({ intent: 'other' }); // nothing here should need the AI
});
after(() => app.stop());

const inOrder = { orderBy: { createdAt: 'asc' } };
const trips = async () => (await app.prisma.trip.findMany(inOrder)).map(t => [t.km, t.origin, t.destination, t.reason, t.isBusiness ? 'business' : 'private'].map(word => word ?? '-').join(' | '));
const bought = async () => (await app.prisma.receipt.findMany(inOrder)).map(e => `${e.merchant} ${e.total}`);

test('where from, where to and why, in any order', async () => {
  for (const [text, expected] of [
    ['trip 45km from office to sandton for client meeting', '45 | office | sandton | client meeting | business'],
    ['trip office to sandton 45km client meeting', '45 | office | sandton | client meeting | business'],
    ['office to sandton 45km client meeting', '45 | office | sandton | client meeting | business'],
    ['45km office to sandton for client meeting', '45 | office | sandton | client meeting | business'],
    ['trip to sandton 45km, client meeting', '45 | - | sandton | client meeting | business'],
    ['business trip to durban 600km conference', '600 | - | durban | conference | business'],
    ['trip office to sandton 45km and back', '45 | office | sandton and back | - | business'],
    ['private trip to mom 45km', '45 | - | mom | - | private'],
  ]) {
    await newUser();
    await app.say(user, text);
    assert.deepEqual(await trips(), [expected], text);
  }
  await newUser();
  await app.talk(user, [['trip meeting to discuss the budget 30km', 'meeting to discuss the budget', 'where from and where to']]);
});

test('driving between home and work is private for SARS', async () => {
  for (const text of ['trip home to work 20km', 'trip work to home 20km', 'home to work 20km', 'trip from home to work and back 40km', 'trip to work 20km']) {
    await newUser();
    const [answer] = await app.say(user, text);
    assert.match((await trips())[0], /private$/, text);
    assert.match(answer.text, /between home and work is private/, text);
  }
});

test('when nothing says what a trip was for, that is asked and nothing is saved yet', async () => {
  for (const text of ['trip to durban 600km', 'joburg to durban 600km', 'trip to gate 5 30km']) {
    await newUser();
    await app.talk(user, [[text, 'was that for business, or private?']]);
    assert.deepEqual(await trips(), [], text);
  }
  await app.talk(user, [['joburg to durban 600km', 'business, or private'], ['[💼 Business]', '*600 km* for business']]);
  assert.deepEqual(await trips(), ['600 | joburg | durban | - | business']);
});

test('petrol, tolls and parking in the same message are saved too', async () => {
  for (const [text, trip, ...expenses] of [
    ['business trip to sandton 45km petrol 200', '45 | - | sandton | - | business', 'Petrol 200'],
    ['business trip to durban 600km petrol 900 tolls 250', '600 | - | durban | - | business', 'Petrol 900', 'Tolls 250'],
    ['petrol 900 business trip to durban 600km', '600 | - | durban | - | business', 'Petrol 900'],
    ['from office to acme 45km petrol 200', '45 | office | acme | - | business', 'Petrol 200'],
    ['office to acme 45km, petrol 200', '45 | office | acme | - | business', 'Petrol 200'],
    ['trip 45km from office to sandton petrol 200', '45 | office | sandton | - | business', 'Petrol 200'],
    ['trip 45km from office to sandton for client meeting, parking 40', '45 | office | sandton | client meeting | business', 'Parking 40'],
  ]) {
    await newUser();
    await app.say(user, text);
    assert.deepEqual(await trips(), [trip], text);
    assert.deepEqual(await bought(), expenses, text);
  }
  await newUser();
  await app.talk(user, [['trip to durban 600km petrol 900', 'business, or private', '*Petrol*: *R 900.00*'], ['[🏠 Private]', '*600 km* private']]);
  assert.deepEqual([await trips(), await bought()], [['600 | - | durban | - | private'], ['Petrol 900']]);
});

test('a distance that is not driven, or that belongs to a ticket, is no trip', async () => {
  for (const [text, ...expenses] of [['uber to sandton 20km'], ['walk to work 5km'], ['5km run entry 150', '5km Run Entry 150'], ['flight joburg to cape town 1400km 2450', 'Flight Joburg to Cape Town 1400km 2450'], ['coffee to go 45', 'Coffee to Go 45']]) {
    await newUser();
    await app.say(user, text);
    assert.deepEqual([await trips(), await bought()], [[], expenses], text);
  }
});
