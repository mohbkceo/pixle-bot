import sharp from 'sharp';
import type { CommercialDesignBrief } from '../shared';

const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const order = ['brand', 'headline', 'slogan', 'service', 'contact', 'other'];
const colors: Record<string, string> = {
  yellow: '#ffd644', jaune: '#ffd644', 'أصفر': '#ffd644', gold: '#d9ae58', 'doré': '#d9ae58', 'ذهبي': '#d9ae58',
  black: '#151515', noir: '#151515', 'أسود': '#151515', white: '#faf9f6', blanc: '#faf9f6', 'أبيض': '#faf9f6',
  navy: '#172942', 'bleu marine': '#172942', 'أزرق داكن': '#172942', red: '#b62834', rouge: '#b62834', 'أحمر': '#b62834',
};
function luminance(rgb: string) {
  const channels = [1, 3, 5].map((offset) => parseInt(rgb.slice(offset, offset + 2), 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}
function contrast(a: string, b: string) {
  const aa = luminance(a), bb = luminance(b);
  return (Math.max(aa, bb) + 0.05) / (Math.min(aa, bb) + 0.05);
}

type Logo = { data: Buffer };

/** Compose supplied copy on an intentionally reserved artboard panel using Pango shaping. */
export async function addCommercialCopy(image: Buffer, width: number, height: number, brief: CommercialDesignBrief, logos: Logo[]) {
  const margin = Math.max(8, Math.round(Math.min(width, height) * 0.045));
  const panelHeight = Math.round(height * 0.43);
  const usableWidth = width - margin * 2;
  const usableHeight = panelHeight - margin * 2;
  const rows = [...brief.exactTexts].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
  const rowGap = Math.max(2, Math.round(usableHeight * 0.04));
  const logoWidth = logos.length ? Math.floor(usableWidth * (rows.length ? 0.2 : 0.5)) : 0;
  const textWidth = usableWidth - (logoWidth ? logoWidth + margin : 0);
  const rtl = rows[0]?.language === 'ar';
  const panelTop = height - panelHeight;
  if (usableHeight < 35 || textWidth < 45 || rows.length > 12) throw new Error('The required copy will not fit the raster layout');

  const ratio = (role: string) => ['brand', 'headline'].includes(role) ? 1.6 : 1;
  const heightBudget = (usableHeight - Math.max(0, rows.length - 1) * rowGap) / Math.max(1, rows.reduce((sum, row) => sum + ratio(row.role), 0));
  const palette = brief.preferredColors.map((color) => color.trim().toLowerCase())
    .flatMap((color) => colors[color] ?? (/^#[0-9a-f]{6}$/.test(color) ? color : []));
  const background = palette[0] ?? '#faf9f6';
  const color = [...palette.slice(1), '#151515', '#ffffff'].find((entry) => contrast(entry, background) >= 4.5)
    ?? (luminance(background) > 0.18 ? '#000000' : '#ffffff');
  const panel = await sharp({ create: { width, height: panelHeight, channels: 3, background } }).png().toBuffer();
  const layers: sharp.OverlayOptions[] = [{ input: panel, left: 0, top: panelTop }];
  let y = panelTop + margin;
  for (const row of rows) {
    const rowHeight = Math.floor(heightBudget * ratio(row.role));
    if (rowHeight < 14) throw new Error('The required text would be too small');
    const font = row.language === 'ar' ? 'Noto Sans Arabic' : 'Noto Sans';
    const input = await sharp({ text: {
      text: `<span foreground="${color}" weight="${ratio(row.role) > 1 ? 'bold' : 'normal'}">${escaped(row.value)}</span>`,
      font, width: textWidth, height: rowHeight, rgba: true, align: row.language === 'ar' ? 'right' : 'left', wrap: 'word-char',
    } }).png().toBuffer({ resolveWithObject: true });
    if (input.info.width > textWidth || input.info.height > rowHeight || input.info.height < 8
      || rowHeight / Math.max(1, Math.ceil(row.value.length * 8 / textWidth)) < 12) throw new Error('Required lettering exceeds the available layout');
    layers.push({ input: input.data, top: y + Math.floor((rowHeight - input.info.height) / 2), left: row.language === 'ar'
      ? width - margin - (rtl ? logoWidth && logoWidth + margin : 0) - input.info.width
      : margin + (rtl ? 0 : logoWidth && logoWidth + margin) });
    y += rowHeight + rowGap;
  }
  if (logos.length) {
    const rowsForLogos = Math.min(logos.length, 3);
    const cellHeight = Math.floor(usableHeight / rowsForLogos);
    for (const [index, logo] of logos.slice(0, rowsForLogos).entries()) {
      const resized = await sharp(logo.data).rotate().resize({ width: logoWidth, height: cellHeight - 4, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
      const left = !rows.length ? Math.floor((width - resized.info.width) / 2)
        : rtl ? width - margin - resized.info.width : margin;
      layers.push({ input: resized.data, left, top: panelTop + margin + index * cellHeight + Math.floor((cellHeight - resized.info.height) / 2) });
    }
  }
  const density = (await sharp(image).metadata()).density;
  const result = sharp(image).composite(layers).png();
  return (density && density !== 72 ? result.withMetadata({ density }) : result).toBuffer();
}
