import type { Direction } from './index';

export const storefront: Direction[] = [
  {
    slug: 'modern-architectural-storefront', name: 'Modern Architectural Storefront', style: 'modern architectural', styleTags: ['moderne', 'عصرية'],
    materials: ['aluminium', 'acrylic', 'glass', 'wood'], activities: ['electronics', 'phone shop', 'clothing', 'pharmacy', 'retail'],
    keywords: ['architectural storefront', 'façade architecturale', 'واجهة عصرية'],
    examples: ['Modern storefront for a phone shop', 'Façade sobre pour une pharmacie', 'ديرلي واجهة عصرية لمحل هواتف'],
    instructions: 'Organize a contemporary storefront around a continuous sign band and clearly visible entry. Align composite fascia, glazing and pin-mounted letters with the mullions and existing openings. Use softly directional daylight to expose clean panel joints and contact shadows. Frame the whole street-facing bay at pedestrian height, keeping surrounding architecture legible.',
  },
  {
    slug: 'luxury-boutique-facade', name: 'Luxury Boutique Facade', style: 'luxury boutique', styleTags: ['luxe', 'modern', 'moderne', 'عصرية', 'فاخر'],
    materials: ['wood', 'brass', 'mirror gold', 'glass', 'stone'], activities: ['clothing', 'boutique', 'jewelry', 'beauty'],
    keywords: ['luxury facade', 'boutique de luxe', 'واجهة فاخرة'],
    examples: ['Luxury shopfront for a jewellery boutique', 'Façade de boutique avec bois et doré', 'نحب واجهة عصرية لمحل ملابس نسائية بالذهبي والخشب'],
    instructions: 'Create a boutique frontage with a quiet focal point above a recessed entrance and finely spaced wordmark. Use restrained metallic letters on a tactile stone or timber fascia with compatible warm accents. Preserve window display visibility and maintain symmetry where openings permit. Use controlled twilight reflections and small warm highlights on the metal, with no theatrical glow or heavy ornament.',
  },
  {
    slug: 'high-visibility-commercial-facade', name: 'High-Visibility Commercial Facade', style: 'bold roadside',
    materials: ['aluminium', 'acrylic', 'vinyl'], activities: ['automotive', 'retail', 'hardware', 'supermarket'],
    keywords: ['high visibility frontage', 'façade visible de loin', 'واجهة واضحة من بعيد'],
    examples: ['Roadside storefront for a parts shop', 'Façade bien visible pour un supermarché', 'واجهة واضحة من بعيد لمحل قطع الغيار'],
    instructions: 'Build a wide, road-readable fascia with a bold primary wordmark and compact secondary service strip. Align high-contrast lettering above entries and assign graphics to opaque surfaces so glazing stays useful. Show robust boxed or panel-mounted signage with subtle edge depth. Use an oblique street-level view to demonstrate legibility from an approach without introducing billboard clutter.',
  },
  {
    slug: 'wood-slats-integrated-led', name: 'Wood Slats & Integrated LED', style: 'warm slatted architecture', styleTags: ['modern', 'moderne', 'عصرية'],
    materials: ['wood', 'LED', 'acrylic', 'mirror gold', 'brass'], activities: ['clothing', 'boutique', 'restaurant', 'salon'],
    keywords: ['wood slats', 'tasseaux bois', 'شرائح خشب'],
    examples: ['Wood slat shopfront with warm LED signage', 'Façade à tasseaux bois et LED intégrées', 'واجهة بشرائح خشب وضوء دافي لمحل الملابس'],
    instructions: 'Use a repeating vertical timber screen with a visually continuous attachment plane behind raised letters. Integrate concealed warm LEDs in recesses or behind lettering and limit each light halo to the slats it illuminates. Keep a broad, readable wordmark across the rhythm of the battens, with support rails and divisions aligned to existing doors. Balance dusk exposure so dark wood grain and the letter edges remain visible.',
  },
];

