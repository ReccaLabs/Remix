import { parentPort, workerData } from 'node:worker_threads';
import {
  degrees,
  EncryptedPDFError,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFInvalidObject,
  PDFName,
  PDFStream,
  rgb,
  StandardFonts,
  type PDFObject,
  type PDFPage,
} from '@cantoo/pdf-lib';

/**
 * Runs in its own thread (see tute-pdf.ts): parses a PDF that somebody uploaded, removes what could
 * act by itself, and optionally draws a watermark. Node loads this file directly in tests and
 * development, so it imports packages only and uses no syntax that needs compiling.
 */
export interface TutePdfJob {
  pdf: Uint8Array;
  /** Plain ASCII. Absent = only check and clean. */
  watermark?: string;
}
export type TutePdfReply = { pdf: Uint8Array } | { refused: 'unreadable' | 'password' };

/** Scripts, launched programs, form posts and media players have no place in a tute. */
const ACTIVE_ACTIONS = new Set([
  '/JavaScript',
  '/Launch',
  '/SubmitForm',
  '/ImportData',
  '/Rendition',
  '/RichMediaExecute',
  '/Movie',
  '/Sound',
  '/GoToE',
  // Opens a file elsewhere; a network path makes Windows send the reader's login there.
  '/GoToR',
]);
const ACTIVE_KEYS = [
  'AA',
  'OpenAction',
  'JavaScript',
  'JS',
  'EmbeddedFiles',
  'EF',
  'AF',
  'XFA',
  'RichMediaContent',
  'RichMediaSettings',
].map((k) => PDFName.of(k));

function disarm(object: PDFObject, depth = 0): void {
  // No honest file nests this deep, and what is not looked at must not pass.
  if (depth > 200) throw new Error('Nested too deep');
  // Bytes pdf-lib could not read and would write back unchanged, scripts included.
  if (object instanceof PDFInvalidObject) throw new Error('Unreadable object');
  if (object instanceof PDFStream) disarm(object.dict, depth + 1);
  else if (object instanceof PDFArray) for (const item of object.asArray()) disarm(item, depth + 1);
  else if (object instanceof PDFDict) {
    for (const key of ACTIVE_KEYS) object.delete(key);
    // `lookup`: the type may be stored elsewhere in the file and only referred to here.
    const action = object.lookup(PDFName.of('S'));
    if (action instanceof PDFName && ACTIVE_ACTIONS.has(action.toString())) {
      for (const [key] of object.entries()) object.delete(key);
      return;
    }
    for (const [, value] of object.entries()) disarm(value, depth + 1);
  }
}

/**
 * Where a point of the page as a reader sees it (from the bottom left, upright) lies in the page's
 * own coordinates, which ignore `/Rotate`.
 */
function upright(page: PDFPage) {
  const box = page.getCropBox();
  const turn = ((page.getRotation().angle % 360) + 360) % 360;
  const sideways = turn === 90 || turn === 270;
  return {
    turn,
    width: sideways ? box.height : box.width,
    height: sideways ? box.width : box.height,
    at: (u: number, v: number) => {
      const [x, y] =
        turn === 90
          ? [box.width - v, u]
          : turn === 180
            ? [box.width - u, box.height - v]
            : turn === 270
              ? [v, box.height - u]
              : [u, v];
      return { x: box.x + x, y: box.y + y };
    },
  };
}

async function run({ pdf, watermark }: TutePdfJob): Promise<TutePdfReply> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf, { updateMetadata: false });
    if (doc.isEncrypted) return { refused: 'password' };
    if (doc.getPageCount() < 1) return { refused: 'unreadable' };
  } catch (error) {
    return { refused: error instanceof EncryptedPDFError ? 'password' : 'unreadable' };
  }
  for (const [, object] of doc.context.enumerateIndirectObjects()) disarm(object);

  if (watermark) {
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const color = rgb(0.35, 0.38, 0.47);
    for (const page of doc.getPages()) {
      const { width, height, turn, at } = upright(page);
      // Across the page, from corner to corner, light enough to read through.
      const slope = Math.atan2(height, width);
      const diagonal = Math.hypot(width, height);
      const size = Math.min((diagonal * 0.72) / font.widthOfTextAtSize(watermark, 1), height / 8);
      const half = font.widthOfTextAtSize(watermark, size) / 2;
      const [cos, sin] = [Math.cos(slope), Math.sin(slope)];
      const drop = size * 0.35;
      page.drawText(watermark, {
        ...at(width / 2 - half * cos + drop * sin, height / 2 - half * sin - drop * cos),
        size,
        font,
        color,
        opacity: 0.14,
        rotate: degrees((slope * 180) / Math.PI + turn),
      });
      // And small but clear along the bottom edge, for prints and photos.
      const small = Math.min(8, (width * 0.9) / font.widthOfTextAtSize(watermark, 1));
      page.drawText(watermark, {
        ...at((width - font.widthOfTextAtSize(watermark, small)) / 2, 8),
        size: small,
        font,
        color,
        opacity: 0.75,
        rotate: degrees(turn),
      });
    }
  }
  return { pdf: await doc.save({ updateFieldAppearances: false }) };
}

void run(workerData as TutePdfJob)
  .catch((): TutePdfReply => ({ refused: 'unreadable' }))
  .then((reply) => parentPort?.postMessage(reply));
