import express from 'express';

/**
 * Take out what no text field has and what would only cause an error further on: zero
 * bytes, half an emoji, and fields with the name of something every object has.
 */
const tidy = (key, value) => {
  if (key in Object.prototype) return undefined;
  return typeof value === 'string' ? value.replaceAll('\u0000', '').toWellFormed() : value;
};

/** Read the JSON of a request. Nothing we talk to sends it packed, and a few kilobytes can unpack to all the memory we have. */
export const readJson = options => express.json({ ...options, inflate: false, reviver: tidy });