export const illuminated: Direction[] = [
  {
    slug: 'premium-led-lightbox', name: 'Premium LED Lightbox', style: 'uniform edge-to-edge',
    materials: ['LED', 'acrylic', 'aluminium'], activities: ['pharmacy', 'retail', 'clinic', 'hotel'],
    keywords: ['lightbox', 'caisson lumineux', 'صندوق مضيء'],
    examples: ['Illuminated sign lightbox for a pharmacy', 'Enseigne lumineuse en caisson pour un hôtel', 'صندوق مضيء ولافتة مضيئة لمحل'],
    instructions: 'Design a slim fabricated lightbox with an even translucent acrylic face, legible masked graphics and a narrow aluminium return. Set the wordmark centrally with clear edges and distinguish front emission from wall bounce. Show the housing, brackets or standoffs in a shallow three-quarter dusk view. Keep the face below clipping and avoid hotspots or exposed diodes.',
  },
  {
    slug: 'halo-backlit-signage', name: 'Halo Backlit Signage', style: 'soft architectural halo',
    materials: ['LED', 'aluminium', 'stainless steel', 'acrylic'], activities: ['hotel', 'beauty', 'office', 'restaurant'],
    keywords: ['halo sign', 'rétroéclairée', 'إضاءة خلفية'],
    examples: ['Halo sign for a restaurant reception', 'Enseigne lumineuse à halo rétroéclairé', 'لافتة مضيئة بإضاءة خلفية لمطعم'],
    instructions: 'Place opaque channel letters slightly off a matte substrate so indirect LEDs produce a narrow graduated halo. Keep the faces visibly unlit, with a subtle rim reflection and dark returns. Space tight letter pairs to keep their light fields distinct and show clear standoff logic. Use a low-light close view with sufficient ambient exposure to read the mounting surface.',
  },
  {
    slug: 'front-lit-commercial-sign', name: 'Front-Lit Commercial Sign', style: 'bright face-lit',
    materials: ['LED', 'acrylic', 'aluminium'], activities: ['retail', 'automotive', 'food', 'pharmacy'],
    keywords: ['face lit', 'éclairage frontal', 'إضاءة أمامية'],
    examples: ['Illuminated sign with bright front-lit letters', 'Enseigne lumineuse à lettres éclairées par la face', 'لافتة مضيئة بحروف وإضاءة أمامية'],
    instructions: 'Use separately fabricated face-lit channel letters with translucent faces and opaque returns. Choose broad stroke forms that stay identifiable at distance, balance the letter brightness against the fascia and show compact wiring exits where visible. Frame the front elevation from slightly below. Avoid a glowing rectangular background, washed typography and inconsistent letter luminance.',
  },
  {
    slug: 'modern-neon-identity', name: 'Modern Neon Identity', style: 'expressive continuous line',
    materials: ['LED', 'acrylic', 'neon'], activities: ['cafe', 'restaurant', 'salon', 'entertainment'],
    keywords: ['neon', 'néon flexible', 'نيون'],
    examples: ['Neon sign for a coffee bar', 'Enseigne lumineuse en néon flexible', 'نيون لمقهى مع لافتة مضيئة'],
    instructions: 'Develop a single-line identity from bendable LED neon with deliberate tube joins and practical bend radii. Preserve the visual continuity of any script without fusing separate Arabic glyph groups. Seat the tube on a discreet carrier following the mark, with restrained color spill and a plausible lead wire. Compose an intimate interior view and keep highlights below white blowout.',
  },
];

