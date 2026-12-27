// "☕ 45": an expense said with a picture.

import { EXPENSE_CATEGORIES } from '../config/categories.js';

const THINGS = {
  coffee: '☕', tea: '🍵🫖', breakfast: '🍳🥞🥐', lunch: '🥪🥗🌮🌯🥙🍲🍝🍜🍛🥘', pizza: '🍕', burger: '🍔🍟', 'hot dog': '🌭', sushi: '🍣🍱', chicken: '🍗', 'ice cream': '🍦🍨🍧',
  cake: '🎂🍰🧁', sweets: '🍬🍭🍫', donuts: '🍩', beer: '🍺🍻', wine: '🍷🍾', drinks: '🍸🍹🥂🥃', 'cool drink': '🥤🧃', bread: '🍞🥖', milk: '🥛', eggs: '🥚', meat: '🥩🍖',
  fruit: '🍎🍏🍌🍇🍓🍊', vegetables: '🥕🥦🥬🍅', petrol: '⛽', taxi: '🚕🚖', bus: '🚌', train: '🚆🚂', bicycle: '🚲', flight: '✈🛫', hotel: '🏨', electricity: '💡⚡🔌', water: '💧🚰',
  medicine: '💊', haircut: '💇✂', clothes: '👕👗👚', shoes: '👟👠👞', flowers: '💐🌹', gift: '🎁', movie: '🎬🍿', book: '📚📖', 'dog food': '🐶🐕', 'cat food': '🐱🐈',
};
const bare = emoji => emoji.replace(/[\ufe0f\u200d]|\p{Emoji_Modifier}/gu, '');
const WORDS = new Map(Object.entries(THINGS).flatMap(([word, emojis]) => [...emojis].map(emoji => [emoji, word])));

/**
 * The same text with words in the place of its emoji: "☕ 45" is "coffee 45". The one of a category stands for that category.
 * @param {{ emoji?: string, label: string }[]} [custom] - their own categories
 * @returns {string|null} null when there is no emoji that says something
 */
export function spellOut(text, custom = []) {
  const wordFor = emoji => {
    const [first] = bare(emoji);
    return WORDS.get(first) || [...custom, ...EXPENSE_CATEGORIES].find(c => c.emoji && bare(c.emoji).startsWith(first))?.label.toLowerCase();
  };
  let last = null;
  const said = String(text || '').replace(/\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier}|\u200d\p{Extended_Pictographic})*/gu, emoji => {
    const word = wordFor(emoji);
    if (!word || word === last) return ' ';
    last = word;
    return ` ${word} `;
  });
  return last ? said.replace(/[^\S\n]+/g, ' ').trim() : null;
}
