// SPDX-License-Identifier: GPL-3.0-only
// "Are you still watching?" (youThereRenderer) response stripping adapted from
// foxi69/youtube-webos (GPL-3.0), f757374cf03ca661f7553f8bf89e5dad9b0d6b9e,
// src/adblock.js (removeYouThere / dropYouThereMessages, via MickLesk and
// webosbrew/youtube-webos#86, #250).

export const ENABLE_YOU_THERE_BLOCK_CONFIG_KEY = 'enableYouThereBlock';

const hasOwn = Object.prototype.hasOwnProperty;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isYouThereMessage(entry) {
  return (
    isPlainObject(entry) &&
    hasOwn.call(entry, 'youThereRenderer') &&
    isPlainObject(entry.youThereRenderer)
  );
}

function dropYouThereMessages(holder) {
  if (
    !isPlainObject(holder) ||
    !hasOwn.call(holder, 'messages') ||
    !Array.isArray(holder.messages) ||
    holder.messages.length === 0
  ) {
    return false;
  }

  const { messages } = holder;
  let hasYouThere = false;
  for (let i = 0; i < messages.length; i += 1) {
    if (isYouThereMessage(messages[i])) {
      hasYouThere = true;
      break;
    }
  }
  if (!hasYouThere) {
    return false;
  }

  holder.messages = messages.filter((entry) => !isYouThereMessage(entry));
  return true;
}

function stripYouThereFromContainer(container) {
  if (!isPlainObject(container)) {
    return false;
  }

  let changed = false;

  if (dropYouThereMessages(container)) {
    changed = true;
  }

  if (
    hasOwn.call(container, 'playerResponse') &&
    dropYouThereMessages(container.playerResponse)
  ) {
    changed = true;
  }

  if (
    hasOwn.call(container, 'watchNextResponse') &&
    dropYouThereMessages(container.watchNextResponse)
  ) {
    changed = true;
  }

  return changed;
}

// YouTube TV delivers the "Are you still watching?" idle pause prompt as a
// `youThereRenderer` entry inside `messages[]` on /youtubei/v1/player,
// /youtubei/v1/next, and wrapped player/watch-next payloads. Stripping only
// those entries preserves every unrelated message and leaves empty arrays valid.
export function stripYouTherePrompts(value) {
  if (Array.isArray(value)) {
    let changed = false;
    for (let i = 0; i < value.length; i += 1) {
      if (stripYouThereFromContainer(value[i])) {
        changed = true;
      }
    }
    return changed;
  }

  return stripYouThereFromContainer(value);
}
