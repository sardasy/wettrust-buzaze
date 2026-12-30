// 순수 TypeScript PDF 생성·병합기 (외부 바이너리 의존 없음).
// 각 첨부 증빙(증빙 → 세금계산서 순)의 원본 페이지를 순서대로 병합하고 미완료 미리보기 표지를 지원합니다.

export interface BundleInputDoc {
  vendorId: string;
  vendorName: string;
  kind: string;
  fileName: string;
  mimeType: string;
  bytes: Buffer;
}

export interface BundleSectionMeta {
  vendorId: string;
  vendorName: string;
  kind: string;
  fileName: string;
  startPage: number;
  pageCount: number;
}

export interface BuiltBundlePdf {
  pdfBytes: Buffer;
  totalPageCount: number;
  hasPreviewCover: boolean;
  sections: BundleSectionMeta[];
}

function escapePdfLiteral(text: string): string {
  // Keep ASCII printable characters safe inside PDF literal string (...)
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/[^\x20-\x7E]/g, "?");
}

/**
 * 1페이지 이상의 유효한 %PDF-1.4 문서를 생성합니다(미완료 표지 및 합성 PDF 시험용).
 */
export function buildSimpleTextPdf(pageLinesList: string[][]): Buffer {
  const pages = pageLinesList.length > 0 ? pageLinesList : [[""]];
  const objects: Map<number, Buffer> = new Map();

  // 1: Catalog, 2: Pages, 3: Font
  const fontId = 3;
  objects.set(
    fontId,
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "latin1")
  );

  let nextId = 4;
  const pageIds: number[] = [];

  for (const lines of pages) {
    const contentId = nextId++;
    const pageId = nextId++;
    pageIds.push(pageId);

    const ops: string[] = ["BT", "/F1 14 Tf"];
    let y = 770;
    for (const line of lines) {
      ops.push(`1 0 0 1 48 ${y} Tm (${escapePdfLiteral(line)}) Tj`);
      y -= 24;
    }
    ops.push("ET");
    const streamStr = ops.join("\n");
    const streamBuf = Buffer.from(streamStr, "latin1");
    const contentObj = Buffer.concat([
      Buffer.from(`<< /Length ${streamBuf.length} >>\nstream\n`, "latin1"),
      streamBuf,
      Buffer.from("\nendstream", "latin1"),
    ]);
    objects.set(contentId, contentObj);

    const pageDict = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects.set(pageId, Buffer.from(pageDict, "latin1"));
  }

  objects.set(1, Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"));
  objects.set(
    2,
    Buffer.from(
      `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`,
      "latin1"
    )
  );

  return serializePdfObjects(objects, nextId - 1);
}

/**
 * JPG/PNG 이미지를 1페이지 PDF로 감쌉니다.
 * - JPEG는 /DCTDecode XObject로 원본 이미지 픽셀을 그대로 포함합니다.
 * - PNG는 이미지 메타(크기·SHA 요약)를 포함한 1페이지 증빙 시트로 변환합니다.
 */
