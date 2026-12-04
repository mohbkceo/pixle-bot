import type { Direction } from './index';

export const print: Direction[] = [
  {
    slug: 'commercial-product-showcase', name: 'Commercial Product Showcase', style: 'hero product editorial',
    materials: ['paper', 'vinyl', 'ink'], activities: ['retail', 'electronics', 'beauty', 'food'],
    keywords: ['product showcase', 'mise en valeur du produit', 'عرض منتج'],
    examples: ['Large-format print showcasing a single product photograph', 'Affiche commerciale centrée sur un produit', 'ملصق كبير يعرض منتج واحد بصورة واضحة'],
    instructions: 'Compose flat artwork around a single dominant, accurate product image with a directional studio shadow inside the artwork. Give the exact product name its own generous reading area and group verified details in a smaller secondary block. Match source color, finish and proportions; leave space around trims and product boundaries. Avoid fabricated labels, repeated objects and detail that will disappear at viewing distance.',
  },
  {
    slug: 'industrial-commercial-advertising', name: 'Industrial Commercial Advertising', style: 'strong equipment hierarchy',
    materials: ['paper', 'vinyl', 'ink'], activities: ['fire protection', 'fire safety', 'industrial', 'equipment', 'maintenance'],
    keywords: ['fire protection', 'protection incendie', 'الحماية من الحرائق'],
    examples: ['Poster for fire protection equipment sales and maintenance', 'Affiche grand format pour la maintenance du matériel incendie', 'تصميم إشهاري لشركة بيع وتركيب وصيانة معدات الحماية من الحرائق'],
    instructions: 'Use a sturdy typography grid with a prominent commercial heading and photo zones for the explicitly named equipment. Separate installation, sales and maintenance with an orderly reading sequence when supplied. Use strong tonal separation for a distant viewer and reserve safety symbols for accurate, authorized applications. Avoid fake certifications, model numbers, performance claims and unrequested emergency symbols.',
  },
  {
    slug: 'structured-service-catalogue', name: 'Structured Service Catalogue', style: 'modular service grid',
    materials: ['paper', 'vinyl', 'ink'], activities: ['services', 'clinic', 'salon', 'maintenance', 'agency'],
    keywords: ['service catalogue', 'catalogue de services', 'كتالوج خدمات'],
    examples: ['Large-format service catalogue for a print agency', 'Catalogue grand format pour prestations de maintenance', 'كتالوج خدمات مطبوع بحجم كبير للصالون'],
    instructions: 'Design a modular service catalogue with a clear header, related services placed in evenly aligned blocks, and one consistent icon or image treatment. Avoid dense paragraphs and make block titles distinct from the service descriptions. Use typographic grouping to convey relationships and make Arabic columns read in the appropriate order. Keep supplied factual details exact and leave services absent from the brief out.',
  },
  {
    slug: 'bold-promotional-artwork', name: 'Bold Promotional Artwork', style: 'large headline and diagonal movement',
    materials: ['paper', 'vinyl', 'ink'], activities: ['retail', 'events', 'food', 'clothing'],
    keywords: ['promotional poster', 'affiche promotionnelle', 'ملصق ترويجي'],
    examples: ['Promotional poster for a weekend retail event', 'Affiche promotionnelle grand format pour un café', 'ملصق ترويجي للمحل بحجم كبير'],
    instructions: 'Anchor the flat graphic with one oversize headline and a simple directional shape that leads to the supplied hero image or offer. Give exact prices and dates isolated space if supplied. Use a limited brand palette, clear spacing and art extending to the visible canvas edge. Avoid starburst clutter, competing headlines, fictitious discounts and presentation frames.',
  },
];

