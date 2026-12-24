// Single place for notifications: activity log + live UI + Discord bot + messaging channels.
import { logEvent } from './db.js';
import { broadcast } from './ui.js';
import { sendDiscord } from './discord.js';
import { sendChannels } from './channels.js';

/**
 * @param {string} text Markdown (Discord-flavoured).
 * @param {{hostId?: string, level?: 'info'|'warn'|'error', approval?: object, quiet?: boolean, always?: boolean}} opts
 *   quiet: log + UI only, no messages. always: also send to channels that only want problems.
 */
export function notify(text, { hostId = null, level = 'info', approval = null, quiet = false, always = false } = {}) {
  const event = logEvent(hostId, level, text);
  broadcast({ type: 'event', event });
  if (quiet) return;
  sendDiscord(text, approval).catch((e) => console.error('discord:', e.message));
  sendChannels(text, { level, approval, always });
}
