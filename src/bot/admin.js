// Admin commands: who may use the bot, and is everything working.

import prisma from '../db.js';
import { settings } from '../config/settings.js';
import { todayIn } from '../utils/dates.js';
import { cleanName } from '../utils/text.js';
import { deliverNotices, queueNotice, windowIsOpen } from '../services/notifications.js';
import {
  deleteUser, findByAddress, formerOwner, handOverNumber, isAdmin, listUsers, markWelcomed, normalizeAddress, sameAfterAll, setStatus,
} from '../services/userService.js';
import { sendText, sentThisMonth } from '../services/whatsapp.js';
import { adminHelpText, showAddress, userListText, welcomeText } from './messages.js';

/** Split "approve +27 82 123 4567 Sam" into an address and a name. */
function parseTarget(text) {
  const hidden = text.match(/^([A-Z]{2}\.[A-Za-z0-9.]+)\s*(.*)$/);
  if (hidden) return { address: hidden[1], name: hidden[2].trim() || null };
  const typed = text.match(/^(\+?[\d][\d\s()-]{6,}\d)(?=\D|$)\s*(.*)$/);
  if (!typed) return null;
  let digits = typed[1].replace(/\D/g, '');
  if (/^0\d{9}$/.test(digits)) digits = `27${digits.slice(1)}`; // 082 123 4567
  return { address: digits, name: typed[2].trim() || null };
}

async function approve(ctx, address, name) {
  const user = await setStatus(address, 'active', name);
  // They wrote less than a day ago, so they can be welcomed right away.
  if (!user.welcomed && windowIsOpen(user)) {
    const sent = await sendText(user.phone, welcomeText(user)).catch(() => null);
    if (sent) {
      await markWelcomed(user);
      return ctx.reply(`✅ ${showAddress(user)} can use the bot now. I sent them a welcome message.`);
    }
  }
  return ctx.reply(`✅ ${showAddress(user)} can use the bot now. They get a welcome message when they write to me.`);
}

async function remove(ctx, address) {
  const user = await findByAddress(address);
  if (!user) return ctx.reply(`I don't know ${showAddress({ phone: normalizeAddress(address) })}.`);
  await deleteUser(user);
  return ctx.reply(`🗑️ Removed ${showAddress(user)} and everything stored about them.`);
}