export const banners: Direction[] = [
  {
    slug: 'high-impact-commercial-banner', name: 'High-Impact Commercial Banner', style: 'short long-distance message',
    materials: ['vinyl', 'PVC', 'mesh', 'fabric'], activities: ['retail', 'events', 'services', 'industrial'],
    keywords: ['high-impact banner', 'bâche très lisible', 'بانر واضح من بعيد'],
    examples: ['High-impact advertising banner for a roadside event', 'Bâche publicitaire lisible de loin', 'ديرلي إشهار كبير نعلقو قدام المحل'],
    instructions: 'Divide the wide banner into one dominant message and one compact brand or service area. Use wide readable letterforms, clear figure-ground contrast and long horizontal spacing. Reserve the outer edges for trim and potential finishing, with no simulated grommets in flat artwork. Avoid multiple competing offers or miniature full-width contact lines.',
  },
  {
    slug: 'automotive-advertising-banner', name: 'Automotive Advertising Banner', style: 'angular automotive',
    materials: ['vinyl', 'PVC', 'mesh'], activities: ['automotive', 'auto parts', 'pièces auto', 'قطع الغيار', 'garage'],
    keywords: ['automotive banner', 'bâche pièces auto', 'بانر قطع غيار'],
    examples: ['Advertising banner for a spare parts shop', 'Bâche publicitaire pour pièces automobiles, noir et jaune, 400 × 100 cm', 'بانر لمحل قطع الغيار بمقاس 400 × 100 cm'],
    instructions: 'Build a long horizontal automotive identity with a heavy readable name and disciplined angular accents. Separate brand, services and any authorized logos into a clear left-to-right or right-to-left sequence. Use only product shapes and manufacturing marks actually provided or explicitly requested. Maintain the requested ratio and deliver a flat edge-to-edge composition with no wall, folds or metallic effects that obscure words.',
  },
  {
    slug: 'retail-promotional-banner', name: 'Retail Promotional Banner', style: 'offer-driven retail',
    materials: ['vinyl', 'PVC', 'fabric'], activities: ['retail', 'clothing', 'boutique', 'supermarket'],
    keywords: ['retail banner', 'bâche promotion magasin', 'بانر ترويجي للمحل'],
    examples: ['Retail advertising banner for a clothing store opening', 'Bâche publicitaire promotionnelle pour une boutique', 'بانر ترويجي لافتتاح محل الملابس'],
    instructions: 'Make the approved offer or opening message the visual anchor in a single large panel. Support it with the exact store name and one product cluster if relevant. Use a stable reading flow and keep approved dates or conditions legible. Render flat artwork with safe margins and no made-up discount, product availability or phone number.',
  },
  {
    slug: 'corporate-advertising-banner', name: 'Corporate Advertising Banner', style: 'restrained identity-led',
    materials: ['vinyl', 'PVC', 'fabric'], activities: ['corporate', 'office', 'logistics', 'events'],
    keywords: ['corporate banner', 'bâche institutionnelle', 'بانر تعريفي للشركة'],
    examples: ['Corporate advertising banner for a logistics company', 'Bâche institutionnelle pour un salon professionnel', 'بانر تعريفي للشركة في معرض'],
    instructions: 'Construct a disciplined horizontal baseline linking a clear wordmark lockup with a single approved descriptor. Use subtle alignment rules, a restrained graphic motif derived from the supplied identity and generous uninterrupted quiet space. Keep any bilingual groups visually equivalent without changing their reading directions. Avoid overlaid contact blocks, artificial fabric texture and ornamental framing.',
  },
];

