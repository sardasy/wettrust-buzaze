import { isAllowedBoardLinkUrl } from "./rules";
import type { SpfDkimStatus } from "./types";

export interface ParsedEmlAttachment {
  index: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  isPdf: boolean;
  bytes: Uint8Array;
}

export interface ParsedEcountBoardNotice {
  boardName: string;
  postNo: string;
  postTitle: string;
  author: string;
  postedAtText: string;
  viewUrl: string;
  dedupeKey: string;
}

export interface ParsedEml {
  fromRaw: string;
  fromAddress: string;
  toRaw: string;
  subject: string;
  dateRaw: string;
  receivedAt: Date | null;
  messageId: string;
  spfDkimStatus: SpfDkimStatus;
  authSummary: string;
  textBody: string;
  attachments: ParsedEmlAttachment[];
  boardNotice: ParsedEcountBoardNotice | null;
}

/**
 * Decode RFC 2047 encoded-words while coalescing adjacent same-charset encoded-words
 * BEFORE UTF-8 decoding. ECOUNT Mail Generator splits multi-byte Korean UTF-8 bytes
 * across adjacent =?utf-8?B?...?= chunks, so per-chunk decoding produces mojibake.
 */
export function decodeRfc2047Header(input: string): string {
  const tokenRe = /=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi;
  const parts: Array<{ type: "text"; text: string } | { type: "enc"; charset: string; bytes: Buffer }> = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(input)) !== null) {
    if (m.index > lastIdx) {
      const gap = input.slice(lastIdx, m.index);
      // RFC 2047 §6.2: linear whitespace between adjacent encoded-words is ignored
      if (!(parts.length > 0 && parts[parts.length - 1].type === "enc" && /^[ \t\r\n]+$/.test(gap))) {
        parts.push({ type: "text", text: gap });
      }
    }
    const charset = m[1].toLowerCase();
    const enc = m[2].toUpperCase();
    const payload = m[3];
    let buf: Buffer;
    if (enc === "B") {
      buf = Buffer.from(payload, "base64");
    } else {
      const qp = payload
        .replace(/_/g, " ")
        .replace(/=([0-9A-F]{2})/gi, (_s, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      buf = Buffer.from(qp, "latin1");
    }

    const prev = parts[parts.length - 1];
    if (prev && prev.type === "enc" && prev.charset === charset) {
      prev.bytes = Buffer.concat([prev.bytes, buf]);
    } else {
      parts.push({ type: "enc", charset, bytes: buf });
    }
    lastIdx = tokenRe.lastIndex;
  }

  if (lastIdx < input.length) {
    parts.push({ type: "text", text: input.slice(lastIdx) });
  }

  return parts
    .map((p) => {
      if (p.type === "text") return p.text;
      try {
        if (p.charset.includes("utf-8") || p.charset.includes("utf8")) {
          return p.bytes.toString("utf8");
        }
        return new TextDecoder(p.charset).decode(p.bytes);
      } catch {
        return p.bytes.toString("utf8");
      }
    })
    .join("");
}

function extractEmailAddress(raw: string): string {
  const angle = raw.match(/<([^>\s]+@[^>\s]+)>/);
  if (angle) return angle[1].trim().toLowerCase();
  const bare = raw.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  return bare ? bare[1].trim().toLowerCase() : raw.trim().toLowerCase();
}

function decodeQuotedPrintable(raw: string): Buffer {
  const cleaned = raw.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === "=" && i + 2 < cleaned.length && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeMimeBody(rawBody: string, transferEncoding: string, charset: string): string {
  const enc = transferEncoding.trim().toLowerCase();
  let buf: Buffer;
  if (enc === "base64") {
    buf = Buffer.from(rawBody.replace(/\s+/g, ""), "base64");
  } else if (enc === "quoted-printable") {
    buf = decodeQuotedPrintable(rawBody);
  } else {
    buf = Buffer.from(rawBody, "latin1");
  }
  const cs = charset.trim().toLowerCase() || "utf-8";
  try {
    if (cs === "utf-8" || cs === "utf8") return buf.toString("utf8");
    return new TextDecoder(cs).decode(buf);
  } catch {
    return buf.toString("utf8");
  }
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&gt;/gi, ">")
    .replace(/&lt;/gi, "<")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseAuthStatus(headers: Record<string, string[]>): { status: SpfDkimStatus; summary: string } {
  const authRes = (headers["authentication-results"] ?? []).join(" ; ");
  const spfHdr = (headers["received-spf"] ?? []).join(" ; ");
  const combined = `${authRes} ${spfHdr}`.trim();
  if (!combined) {
    return { status: "NOT_APPLICABLE", summary: "인증 헤더 없음" };
  }
  const lower = combined.toLowerCase();
  if (/\b(?:spf|dkim|dmarc)=(?:fail|hardfail|temperror|permerror)\b/.test(lower)) {
    return { status: "FAIL", summary: combined.slice(0, 200) };
  }
  if (/\b(?:spf|dkim)=pass\b/.test(lower)) {
    return { status: "PASS", summary: combined.slice(0, 200) };
  }
  if (/\b(?:spf|dkim)=(?:softfail|neutral|none)\b/.test(lower)) {
    return { status: "WARN", summary: combined.slice(0, 200) };
  }
  return { status: "NOT_APPLICABLE", summary: combined.slice(0, 200) };
}

function extractEcountBoardNotice(
  subject: string,
  plainText: string,
  rawHtml: string
): ParsedEcountBoardNotice | null {
  if (!subject.includes("게시글이 등록되었습니다") && !plainText.includes("게시글번호")) {
    return null;
  }

  // Extract board name from subject: "일본업무요청 > 7월6일 ... 게시글이 등록되었습니다. (작업자: 박조원)"
  const subjMatch = subject.match(/^([^>]+?)\s*>\s*(.+?)\s*게시글이\s*등록되었습니다/);
  const boardName = subjMatch?.[1]?.trim() || "ECOUNT 게시판";

  const postNoMatch = plainText.match(/게시글번호\s*(\d+)/);
  const postNo = postNoMatch?.[1]?.trim() || "";
  if (!postNo) return null;

  const titleMatch = plainText.match(/게시글제목\s*(.+?)(?:\n|작성자|$)/);
  const postTitle = titleMatch?.[1]?.trim() || subjMatch?.[2]?.trim() || subject;

  const authorMatch =
    plainText.match(/작성자\s*([^\s\n]+)/) ?? subject.match(/작업자\s*:\s*([^)\s]+)/);
  const author = authorMatch?.[1]?.trim() || "";

  const postedAtMatch = plainText.match(/작성일\s*([^\n]+?)(?:수신문서보기|$)/);
  const postedAtText = postedAtMatch?.[1]?.trim() || "";

  // Find ECOUNT board view link ("수신문서보기" link or short link)
  const urls = rawHtml.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  const viewUrl =
    urls.find((u) => isAllowedBoardLinkUrl(u) && !/\.(gif|png|jpg|jpeg|ico)(\?|$)/i.test(u)) ?? "";

  if (!viewUrl) return null;

  return {
    boardName,
    postNo,
    postTitle,
    author,
    postedAtText,
    viewUrl,
    dedupeKey: `board:${boardName}#${postNo}`,
  };
}

function parseHeaders(headerBlock: string): Record<string, string[]> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const headers: Record<string, string[]> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const m = line.match(/^([^:]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    headers[key] = headers[key] ?? [];
    headers[key].push(m[2].trim());
  }
  return headers;
}

function splitHeaderAndBody(raw: string): { headerBlock: string; bodyBlock: string } {
  const crlf = raw.indexOf("\r\n\r\n");
  if (crlf >= 0) return { headerBlock: raw.slice(0, crlf), bodyBlock: raw.slice(crlf + 4) };
  const lf = raw.indexOf("\n\n");
  if (lf >= 0) return { headerBlock: raw.slice(0, lf), bodyBlock: raw.slice(lf + 2) };
  return { headerBlock: raw, bodyBlock: "" };
}

function extractFilenameParam(headerVal: string): string {
  const quoted = headerVal.match(/(?:filename|name)\s*=\s*"([^"]+)"/i);
  if (quoted) return decodeRfc2047Header(quoted[1]).trim();
  const bare = headerVal.match(/(?:filename|name)\s*=\s*([^;\s]+)/i);
  if (bare) return decodeRfc2047Header(bare[1]).trim();
  return "";
}