async function status(ctx) {
  const today = todayIn('UTC');
  const [sent, calls, users, heartbeat, failed] = await Promise.all([
    sentThisMonth(),
    prisma.usageDaily.findMany({ where: { date: today, phone: { startsWith: 'ai:' } } }),
    prisma.user.groupBy({ by: ['status'], _count: true }),
    prisma.heartbeat.findUnique({ where: { id: 'health' } }),
    prisma.receipt.count({ where: { reviewReasons: { has: 'no-rate' } } }),
  ]);
  const count = key => users.find(u => u.status === key)?._count || 0;
  const missing = ['GEMINI_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'META_APP_SECRET', 'APP_URL']
    .filter(key => !process.env[key] && !(key === 'APP_URL' && process.env.RENDER_EXTERNAL_URL));
  const minutes = Math.round(process.uptime() / 60);
  return ctx.reply([
    '🩺 *Status*',
    [
      `Up for ${minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`}${process.env.RENDER_GIT_COMMIT ? `, version ${process.env.RENDER_GIT_COMMIT.slice(0, 7)}` : ''}`,
      heartbeat && `Database: ${heartbeat.count} keep-alive writes, last ${Math.max(0, Math.round((Date.now() - heartbeat.lastPingAt) / 60_000))} minutes ago`,
      `Messages sent this month: ${sent} of ${settings.messagesPerMonth}`,
      `AI calls today: ${calls.length ? calls.map(c => `${c.count} on ${c.phone.slice(3)}`).join(', ') : 'none'}`,
      `People: ${count('active')} active, ${count('pending')} waiting`,
      failed > 0 && `${failed} expenses are waiting for an exchange rate`,
    ].filter(Boolean).join('\n'),
    missing.length && `⚠️ Not set: ${missing.join(', ')}`,
  ].filter(Boolean).join('\n\n'));
}

/**
 * Run an admin command.
 * @returns {Promise<boolean>} false when the message is not one
 */
export async function runAdminCommand(ctx, input) {
  const text = input.trim().replace(/^\//, '');
  const verb = text.match(/^[a-z]+/i)?.[0].toLowerCase();
  if (/^(?:users|adminhelp|status)$/i.test(text)) {
    if (verb === 'users') await ctx.reply(userListText(await listUsers()));
    else if (verb === 'adminhelp') await ctx.reply(adminHelpText());
    else await status(ctx);
    return true;
  }
  if (!['approve', 'invite', 'block', 'unblock', 'remove'].includes(verb)) return false;

  const target = parseTarget(text.slice(verb.length).trim());
  if (!target) {
    // "remove category kids" and "remove groceries budget" are ordinary commands.
    if (verb === 'remove' || !['approve', 'invite', 'block', 'unblock'].includes(verb)) return false;
    await ctx.reply(`Which number? For example: *${verb} 27821234567${verb === 'approve' || verb === 'invite' ? ' Sam' : ''}*`);
    return true;
  }
  await act(ctx, verb, target);
  return true;
}

async function act(ctx, verb, { address, name }) {
  if (normalizeAddress(address) === ctx.user.phone) return ctx.reply("That's your own number.");
  if (verb === 'block') {
    const user = await setStatus(address, 'blocked');
    return ctx.reply(`🚫 Blocked ${showAddress(user)}. I no longer answer them.`);
  }
  if (verb === 'remove') return remove(ctx, address);
  return approve(ctx, address, name);
}

/** Buttons under an access request. */
export async function handleAdminAction(ctx, id) {
  const [, verb, address, number] = id.split(':');
  if (!isAdmin(ctx.user) || !['approve', 'block', 'same', 'other'].includes(verb) || !address) return false;
  if (verb === 'same') {
    const user = await sameAfterAll(address, number);
    await ctx.reply(user ? `✅ ${user.name || showAddress(user)} can go on as before.` : '🤷 That was answered before. Send *users* to see everyone.');
    return true;
  }
  if (verb === 'other') await handOverNumber(address, number);
  await act(ctx, verb === 'other' ? 'approve' : verb, { address });
  return true;
}

function requestText(person, former) {
  const name = `*${cleanName(person.name) || 'Someone'}*`;
  if (!former) {
    return {
      body: `👤 ${name} (${showAddress(person)}) wants to use the bot.\n\nOr send *approve ${person.phone}*.`,
      buttons: [{ id: `adm:approve:${person.phone}`, title: '✅ Approve' }, { id: `adm:block:${person.phone}`, title: '🚫 Block' }],
    };
  }
  const known = cleanName(former.name) || showAddress(former);
  return {
    body: `👤 ${name} writes from the number of *${known}* (${showAddress(former)}), but with another WhatsApp account. Old numbers are given to new people, so I show them nothing of ${known} yet. Who is it?`,
    buttons: [
      { id: `adm:same:${person.phone}:${former.phone}`, title: `It is ${known}` }, { id: `adm:other:${person.phone}:${former.phone}`, title: '👤 Somebody new' },
      { id: `adm:block:${person.phone}`, title: '🚫 Block' },
    ],
  };
}

/** Tell the admin that someone wants access. */
export async function announceRequest(person, sender) {
  const [admins, former] = await Promise.all([
    prisma.user.findMany({ where: { role: 'admin', status: 'active', NOT: { id: person.id } } }), formerOwner(sender),
  ]);
  for (const admin of admins) {
    await queueNotice(admin, { kind: 'access', dedupeKey: `access:${person.phone}`, ...requestText(person, former), expiresAt: new Date(Date.now() + 30 * 86_400_000) });
    await deliverNotices(admin, { urgent: 'access' }).catch(err => console.error('[Admin] Notice failed:', err.message));
  }
}