export const lettering: Direction[] = [
  {
    slug: 'corporate-dimensional-lettering', name: 'Corporate Dimensional Lettering', style: 'precise corporate',
    materials: ['acrylic', 'aluminium', 'stainless steel', 'PVC'], activities: ['office', 'delivery', 'logistics', 'corporate'],
    keywords: ['wall logo', 'logo mural', 'لوغو على الحائط'],
    examples: ['Wall logo in raised letters for a courier', 'Je veux des lettres en relief sur un mur blanc', 'حروف بارزة ولوغو على الحائط لمكتب التوصيل'],
    instructions: 'Mount the supplied wordmark and emblem directly on the specified wall as individually fabricated relief elements. Preserve the logo contour and original kerning, using controlled extrusion and clean returns. Show the material depth with grazing daylight and short consistent mounting shadows. Use a near-frontal view that reveals thickness without over-distorting letter proportions.',
  },
  {
    slug: 'brushed-stainless-steel', name: 'Brushed Stainless Steel', style: 'directional satin metal',
    materials: ['stainless steel'], activities: ['office', 'engineering', 'clinic', 'industrial'],
    keywords: ['brushed steel', 'inox brossé', 'ستانلس ستيل'],
    examples: ['Raised letters in brushed stainless steel for an engineering office', 'Lettres en relief en inox brossé', 'حروف بارزة بالستانلس ستيل لمكتب'],
    instructions: 'Render laser-cut or fabricated stainless forms with directional fine brushing that stays consistent from letter to letter. Use satin reflections, firm bevel edges and small recessed shadows over the wall. Keep a clinical typographic rhythm, generous spacing and crisp marks, framed with a shallow lateral angle. Avoid chrome-like mirror reflections and heavy dark outlines.',
  },
  {
    slug: 'luxury-mirror-gold', name: 'Luxury Mirror Gold', style: 'jewel-like polished relief',
    materials: ['mirror gold', 'brass', 'acrylic', 'stainless steel'], activities: ['jewelry', 'fashion', 'boutique', 'beauty'],
    keywords: ['mirror gold letters', 'lettres miroir doré', 'حروف ذهبية'],
    examples: ['Gold mirror raised letters for a salon', 'Lettres en relief en miroir doré pour une boutique', 'ديرلي حروف بارزة بالذهبي'],
    instructions: 'Create individually mounted premium letters with polished metal or mirror-acrylic faces and finely defined sidewalls. Use a few broad, believable reflection zones to outline the typography without interrupting recognition. Pair the wordmark with a quiet matte wall and restrained framing. Avoid metallic decoration beyond the brand and keep each letter aligned on its intended baseline.',
  },
  {
    slug: 'matte-acrylic-identity', name: 'Matte Acrylic Identity', style: 'quiet matte color',
    materials: ['acrylic', 'PVC'], activities: ['studio', 'clinic', 'retail', 'office'],
    keywords: ['matte acrylic', 'acrylique mat', 'أكريليك مطفي'],
    examples: ['3D letters in matte acrylic for a studio', 'Lettres en relief en acrylique mat', 'حروف بارزة بأكريليك مطفي لعيادة'],
    instructions: 'Use solid, matte acrylic or PVC shapes with faithful brand colors, flat faces and cleanly cut edges. Use flush mounts or minimal standoffs and communicate depth through soft directional shadows rather than specular glare. Keep geometry crisp and negative space intentional, with a clean wall and close, level crop. Do not add shine, metal trim or unrequested lighting.',
  },
];

export const glass: Direction[] = [
  {
    slug: 'minimal-frosted-glass', name: 'Minimal Frosted Glass', style: 'translucent privacy band',
    materials: ['frosted vinyl', 'glass', 'vinyl'], activities: ['pharmacy', 'clinic', 'office', 'salon'],
    keywords: ['frosted glass', 'dépoli', 'زجاج مصنفر'],
    examples: ['Frosted glass window branding for a clinic', 'Habillage vitrine pour une pharmacie', 'زجاج مصنفر لواجهة عيادة'],
    instructions: 'Place a translucent frost band over the privacy zone, aligning its edges across contiguous panes. Use a reversed clear logo or small opaque lettering with strong contrast. Preserve brighter glass above the band, hardware and frame breaks, and show realistic softened interior forms. Use daylight and a near-elevation view so film placement and transparency read clearly.',
  },
  {
    slug: 'full-window-branding', name: 'Full Window Branding', style: 'immersive modular window graphics',
    materials: ['vinyl', 'glass', 'printed film'], activities: ['retail', 'fitness', 'electronics', 'showroom'],
    keywords: ['full window branding', 'couverture vitrine', 'طباعة كاملة على الزجاج'],
    examples: ['Full window branding for an electronics showroom', 'Habillage vitrine intégral pour une salle de sport', 'طباعة كاملة على الزجاج لمحل إلكترونيات'],
    instructions: 'Build a coherent large-scale window graphic across multiple panes with independent panel crops. Locate the main image and headline so neither falls on a mullion or doorway. Keep glazing hardware operative and respect actual panel edges. Show printed film with a restrained satin finish and subtle street reflections without making the window look like a solid masonry wall.',
  },
  {
    slug: 'perforated-window-advertising', name: 'Perforated Window Advertising', style: 'daytime one-way vision',
    materials: ['perforated vinyl', 'glass', 'vinyl'], activities: ['clinic', 'retail', 'showroom', 'fitness'],
    keywords: ['one-way vision', 'microperforé', 'فينيل مثقب'],
    examples: ['One-way vision window graphics for a gym', 'Habillage vitrine microperforé pour un showroom', 'فينيل مثقب على زجاج المحل'],
    instructions: 'Use one-way-view perforated film in selected panes with simple imagery and robust headline weight for reduced contrast. Keep visual perforations fine and consistent when visible nearby, avoiding a moiré pattern. Preserve exterior glare, mullions and lighting differences that make daytime privacy work. Present a slightly offset exterior view with untreated panes as context.',
  },
  {
    slug: 'elegant-vinyl-graphics', name: 'Elegant Vinyl Graphics', style: 'selective cut-vinyl accents',
    materials: ['vinyl', 'glass'], activities: ['boutique', 'cafe', 'salon', 'restaurant'],
    keywords: ['cut vinyl', 'vinyle découpé', 'فينيل مقصوص'],
    examples: ['Cut vinyl window branding for a cafe', 'Habillage vitrine en vinyle découpé pour un salon', 'فينيل مقصوص على زجاج المحل'],
    instructions: 'Arrange cut vinyl as small, deliberate marks on otherwise clear glazing, preserving the interior display. Follow window geometry and give each line of typography sufficient open space from edges, handles and nearby objects. Render a thin adhesive layer and natural background reflections. Avoid tiny isolated islands and continuous opaque coverage.',
  },
];