export const plaques: Direction[] = [
  {
    slug: 'luxury-gold-mirror-plaque', name: 'Luxury Gold Mirror Plaque', style: 'polished luxury frame',
    materials: ['acrylic', 'mirror gold', 'brass', 'LED'], activities: ['boutique', 'fashion', 'beauty', 'hospitality'],
    keywords: ['gold mirror plaque', 'plaque miroir doré', 'بلاكة ذهبية'],
    examples: ['Gold mirror plaque for a beauty boutique', 'Plaque en plexiglas blanc avec miroir doré et LED', 'نحب بلاكة ذهبية تضي بالليل لمحل الملابس'],
    instructions: 'Use a restrained mirror-polished frame or raised wordmark on a smooth acrylic base. Show realistic specular transitions, rounded enclosure depth where applicable and balanced typography with a clear focal point. When requested, diffuse integrated LEDs behind the plate with credible wall bounce and neat standoffs. Use a shallow three-quarter wall view with no exaggerated gilding or floating parts.',
  },
  {
    slug: 'minimal-corporate-plaque', name: 'Minimal Corporate Plaque', style: 'quiet professional wayfinding',
    materials: ['acrylic', 'aluminium', 'stainless steel'], activities: ['office', 'clinic', 'law', 'corporate'],
    keywords: ['office plaque', 'plaque de bureau', 'بلاكة مكتب'],
    examples: ['Minimal office plaque with an exact company name', 'Plaque professionnelle pour un cabinet', 'بلاكة مكتب بسيطة بالاسم فقط'],
    instructions: 'Design a plain office identification plate with a consistent baseline, compact logo and clear spacing. Use satin metal or matte acrylic, small concealed fixings or aligned fasteners, and the exact designation supplied. Frame a front-facing corridor detail with short mounting shadows. Avoid unnecessary iconography, ornate borders and irrelevant building details.',
  },
  {
    slug: 'illuminated-acrylic-plaque', name: 'Illuminated Acrylic Plaque', style: 'diffused edge illumination',
    materials: ['acrylic', 'LED', 'mirror gold'], activities: ['salon', 'retail', 'hospitality', 'restaurant'],
    keywords: ['edge-lit plaque', 'plaque plexiglas led', 'بلاكة تضي'],
    examples: ['Edge-lit acrylic plaque for a salon', 'Nhab une plaque plexiglas avec LED', 'بلاكة تضي بالليل بأكريليك أبيض'],
    instructions: 'Build a layered plaque with a diffusing acrylic core, clean perimeter illumination and a face or overlay that keeps text comfortably readable. Show the real plate thickness, fastener placement and even falloff onto the installation wall. Use ambient light to retain acrylic color while showing the optical effect. Avoid visible LED points, white clipping and unsupported clear parts.',
  },
  {
    slug: 'professional-business-identity-plaque', name: 'Professional Business Identity Plaque', style: 'layered brand and descriptor',
    materials: ['acrylic', 'glass', 'aluminium', 'stainless steel'], activities: ['office', 'studio', 'clinic', 'services'],
    keywords: ['business identity plaque', 'plaque identité professionnelle', 'لوحة تعريفية للشركة'],
    examples: ['Business identity plaque for a design studio', 'Plaque professionnelle bilingue avec logo', 'لوحة تعريفية للشركة باللوغو والاسم'],
    instructions: 'Organize a professional plaque into a primary logo area and a readable secondary descriptor using careful bilingual alignment. Use transparent or satin acrylic on a layered backing with discreet spacers that reveal actual material depth. Make the wall and attachment shadows consistent across the composition. Avoid tiny directory text and placeholder job titles presented as facts.',
  },
];

export const general: Direction[] = [
  {
    slug: 'general-commercial-design', name: 'General Commercial Design', style: 'adaptable commercial identity',
    materials: [], activities: [],
    keywords: ['commercial design', 'design commercial', 'تصميم تجاري'],
    examples: ['I need a commercial design but I am not sure what style', 'Je voudrais un design commercial mais je ne sais pas quel style', 'نحب تصميم تجاري ومازال ما اخترتش الشكل'],
    modes: ['flat_design', 'photorealistic_mockup', 'technical_preview'],
    instructions: 'Resolve the brief into a single adaptable commercial composition with a clear brand zone, balanced typography and an identifiable subject. Use a flat artboard for printed or unspecified uses, or a restrained believable environment when installation is explicitly requested. Prefer generous open space and only the necessary graphic elements. Omit unsupported company facts, extra slogans, arbitrary materials and contact information.',
  },
];
