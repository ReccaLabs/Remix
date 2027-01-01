import { deflateSync } from 'node:zlib';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  degrees,
} from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { looksLikePdf, rewritePdf, TutePdfError, tuteWatermark } from './tute-pdf';

const MARK = 'Nimali Perera - BR-1042 - 077 xxx 4521';

async function sample(change: (doc: PDFDocument) => void = () => undefined): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const angle of [0, 90]) {
    const page = doc.addPage([595, 842]);
    page.drawText('Q1. Define wavelength.', { x: 50, y: 700, size: 12, font });
    page.setRotation(degrees(angle));
  }
  change(doc);
  return Buffer.from(await doc.save());
}

/** The text drawn on each page (pdf-lib writes it as hex strings). */
async function pageTexts(pdf: Buffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdf);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? contents.asArray().map((ref) => doc.context.lookup(ref))
        : [contents];
    const code = streams
      .map((s) =>
        s instanceof PDFRawStream
          ? Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')
          : '',
      )
      .join('\n');
    return [...code.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)]
      .map((m) => Buffer.from(m[1] ?? '', 'hex').toString('latin1'))
      .join('|');
  });
}
/** Everything in the file, as text. */
async function objectsOf(pdf: Buffer): Promise<string> {
  const doc = await PDFDocument.load(pdf);
  return doc.context
    .enumerateIndirectObjects()
    .map(([, o]) => o.toString())
    .join('\n');
}
const refusal = async (pdf: Buffer, limits = {}) => {
  const error = await rewritePdf({ pdf }, limits).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TutePdfError);
  return (error as TutePdfError).reason;
};