export const cladding: Direction[] = [
  {
    slug: 'modern-industrial-facade', name: 'Modern Industrial Facade', style: 'rugged modular',
    materials: ['alucobond', 'aluminium', 'steel'], activities: ['industrial', 'automotive', 'warehouse', 'logistics'],
    keywords: ['industrial cladding', 'bardage industriel', 'واجهة صناعية'],
    examples: ['Industrial Alucobond facade for a workshop', 'Bardage Alucobond pour un atelier', 'واجهة ألوكوبوند لورشة سيارات'],
    compatible: ['storefront'],
    instructions: 'Use durable composite cassettes to frame loading and customer bays while keeping the central brand zone visible. Lay out panel joints along structural lines, showing plausible corner returns and breaks at openings. Use daylight with restrained brushed reflections; preserve the building envelope and ground plane. Avoid introducing fake vents, oversized panels or decorative structural changes.',
  },
  {
    slug: 'architectural-panel-lines', name: 'Architectural Panel Lines', style: 'ordered linear geometry',
    materials: ['alucobond', 'aluminium'], activities: ['office', 'retail', 'showroom', 'clinic'],
    keywords: ['panel lines', 'joints de panneaux', 'فواصل الألواح'],
    examples: ['Composite cladding with narrow panel lines', 'Panneaux composites avec joints fins', 'الواح ألوكوبوند بفواصل دقيقة'],
    compatible: ['storefront'],
    instructions: 'Design an orderly field of folded composite panels using a controlled seam rhythm and thin reveals. Align the modular grid around openings with full-looking cut margins, avoiding a seam through the wordmark. Use diffused light and subtle shadow within each reveal to distinguish planes. Show enough elevation and return to demonstrate the design through corners.',
  },
  {
    slug: 'premium-black-alucobond', name: 'Premium Black Alucobond', style: 'minimal dark composite',
    materials: ['alucobond', 'aluminium', 'mirror gold'], activities: ['boutique', 'automotive', 'hotel', 'office'],
    keywords: ['black alucobond', 'alucobond noir', 'ألوكوبوند أسود'],
    examples: ['Black Alucobond cladding on an auto showroom', 'Façade Alucobond noir et doré', 'واجهة ألوكوبوند أسود وذهبي'],
    compatible: ['storefront'],
    instructions: 'Create a continuous premium panel field with low-sheen finish, dark by default if no palette is supplied. Use restrained high-contrast lettering and precise returns around existing openings. Add soft sky reflection so the surface retains detail in shadows; reveal restrained metal highlights without mirror glare. Frame one architectural bay from across the street.',
  },
  {
    slug: 'two-tone-commercial-cladding', name: 'Two-Tone Commercial Cladding', style: 'asymmetric color zoning',
    materials: ['alucobond', 'aluminium'], activities: ['retail', 'restaurant', 'electronics', 'automotive'],
    keywords: ['two-tone cladding', 'bardage bicolore', 'الواح بلونين'],
    examples: ['Two-tone Alucobond cladding framing a retail entry', 'Bardage Alucobond bicolore', 'واجهة ألوكوبوند بألواح بلونين'],
    compatible: ['storefront'],
    instructions: 'Use two supplied or complementary finishes to mark functional zones, with the secondary finish framing the entry or sign band. Change finishes at cassette boundaries, around intentional architectural breaks, and keep seams parallel to plausible supporting members. Use short sun-cast shadows to reveal volume. Avoid random checkerboards or wrapping colors across glazing.',
  },
];