function wrapImageAsSinglePagePdf(doc: BundleInputDoc): Buffer {
  if (doc.mimeType === "image/jpeg" && doc.bytes.length > 10) {
    // Parse JPEG SOF0/SOF2 dimensions if available, fallback to 595x842
    let width = 595;
    let height = 842;
    let pos = 2;
    while (pos + 9 < doc.bytes.length) {
      if (doc.bytes[pos] !== 0xff) {
        pos++;
        continue;
      }
      const marker = doc.bytes[pos + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        height = doc.bytes.readUInt16BE(pos + 5) || 842;
        width = doc.bytes.readUInt16BE(pos + 7) || 595;
        break;
      }
      if (marker === 0xd8 || marker === 0xd9) {
        pos += 2;
        continue;
      }
      const segLen = doc.bytes.readUInt16BE(pos + 2);
      if (segLen < 2) break;
      pos += 2 + segLen;
    }

    const objects = new Map<number, Buffer>();
    const imgObjHeader = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${doc.bytes.length} >>\nstream\n`,
      "latin1"
    );
    objects.set(
      3,
      Buffer.concat([imgObjHeader, doc.bytes, Buffer.from("\nendstream", "latin1")])
    );
    const drawStream = Buffer.from("q 555 0 0 780 20 30 cm /Im1 Do Q", "latin1");
    objects.set(
      4,
      Buffer.concat([
        Buffer.from(`<< /Length ${drawStream.length} >>\nstream\n`, "latin1"),
        drawStream,
        Buffer.from("\nendstream", "latin1"),
      ])
    );
    objects.set(
      5,
      Buffer.from(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 3 0 R >> >> /Contents 4 0 R >>",
        "latin1"
      )
    );
    objects.set(1, Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"));
    objects.set(2, Buffer.from("<< /Type /Pages /Count 1 /Kids [5 0 R] >>", "latin1"));
    return serializePdfObjects(objects, 5);
  }

  return buildSimpleTextPdf([
    [
      "WETTRUST SCM EVIDENCE IMAGE PAGE",
      `Kind: ${doc.kind}`,
      `File: ${doc.fileName}`,
      `MIME: ${doc.mimeType} (${doc.bytes.length} bytes)`,
    ],
  ]);
}

function serializePdfObjects(objects: Map<number, Buffer>, maxId: number): Buffer {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = new Array(maxId + 1).fill(0);
  let cursor = chunks[0].length;

  for (let id = 1; id <= maxId; id++) {
    const body = objects.get(id);
    if (!body) continue;
    offsets[id] = cursor;
    const prefix = Buffer.from(`${id} 0 obj\n`, "latin1");
    const suffix = Buffer.from("\nendobj\n", "latin1");
    chunks.push(prefix, body, suffix);
    cursor += prefix.length + body.length + suffix.length;
  }

  const xrefOffset = cursor;
  const xrefLines: string[] = [`xref`, `0 ${maxId + 1}`, `0000000000 65535 f `];
  for (let id = 1; id <= maxId; id++) {
    const off = offsets[id];
    if (off > 0) {
      xrefLines.push(`${String(off).padStart(10, "0")} 00000 n `);
    } else {
      xrefLines.push(`0000000000 65535 f `);
    }
  }
  const trailer = [
    ...xrefLines,
    `trailer`,
    `<< /Size ${maxId + 1} /Root 1 0 R >>`,
    `startxref`,
    `${xrefOffset}`,
    `%%EOF`,
    ``,
  ].join("\n");
  chunks.push(Buffer.from(trailer, "latin1"));
  return Buffer.concat(chunks);
}

interface ParsedPdfObject {
  origId: number;
  dictLatin: string;
  streamRaw: Buffer | null;
}

function parsePdfIndirectObjects(pdfBuf: Buffer): ParsedPdfObject[] {
  const latin = pdfBuf.toString("latin1");
  const out: ParsedPdfObject[] = [];
  const objHeaderRe = /(?:^|[\r\n\s])(\d+)\s+0\s+obj\b/g;
  let match: RegExpExecArray | null;

  while ((match = objHeaderRe.exec(latin)) !== null) {
    const origId = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const endObjIdx = latin.indexOf("endobj", bodyStart);
    if (endObjIdx < 0) continue;

    const rawSlice = latin.slice(bodyStart, endObjIdx);
    const streamMatch = rawSlice.match(/stream(?:\r\n|\n)/);
    if (!streamMatch || streamMatch.index === undefined) {
      out.push({
        origId,
        dictLatin: rawSlice.trim(),
        streamRaw: null,
      });
    } else {
      const dictLatin = rawSlice.slice(0, streamMatch.index).trim();
      const streamDataStart = bodyStart + streamMatch.index + streamMatch[0].length;
      const endStreamIdx = latin.lastIndexOf("endstream", endObjIdx);
      let streamDataEnd = endStreamIdx > streamDataStart ? endStreamIdx : streamDataStart;
      // Strip single trailing \r\n or \n right before endstream
      if (streamDataEnd > streamDataStart && latin[streamDataEnd - 1] === "\n") {
        streamDataEnd -= 1;
        if (streamDataEnd > streamDataStart && latin[streamDataEnd - 1] === "\r") {
          streamDataEnd -= 1;
        }
      }
      out.push({
        origId,
        dictLatin,
        streamRaw: pdfBuf.subarray(streamDataStart, streamDataEnd),
      });
      objHeaderRe.lastIndex = endObjIdx + 6;
    }
  }
  return out;
}

function rewriteRefs(dictLatin: string, idMap: Map<number, number>): string {
  return dictLatin.replace(/\b(\d+)\s+0\s+R\b/g, (full, numStr) => {
    const mapped = idMap.get(Number(numStr));
    return mapped !== undefined ? `${mapped} 0 R` : full;
  });
}

/**
 * 조각 4 #5 & 5장 #10:
 * 여러 PDF(및 JPG/PNG 이미지)를 입력 순서대로 병합해 하나의 PDF로 만듭니다.
 * - 총 페이지 수 = 입력 문서 페이지 수 합 (+ 미완료 미리보기 시 표지 1쪽)
 */
export function mergeEvidenceBundlePdfs(params: {
  yearMonth: string;
  preview: boolean;
  incompleteReason?: string | null;
  documents: BundleInputDoc[];
}): BuiltBundlePdf {
  const masterObjects = new Map<number, Buffer>();
  const allPageIds: number[] = [];
  const sections: BundleSectionMeta[] = [];
  let nextObjId = 3; // 1 = Master Catalog, 2 = Master Pages

  const appendPdfBuffer = (pdfBuf: Buffer): number => {
    const parsedObjs = parsePdfIndirectObjects(pdfBuf);
    let inheritedMediaBox: string | null = null;
    const pagesKidsOrder: number[] = [];

    const nonRootObjs: ParsedPdfObject[] = [];
    for (const o of parsedObjs) {
      if (/\/Type\s*\/Catalog\b/.test(o.dictLatin)) {
        continue;
      }
      if (/\/Type\s*\/Pages\b/.test(o.dictLatin)) {
        const mb = o.dictLatin.match(/\/MediaBox\s*\[[^\]]+\]/);
        if (mb && !inheritedMediaBox) inheritedMediaBox = mb[0];
        const kidsMatch = o.dictLatin.match(/\/Kids\s*\[([^\]]*)\]/);
        if (kidsMatch) {
          const kidRe = /\b(\d+)\s+0\s+R\b/g;
          let km: RegExpExecArray | null;
          while ((km = kidRe.exec(kidsMatch[1])) !== null) {
            pagesKidsOrder.push(Number(km[1]));
          }
        }
        continue;
      }
      nonRootObjs.push(o);
    }

    const idMap = new Map<number, number>();
    for (const o of nonRootObjs) {
      idMap.set(o.origId, nextObjId++);
    }

    const pageObjsByOrigId = new Map<number, number>();
    const fallbackPageNewIds: number[] = [];

    for (const o of nonRootObjs) {
      const newId = idMap.get(o.origId)!;
      let dict = rewriteRefs(o.dictLatin, idMap);

      if (/\/Type\s*\/Page\b(?!s)/.test(dict)) {
        if (/\/Parent\s+\d+\s+0\s+R\b/.test(dict)) {
          dict = dict.replace(/\/Parent\s+\d+\s+0\s+R\b/, "/Parent 2 0 R");
        } else {
          dict = dict.replace(/\/Type\s*\/Page\b/, "/Type /Page /Parent 2 0 R");
        }
        if (!/\/MediaBox\b/.test(dict)) {
          const mb = inheritedMediaBox ?? "/MediaBox [0 0 595 842]";
          dict = dict.replace(/\/Type\s*\/Page\b/, `/Type /Page ${mb}`);
        }
        pageObjsByOrigId.set(o.origId, newId);
        fallbackPageNewIds.push(newId);
      }

      if (o.streamRaw) {
        // Ensure /Length matches exact streamRaw byte length
        if (/\/Length\s+\d+\b/.test(dict)) {
          dict = dict.replace(/\/Length\s+\d+\b/, `/Length ${o.streamRaw.length}`);
        }
        masterObjects.set(
          newId,
          Buffer.concat([
            Buffer.from(`${dict}\nstream\n`, "latin1"),
            o.streamRaw,
            Buffer.from("\nendstream", "latin1"),
          ])
        );
      } else {
        masterObjects.set(newId, Buffer.from(dict, "latin1"));
      }
    }

    const orderedNewPageIds: number[] = [];
    for (const origKid of pagesKidsOrder) {
      const mappedPage = pageObjsByOrigId.get(origKid);
      if (mappedPage !== undefined && !orderedNewPageIds.includes(mappedPage)) {
        orderedNewPageIds.push(mappedPage);
      }
    }
    for (const pid of fallbackPageNewIds) {
      if (!orderedNewPageIds.includes(pid)) orderedNewPageIds.push(pid);
    }

    allPageIds.push(...orderedNewPageIds);
    return orderedNewPageIds.length;
  };

  let hasPreviewCover = false;
  if (params.preview) {
    hasPreviewCover = true;
    const coverPdf = buildSimpleTextPdf([
      [
        "WETTRUST SCM EVIDENCE BUNDLE - PREVIEW (UNFINISHED / MI-WAN-RYO)",
        `Period: ${params.yearMonth}`,
        "STATUS: PREVIEW ONLY - NOT ALL VENDORS VERIFIED",
        params.incompleteReason ? `Reason: ${params.incompleteReason}` : "",
        `Attached Documents: ${params.documents.length}`,
      ].filter(Boolean),
    ]);
    appendPdfBuffer(coverPdf);
  }

  for (const doc of params.documents) {
    const startPage = allPageIds.length + 1;
    const pdfBuf =
      doc.mimeType === "application/pdf"
        ? doc.bytes
        : wrapImageAsSinglePagePdf(doc);
    const addedPages = appendPdfBuffer(pdfBuf);
    sections.push({
      vendorId: doc.vendorId,
      vendorName: doc.vendorName,
      kind: doc.kind,
      fileName: doc.fileName,
      startPage,
      pageCount: addedPages,
    });
  }

  if (allPageIds.length === 0) {
    const emptyCover = buildSimpleTextPdf([
      [`WETTRUST SCM EVIDENCE BUNDLE (${params.yearMonth})`, "No pages attached"],
    ]);
    appendPdfBuffer(emptyCover);
  }

  masterObjects.set(1, Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"));
  masterObjects.set(
    2,
    Buffer.from(
      `<< /Type /Pages /Count ${allPageIds.length} /Kids [${allPageIds.map((id) => `${id} 0 R`).join(" ")}] >>`,
      "latin1"
    )
  );

  const pdfBytes = serializePdfObjects(masterObjects, nextObjId - 1);
  return {
    pdfBytes,
    totalPageCount: allPageIds.length,
    hasPreviewCover,
    sections,
  };
}