describe('tute PDFs', () => {
  it('marks every page twice and keeps what was there', async () => {
    for (const text of await pageTexts(await rewritePdf({ pdf: await sample(), watermark: MARK })))
      expect(text).toBe(`Q1. Define wavelength.|${MARK}|${MARK}`);
  });

  it('adds nothing when it only checks', async () => {
    const clean = await rewritePdf({ pdf: await sample() });
    expect(looksLikePdf(clean)).toBe(true);
    expect(await pageTexts(clean)).toEqual(['Q1. Define wavelength.', 'Q1. Define wavelength.']);
  });

  it('removes scripts and launch actions, and keeps links', async () => {
    const link = (doc: PDFDocument, action: Record<string, unknown>) =>
      doc.context.register(
        doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], A: action } as never),
      );
    const pdf = await sample((doc) => {
      doc.addJavaScript('boot', 'app.alert(1)');
      doc.catalog.set(
        PDFName.of('OpenAction'),
        doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(2)') } as never),
      );
      doc
        .getPage(0)
        .node.set(
          PDFName.of('AA'),
          doc.context.obj({ O: { S: 'JavaScript', JS: PDFString.of('app.alert(3)') } } as never),
        );
      doc
        .getPage(0)
        .node.set(
          PDFName.of('Annots'),
          doc.context.obj([
            link(doc, { S: 'Launch', F: PDFString.of('calc.exe') }),
            link(doc, { S: 'URI', URI: PDFString.of('https://example.com/past-papers') }),
          ]),
        );
    });
    const all = await objectsOf(await rewritePdf({ pdf }));
    for (const gone of ['JavaScript', 'app.alert', 'Launch', 'calc.exe', 'OpenAction', '/AA'])
      expect(all).not.toContain(gone);
    expect(all).toContain('https://example.com/past-papers');
  });

  it('removes attached files, and actions that hide their type behind a reference', async () => {
    const pdf = await sample((doc) => {
      const file = doc.context.register(
        doc.context.stream('MZ not a tute', { Type: 'EmbeddedFile' }),
      );
      const type = doc.context.register(PDFName.of('Launch'));
      doc.getPage(0).node.set(
        PDFName.of('Annots'),
        doc.context.obj([
          {
            Type: 'Annot',
            Subtype: 'FileAttachment',
            Rect: [0, 0, 9, 9],
            FS: { Type: 'Filespec', EF: { F: file } },
          },
          {
            Type: 'Annot',
            Subtype: 'Link',
            Rect: [0, 0, 9, 9],
            A: { S: type, F: PDFString.of('calc.exe') },
          },
        ] as never),
      );
    });
    expect(await objectsOf(pdf)).toMatch(/\/EF[^]*calc\.exe|calc\.exe[^]*\/EF/);
    const all = await objectsOf(await rewritePdf({ pdf }));
    for (const gone of ['/EF', 'calc.exe']) expect(all).not.toContain(gone);
  });

  it('refuses a file with a broken object, which would be copied as it is', async () => {
    // pdf-lib cannot read object 5 and writes its bytes back unchanged; other readers may run it.
    const broken = (object: string) =>
      Buffer.from(
        `%PDF-1.7
1 0 obj
<</Type/Catalog/Pages 2 0 R/Names 5 0 R>>
endobj
2 0 obj
<</Type/Pages/Kids[3 0 R]/Count 1>>
endobj
3 0 obj
<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Annots[4 0 R]>>
endobj
4 0 obj
<</Type/Annot/Subtype/Link/Rect[0 0 200 200]/A 5 0 R>>
endobj
5 0 obj
${object}
endobj
trailer
<</Root 1 0 R/Size 6>>
%%EOF`,
      );
    for (const object of [
      '<</S/JavaScript/JS(app.alert\\(1\\))/X ]>>',
      '<</S/Launch/F(calc.exe)/X 1.2.3.4>>',
    ])
      expect(await refusal(broken(object))).toBe('unreadable');
    // The same file without the damage is fine, and loses the action.
    const all = await objectsOf(
      await rewritePdf({ pdf: broken('<</S/Launch/F(calc.exe)/X 1>>') }),
    );
    expect(all).not.toContain('calc.exe');
  });

  it('removes links that open a file on another computer', async () => {
    const pdf = await sample((doc) => {
      doc.getPage(0).node.set(
        PDFName.of('Annots'),
        doc.context.obj([
          {
            Type: 'Annot',
            Subtype: 'Link',
            Rect: [0, 0, 9, 9],
            // Windows sends the reader's login to the server it names.
            A: { S: 'GoToR', F: PDFString.of('//evil.example/share'), D: [0, 'Fit'] },
          },
        ] as never),
      );
    });
    expect(await objectsOf(pdf)).toContain('evil.example');
    expect(await objectsOf(await rewritePdf({ pdf }))).not.toContain('evil.example');
  });

  it('refuses a file nested so deep that it cannot be checked', async () => {
    const pdf = await sample((doc) => {
      let inner = PDFArray.withContext(doc.context);
      for (let i = 0; i < 300; i += 1)
        inner = doc.context.obj([inner] as never) as unknown as PDFArray;
      doc.catalog.set(PDFName.of('Deep'), inner);
    });
    expect(await refusal(pdf)).toBe('unreadable');
  });

  it('refuses what is not a readable PDF', async () => {
    const pdf = await sample();
    expect(await refusal(Buffer.from('PK\u0003\u0004 a Word file'))).toBe('unreadable');
    expect(await refusal(Buffer.from('<html><script>alert(1)</script>'))).toBe('unreadable');
    expect(await refusal(Buffer.from('%PDF-1.7\nnothing else'))).toBe('unreadable');
    expect(await refusal(pdf.subarray(0, 300))).toBe('unreadable');
  });

  it('refuses a PDF with a password, also one that opens without asking', async () => {
    for (const userPassword of ['secret', ''])
      expect(
        await refusal(
          await sample((doc) => {
            doc.encrypt({ userPassword, ownerPassword: 'owner' });
          }),
        ),
      ).toBe('password');
  });

  it('stops a file that takes too long, or unpacks into gigabytes', async () => {
    const pdf = await sample();
    expect(await refusal(pdf, { timeoutMs: 1 })).toBe('too_complex');
    // Six gigabytes of spaces in six megabytes of object streams.
    const bomb = deflateSync(Buffer.alloc(512 * 1024 * 1024, 0x20), { level: 9 });
    const parts = [
      Buffer.from(
        '%PDF-1.7\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n',
      ),
    ];
    for (let i = 3; i < 15; i += 1)
      parts.push(
        Buffer.from(
          `${i} 0 obj\n<</Type/ObjStm/N 1/First 4/Filter/FlateDecode/Length ${bomb.length}>>\nstream\n`,
        ),
        bomb,
        Buffer.from('\nendstream\nendobj\n'),
      );
    parts.push(Buffer.from('trailer\n<</Root 1 0 R/Size 15>>\n%%EOF'));
    expect(
      await refusal(Buffer.concat(parts), { maxGrowthBytes: 700 * 1024 * 1024, timeoutMs: 20_000 }),
    ).toBe('too_complex');
    // The process is fine and takes the next file.
    expect((await rewritePdf({ pdf })).length).toBeGreaterThan(500);
  }, 40_000);
});

describe('tuteWatermark', () => {
  it('names the student, and always leaves something that can be traced', () => {
    expect(tuteWatermark('Nimali Perera', 'BR-1042', '077 xxx 4521')).toBe(MARK);
    expect(tuteWatermark('Zoë D’Silva', 'BR-7', '077 xxx 4521')).toBe(
      "Zoe D'Silva - BR-7 - 077 xxx 4521",
    );
    expect(tuteWatermark('Zoë Silva', 'BR-7', '077 xxx 4521')).toBe(
      'Zoe Silva - BR-7 - 077 xxx 4521',
    );
    expect(tuteWatermark('නිමාලි පෙරේරා', 'BR-1042', '077 xxx 4521')).toBe(
      'BR-1042 - 077 xxx 4521',
    );
    expect(tuteWatermark('x'.repeat(300), 'BR-1042', '077 xxx 4521')).toMatch(
      / - BR-1042 - 077 xxx 4521$/,
    );
  });
});
