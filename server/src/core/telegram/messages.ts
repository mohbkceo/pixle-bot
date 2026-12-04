import type { DesignLocale, NormalizedDimensions, OutputMode, SessionStatus } from '../../shared';
import type { InlineButton } from '../ports';

export const BOT_COMMANDS = [
  { command: 'register', description: 'Enter an authorization key' },
  { command: 'account', description: 'View your daily usage' },
  { command: 'new', description: 'Start a new image request' },
  { command: 'done', description: 'Finish sending inputs and generate' },
  { command: 'cancel', description: 'Cancel the open request' },
  { command: 'status', description: 'Show the status of your latest request' },
  { command: 'history', description: 'Show your previous generations' },
  { command: 'concepts', description: 'Browse commercial design services' },
  { command: 'variants', description: 'Make a similar design' },
  { command: 'help', description: 'Get help with design requests' },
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

const designMessages = {
  en: {
    new: 'New design', history: 'My designs', browse: 'Browse services', help: 'Help',
    intro: 'Describe what you want or send a reference. Add details, then tap Generate designs.',
    received: 'Request received. You can add photos or details, or start the design now.',
    submitted: 'I’m preparing designs for your request.', generate: 'Generate designs', cancel: 'Cancel',
    revision: 'Send the changes you want to make to this design, then tap Generate designs.',
    revise: 'Edit design', similar: 'Similar design', download: 'Download raster',
    generating: (count: number) => `Preparing ${count} design proposal${count === 1 ? '' : 's'}…`,
    ready: (count: number, total: number, name?: string | null) => `${count} of ${total} designs ready${name ? ` for ${name}` : ''}.`,
    labels: { photorealistic_mockup: 'Presentation mockup', flat_design: 'Flat raster artwork', technical_preview: 'Conceptual technical preview' },
    businessName: 'What exact business name should appear on the design?',
    review: 'Please review the lettering before production.',
  },
  fr: {
    new: 'Nouveau design', history: 'Mes designs', browse: 'Voir les services', help: 'Aide',
    intro: 'Décrivez votre projet ou envoyez une référence. Ajoutez vos détails puis appuyez sur Créer les designs.',
    received: 'Demande reçue. Ajoutez des photos ou des détails, ou lancez la création.',
    submitted: 'Je prépare des designs pour votre demande.', generate: 'Créer les designs', cancel: 'Annuler',
    revision: 'Envoyez les modifications souhaitées, puis appuyez sur Créer les designs.',
    revise: 'Modifier le design', similar: 'Design similaire', download: 'Télécharger l’image',
    generating: (count: number) => `Préparation de ${count} proposition${count === 1 ? '' : 's'}…`,
    ready: (count: number, total: number, name?: string | null) => `${count} design(s) sur ${total} disponible(s)${name ? ` pour ${name}` : ''}.`,
    labels: { photorealistic_mockup: 'Maquette en situation', flat_design: 'Visuel à plat', technical_preview: 'Aperçu technique conceptuel' },
    businessName: 'Quel nom exact doit figurer sur le visuel ?',
    review: 'Vérifiez le lettrage avant la production.',
  },
  ar: {
    new: 'تصميم جديد', history: 'تصاميمي', browse: 'تصفح الخدمات', help: 'مساعدة',
    intro: 'اوصف المشروع تاعك ولا ابعث صورة مرجعية. زيد التفاصيل ومن بعد اضغط على ابدأ التصميم.',
    received: 'تم استلام طلبك. تقدر تزيد صور أو تفاصيل، أو تبدأ التصميم مباشرة.',
    submitted: 'جاري تجهيز تصاميم مناسبة لطلبك.', generate: 'ابدأ التصميم', cancel: 'إلغاء',
    revision: 'ابعث التعديلات اللي تحبها، ومن بعد اضغط على ابدأ التصميم.',
    revise: 'تعديل التصميم', similar: 'تصميم مشابه', download: 'تحميل الصورة',
    generating: (count: number) => `جاري تجهيز ${count} من مقترحات التصميم…`,
    ready: (count: number, total: number, name?: string | null) => `تم تجهيز ${count} من ${total} تصاميم${name ? ` لـ ${name}` : ''}.`,
    labels: { photorealistic_mockup: 'معاينة واقعية', flat_design: 'تصميم مسطح', technical_preview: 'معاينة تقنية تصورية' },
    businessName: 'واش هو الاسم بالضبط اللي تحب يبان في التصميم؟',
    review: 'راجع الكتابة قبل الإنتاج.',
  },
} satisfies Record<DesignLocale, { labels: Record<OutputMode, string> } & Record<string, unknown>>;

export function designLocale(language?: string | null, content = ''): DesignLocale {
  if (/\p{Script=Arabic}/u.test(content) || language?.startsWith('ar')) return 'ar';
  if (language?.startsWith('fr') || /\b(je veux|je voudrais|pour une?|enseigne|habillage|bâche|lettres en relief)\b/i.test(content)) return 'fr';
  return 'en';
}

export const designCopy = (locale?: DesignLocale) => designMessages[locale ?? 'en'];

export const onboardingCopy = {
  en: { welcome: 'Welcome to PIXEL. Send your design request or a reference image to get started.', unregistered: 'Welcome to PIXEL. You need authorization to use the design assistant.', pending: 'Your account is waiting for approval.', request: 'Request access', enter: 'Enter Authorization Key', prompt: 'Send your authorization key.', invalid: 'This registration is invalid, expired or already used.', success: 'Your account has been activated. You can now send your first design request.', help: 'Send a design brief, photos, a voice message or a document. Use /done when ready.', contact: 'Contact Administrator', new: 'New Design', start: 'Start Designing', history: 'My Designs', account: 'My Account', helpLabel: 'Help', authorized: 'Account: Authorized', today: 'Today’s generations', remaining: 'Remaining', unlimited: 'Unlimited' },
  fr: { welcome: 'Bienvenue sur PIXEL. Envoyez votre demande ou une image de référence pour commencer.', unregistered: 'Bienvenue sur PIXEL. Une autorisation est nécessaire pour utiliser l’assistant.', pending: 'Votre compte est en attente d’approbation.', request: 'Demander l’accès', enter: 'Saisir la clé d’autorisation', prompt: 'Envoyez votre clé d’autorisation.', invalid: 'Cette inscription est invalide, expirée ou déjà utilisée.', success: 'Votre compte est activé. Vous pouvez envoyer votre première demande.', help: 'Envoyez votre demande, vos photos, un message vocal ou un document. Utilisez /done pour terminer.', contact: 'Contacter l’administrateur', new: 'Nouveau design', start: 'Commencer à créer', history: 'Mes designs', account: 'Mon compte', helpLabel: 'Aide', authorized: 'Compte : autorisé', today: 'Créations du jour', remaining: 'Restant', unlimited: 'Illimité' },
  ar: { welcome: 'مرحبًا بك في PIXEL. أرسل طلب التصميم أو صورة مرجعية للبدء.', unregistered: 'مرحبًا بك في PIXEL. تحتاج إلى إذن لاستخدام مساعد التصميم.', pending: 'حسابك في انتظار الموافقة.', request: 'طلب الوصول', enter: 'إدخال مفتاح التفويض', prompt: 'أرسل مفتاح التفويض.', invalid: 'التسجيل غير صالح أو منتهي الصلاحية أو مستخدم بالفعل.', success: 'تم تفعيل حسابك. يمكنك الآن إرسال طلب التصميم الأول.', help: 'أرسل طلب تصميم أو صورًا أو رسالة صوتية أو مستندًا. استخدم /done عند الانتهاء.', contact: 'التواصل مع المسؤول', new: 'تصميم جديد', start: 'ابدأ التصميم', history: 'تصاميمي', account: 'حسابي', helpLabel: 'المساعدة', authorized: 'الحساب: مُصرَّح به', today: 'تصاميم اليوم', remaining: 'المتبقي', unlimited: 'غير محدود' },
};

export function designMenu(locale?: DesignLocale, registered = false): InlineButton[][] {
  const copy = onboardingCopy[locale ?? 'en'];
  return [
    [{ text: registered ? copy.start : copy.new, callbackData: 'menu:new' }, { text: copy.history, callbackData: 'menu:history' }],
    [{ text: copy.account, callbackData: 'menu:account' }, { text: copy.helpLabel, callbackData: 'menu:help' }],
  ];
}

export function designActions(id: string, locale?: DesignLocale): InlineButton[][] {
  const copy = designCopy(locale);
  return [[{ text: copy.revise, callbackData: `edit:${id}` }, { text: copy.similar, callbackData: `similar:${id}` }],
    [{ text: copy.download, callbackData: `download:${id}` }]];
}
