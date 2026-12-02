import type { NormalizedDimensions, SessionStatus } from '../../shared';

export const BOT_COMMANDS = [
  { command: 'new', description: 'Start a new image request' },
  { command: 'done', description: 'Finish sending inputs and generate' },
  { command: 'cancel', description: 'Cancel the open request' },
  { command: 'status', description: 'Show the status of your latest request' },
  { command: 'history', description: 'Show your previous generations' },
] as const;

export const STAGE_LABELS: Record<SessionStatus, string> = {
  COLLECTING: 'Collecting your inputs',
  FINALIZING: 'Submitted — waiting for analysis',
  ANALYZING: 'Analyzing your inputs',
  WAITING_FOR_CLARIFICATION: 'Waiting for your answer',
  QUEUED: 'Queued for generation',
  GENERATING: 'Generating images',
  COMPLETED: 'Completed',
  PARTIALLY_COMPLETED: 'Partially completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export const msg = {
  help: (welcome: string | null) =>
    `${welcome ? `${welcome}\n\n` : ''}How it works:\n1. /new — start a request\n2. Send text, voice messages, photos or files describing the image (include a size such as "1080x1350" or "50x70cm" if you need one)\n3. /done — I analyze everything and generate the images\n\nAlso: /status, /history, /cancel`,
  blocked: 'Your access to this bot has been blocked.',
  pending: 'Thanks! Your access is waiting for approval by an administrator. You will be able to use the bot once approved.',
  notPrivate: 'Please talk to me in a private chat.',
  sessionStarted: 'New request started. Send me text, voice messages, photos or documents describing what you want. Send /done when you have sent everything.',
  sessionExists: (n: number) => `You already have an open request with ${n} input(s). Send more inputs, /done to generate, or /cancel to discard it.`,
  activeLimit: 'You already have a request being processed. Please wait until it finishes (see /status).',
  quotaReached: (quota: number) => `You have reached today's limit of ${quota} images. Please try again tomorrow.`,
  budgetReached: "You have reached today's usage budget. Please try again tomorrow.",
  pendingLimit: (max: number) => `Too many images are still being generated for you (limit ${max}). Please wait for them to finish.`,
  noSession: 'There is no open request. Send /new to start one.',
  noSessionForInput: 'Send /new first to start a request, then send your inputs.',
  emptySession: 'Your request is still empty. Send at least one description, voice message or image, then /done.',
  alreadyProcessing: 'Your request is already being processed. Use /status to follow it.',
  finalized: (inputs: number, concepts: number) =>
    `Got it — analyzing your ${inputs} input(s). ${concepts > 0 ? `I will generate ${concepts} image${concepts === 1 ? '' : 's'}.` : ''} This can take a few minutes.`,
  queueDelayed: 'Received. Processing is delayed by a temporary problem and will start automatically.',
  firstInputAck: 'Received. Keep sending inputs, then send /done.',
  inputLimit: (max: number) => `This request has reached the limit of ${max} inputs. Send /done to generate or /cancel to start over.`,
  lateInput: 'Your request was already submitted, so this message was not included. Send /new after it finishes to start another.',
  tooLarge: (maxMb: number) => `That file is too large (max ${maxMb} MB). Your request is still open.`,
  unsupported: (what: string) => `Sorry, ${what} is not supported. Supported: text, voice/audio, photos, image files, PDF and text documents. Your request is still open.`,
  downloadFailed: 'I could not download that file from Telegram. Please send it again. Your request is still open.',
  cancelled: (n: number) => `Request cancelled. ${n} input(s) discarded.`,
  cannotCancel: 'Your request is already being processed and cannot be cancelled. Use /status to follow it.',
  rateLimited: 'You are sending messages too quickly. Please slow down.',
  clarification: (q: string) => `${q}`,
  clarificationReceived: 'Thanks — re-analyzing with your answer.',
  analysisDone: (d: NormalizedDimensions, n: number, warnings: string[]) => {
    const size = d.physical
      ? `${round(d.physical.widthMm / 10)}×${round(d.physical.heightMm / 10)} cm (${d.aspectRatio})`
      : d.pixels
        ? `${d.pixels.width}×${d.pixels.height} px (${d.aspectRatio})`
        : `${d.aspectRatio} ${d.orientation}`;
    const w = warnings.slice(0, 3).map((x) => `• ${x}`).join('\n');
    return `Analysis complete. Format: ${size}. Generating ${n} image${n === 1 ? '' : 's'}…${w ? `\n\nNotes:\n${w}` : ''}`;
  },
  noConcepts: 'No image styles are active right now, so nothing could be generated. Please try again later.',
  notConfigured: 'Image generation is temporarily unavailable. The administrators have been notified; please try again later.',
  failed: (reason: string) => `Sorry, your request could not be completed: ${reason}`,
  summary: (ok: number, total: number, failedNames: string[]) =>
    ok === total
      ? `All ${total} image${total === 1 ? ' is' : 's are'} ready.`
      : ok === 0
        ? `Sorry, none of the ${total} images could be generated. You can try again with /new.`
        : `${ok} of ${total} images are ready. Not generated: ${failedNames.join(', ')}.`,
  historyEmpty: 'You have no completed generations yet.',
  historyNotFound: 'That generation could not be found.',
  internalError: 'Sorry, something went wrong while handling that message. Please try again.',
};

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

export function caption(conceptName: string, d: NormalizedDimensions, retried = false): string {
  return `${conceptName} · ${d.aspectRatio}${retried ? ' · retried' : ''}`.slice(0, 1000);
}
