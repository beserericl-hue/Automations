/** A composed cover picture as the one-page PDF a printer takes. KDP and RPI both refuse a PNG. */

import type { CoverGeometry } from './rpi-print.js';

/** The cover as a single-page PDF at exactly the template's size, with the trim marked. */
export async function outsidePdf(png: Buffer, g: Pick<CoverGeometry, 'widthIn' | 'heightIn' | 'edgeIn'> & Partial<CoverGeometry>): Promise<Buffer> {
  const sharp = ((await import('sharp')) as unknown as {
    default: (b: Buffer) => { jpeg(o: object): { toBuffer(): Promise<Buffer> } };
  }).default;
  // JPEG inside the PDF: a 300dpi jacket as PNG is tens of megabytes for no visible gain.
  const jpg = await sharp(png).jpeg({ quality: 92 }).toBuffer();
  const { default: PDFDocument } = await import('pdfkit');
  const W = g.widthIn * 72;
  const H = g.heightIn * 72;
  const doc = new PDFDocument({ size: [W, H], margins: { top: 0, bottom: 0, left: 0, right: 0 }, autoFirstPage: false });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((r) => doc.on('end', () => r()));
  doc.addPage();
  const dict = doc.page.dictionary.data;
  const e = g.edgeIn * 72;
  dict.TrimBox = [e, e, W - e, H - e];
  dict.BleedBox = [0, 0, W, H];
  // The image's rendering intent, set as its dictionary is created: pdfkit writes an image object the
  // moment it is embedded, so it cannot be added afterwards. RPI's preflight otherwise sets it itself
  // and reports "Setting the image's rendering intent" on every cover. Relative colorimetric is the
  // print default for photographic art.
  const ref = doc.ref.bind(doc);
  doc.ref = (data?: Record<string, unknown>) => {
    if (data?.Subtype === 'Image') data.Intent = 'RelativeColorimetric';
    return ref(data);
  };
  doc.image(jpg, 0, 0, { width: W, height: H });
  doc.ref = ref;
  doc.end();
  await done;
  return Buffer.concat(chunks);
}