export function parseEmlBuffer(rawBytes: Uint8Array): ParsedEml {
  const rawLatin1 = Buffer.from(rawBytes).toString("latin1");
  const { headerBlock, bodyBlock } = splitHeaderAndBody(rawLatin1);
  const headers = parseHeaders(headerBlock);

  const fromRaw = decodeRfc2047Header((headers["from"] ?? [""])[0]);
  const toRaw = decodeRfc2047Header((headers["to"] ?? [""])[0]);
  const subject = decodeRfc2047Header((headers["subject"] ?? [""])[0]).trim();
  const dateRaw = (headers["date"] ?? [""])[0];
  const parsedDate = dateRaw ? new Date(dateRaw) : null;
  const receivedAt = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;
  const messageId = (headers["message-id"] ?? [""])[0].trim();
  const auth = parseAuthStatus(headers);

  const attachments: ParsedEmlAttachment[] = [];
  const textParts: string[] = [];
  const htmlParts: string[] = [];

  const processPart = (partHeaders: Record<string, string[]>, partBody: string) => {
    const ct = (partHeaders["content-type"] ?? ["text/plain; charset=utf-8"])[0];
    const cd = (partHeaders["content-disposition"] ?? [""])[0];
    const enc = (partHeaders["content-transfer-encoding"] ?? [""])[0];

    const boundaryMatch = ct.match(/boundary\s*=\s*"?([^";\s]+)"?/i);
    if (/multipart\//i.test(ct) && boundaryMatch) {
      const boundary = boundaryMatch[1];
      const chunks = partBody.split(`--${boundary}`);
      for (let i = 1; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (chunk.startsWith("--")) break;
        const trimmed = chunk.replace(/^\r?\n/, "");
        const sub = splitHeaderAndBody(trimmed);
        processPart(parseHeaders(sub.headerBlock), sub.bodyBlock);
      }
      return;
    }

    const fileName = extractFilenameParam(cd) || extractFilenameParam(ct);
    const isAttachment = /attachment/i.test(cd) || (fileName !== "" && !/^text\/(plain|html)/i.test(ct));

    if (isAttachment && fileName) {
      let bytes: Buffer;
      if (enc.trim().toLowerCase() === "base64") {
        bytes = Buffer.from(partBody.replace(/\s+/g, ""), "base64");
      } else if (enc.trim().toLowerCase() === "quoted-printable") {
        bytes = decodeQuotedPrintable(partBody);
      } else {
        bytes = Buffer.from(partBody, "latin1");
      }
      const isPdf =
        fileName.toLowerCase().endsWith(".pdf") ||
        ct.toLowerCase().includes("application/pdf") ||
        (bytes.length >= 5 &&
          bytes[0] === 0x25 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x44 &&
          bytes[3] === 0x46 &&
          bytes[4] === 0x2d);
      attachments.push({
        index: attachments.length + 1,
        fileName,
        contentType: ct.split(";")[0].trim(),
        sizeBytes: bytes.byteLength,
        isPdf,
        bytes: new Uint8Array(bytes),
      });
      return;
    }

    const charset = ct.match(/charset\s*=\s*"?([^";\s]+)"?/i)?.[1] ?? "utf-8";
    const decoded = decodeMimeBody(partBody, enc, charset);
    if (/text\/html/i.test(ct)) {
      htmlParts.push(decoded);
    } else if (/text\/plain/i.test(ct)) {
      textParts.push(decoded);
    }
  };

  processPart(headers, bodyBlock);

  const rawHtml = htmlParts.join("\n");
  const textBody = textParts.length > 0 ? textParts.join("\n").trim() : htmlToPlainText(rawHtml);
  const boardNotice = extractEcountBoardNotice(subject, textBody, rawHtml);

  return {
    fromRaw,
    fromAddress: extractEmailAddress(fromRaw),
    toRaw,
    subject,
    dateRaw,
    receivedAt,
    messageId,
    spfDkimStatus: auth.status,
    authSummary: auth.summary,
    textBody,
    attachments,
    boardNotice,
  };
}
