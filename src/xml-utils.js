// Zero-dependency isomorphic XML parser & ZUGFeRD/Factur-X PDF/A-3 XML extractor

export function decodeXmlEntities(str) {
  if (!str || !str.includes('&')) return str || '';
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function escapeXml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function localName(name) {
  const idx = name.indexOf(':');
  return idx === -1 ? name : name.slice(idx + 1);
}

function lineAt(src, pos) {
  let line = 1;
  for (let i = 0; i < pos && i < src.length; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

function parseAttrs(raw) {
  const attrs = Object.create(null);
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(raw[i])) i++;
    const name = raw.slice(nameStart, i);
    if (!name) break;
    while (i < len && /\s/.test(raw[i])) i++;
    if (raw[i] !== '=') {
      attrs[name] = '';
      continue;
    }
    i++;
    while (i < len && /\s/.test(raw[i])) i++;
    const quote = raw[i];
    if (quote !== '"' && quote !== "'") {
      return { error: 'Ungueltiges Attribut ohne Anfuehrungszeichen: ' + name };
    }
    i++;
    const valStart = i;
    const valEnd = raw.indexOf(quote, valStart);
    if (valEnd === -1) {
      return { error: 'Nicht geschlossener Attributwert fuer: ' + name };
    }
    attrs[name] = decodeXmlEntities(raw.slice(valStart, valEnd));
    i = valEnd + 1;
  }
  return { attrs };
}

export function parseXml(input) {
  if (typeof input !== 'string' || !input.trim()) {
    return { ok: false, error: 'Leere XML-Datei.', line: 1 };
  }
  const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const len = src.length;
  const stack = [];
  let root = null;
  let i = 0;

  while (i < len) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      const tail = src.slice(i).trim();
      if (tail && stack.length === 0) {
        return { ok: false, error: 'Unerwarteter Text ausserhalb des Wurzelelements.', line: lineAt(src, i) };
      }
      break;
    }
    if (lt > i && stack.length > 0) {
      stack[stack.length - 1].text += decodeXmlEntities(src.slice(i, lt));
    } else if (lt > i && src.slice(i, lt).trim()) {
      return { ok: false, error: 'Text vor dem Wurzelelement nicht erlaubt.', line: lineAt(src, i) };
    }

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) return { ok: false, error: 'Nicht geschlossener XML-Kommentar.', line: lineAt(src, lt) };
      i = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end === -1) return { ok: false, error: 'Nicht geschlossener CDATA-Abschnitt.', line: lineAt(src, lt) };
      if (stack.length > 0) stack[stack.length - 1].text += src.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) return { ok: false, error: 'Nicht geschlossene XML-Deklaration.', line: lineAt(src, lt) };
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!DOCTYPE', lt) || src.startsWith('<!doctype', lt)) {
      let depth = 1;
      let j = lt + 9;
      while (j < len && depth > 0) {
        if (src[j] === '<') depth++;
        else if (src[j] === '>') depth--;
        j++;
      }
      if (depth !== 0) return { ok: false, error: 'Nicht geschlossene DOCTYPE-Deklaration.', line: lineAt(src, lt) };
      i = j;
      continue;
    }
    if (src.startsWith('</', lt)) {
      const gt = src.indexOf('>', lt + 2);
      if (gt === -1) return { ok: false, error: 'Nicht geschlossenes End-Tag.', line: lineAt(src, lt) };
      const closeName = src.slice(lt + 2, gt).trim();
      if (stack.length === 0) {
        return { ok: false, error: 'Unerwartetes End-Tag </' + closeName + '>.', line: lineAt(src, lt) };
      }
      const top = stack.pop();
      if (top.name !== closeName) {
        return {
          ok: false,
          error: 'Tag-Konflikt: erwartet </' + top.name + '>, gefunden </' + closeName + '>.',
          line: lineAt(src, lt)
        };
      }
      i = gt + 1;
      continue;
    }

    // Opening or self-closing tag (respect quotes around >)
    let j = lt + 1;
    let quote = null;
    while (j < len) {
      const ch = src[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    if (j >= len) return { ok: false, error: 'Nicht geschlossenes Start-Tag.', line: lineAt(src, lt) };
    let inner = src.slice(lt + 1, j).trim();
    const selfClosing = inner.endsWith('/');
    if (selfClosing) inner = inner.slice(0, -1).trim();

    const spMatch = inner.match(/[\s]/);
    const tagName = spMatch ? inner.slice(0, spMatch.index) : inner;
    if (!tagName || !/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(tagName)) {
      return { ok: false, error: 'Ungueltiger Elementname: ' + tagName, line: lineAt(src, lt) };
    }
    const attrRaw = spMatch ? inner.slice(spMatch.index + 1) : '';
    const parsedAttrs = parseAttrs(attrRaw);
    if (parsedAttrs.error) {
      return { ok: false, error: parsedAttrs.error, line: lineAt(src, lt) };
    }
    const node = {
      name: tagName,
      local: localName(tagName),
      attrs: parsedAttrs.attrs,
      children: [],
      text: ''
    };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else {
      if (root) return { ok: false, error: 'Mehrere Wurzelelemente im XML gefunden.', line: lineAt(src, lt) };
      root = node;
    }
    if (!selfClosing) stack.push(node);
    i = j + 1;
  }

  if (stack.length > 0) {
    return { ok: false, error: 'Nicht geschlossenes Element <' + stack[stack.length - 1].name + '>.', line: lineAt(src, len) };
  }
  if (!root) return { ok: false, error: 'Kein XML-Wurzelelement gefunden.', line: 1 };
  return { ok: true, root };
}

export function findChild(node, local) {
  if (!node || !node.children) return null;
  for (const ch of node.children) {
    if (ch.local === local) return ch;
  }
  return null;
}

export function findChildren(node, local) {
  if (!node || !node.children) return [];
  return node.children.filter((ch) => ch.local === local);
}

export function findPath(node, path) {
  let cur = node;
  for (const seg of path) {
    if (!cur) return null;
    cur = findChild(cur, seg);
  }
  return cur;
}

export function findAllPath(node, path) {
  if (!node) return [];
  let list = [node];
  for (const seg of path) {
    const next = [];
    for (const item of list) {
      for (const ch of item.children) {
        if (ch.local === seg) next.push(ch);
      }
    }
    list = next;
    if (list.length === 0) break;
  }
  return list;
}

export function textAt(node, path) {
  const found = findPath(node, path);
  return found ? found.text.trim() : '';
}

export function attrAt(node, path, attrName) {
  const found = findPath(node, path);
  return found && found.attrs && attrName in found.attrs ? found.attrs[attrName] : '';
}

function looksLikeEInvoiceXml(text) {
  if (!text) return false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1).trimStart() : text.trimStart();
  if (!s.startsWith('<')) return false;
  return (
    s.includes('CrossIndustryInvoice') ||
    s.includes('urn:oasis:names:specification:ubl:schema:xsd:Invoice-2') ||
    s.includes('urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2')
  );
}

export async function extractXmlFromPdfBytes(bytes, inflateFn) {
  const uint8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const latin = new TextDecoder('latin1').decode(uint8);
  if (!latin.slice(0, 1024).includes('%PDF-')) {
    return { ok: false, error: 'Datei ist kein gueltiges PDF-Dokument.' };
  }
  const nameMatch = latin.match(/(factur-x|zugferd-invoice|xrechnung|order-x)\.xml/i);
  const filenameHint = nameMatch ? nameMatch[0] : 'factur-x.xml';
  const utf8 = new TextDecoder('utf-8', { fatal: false });

  let pos = 0;
  while (pos < latin.length) {
    const sIdx = latin.indexOf('stream', pos);
    if (sIdx === -1) break;
    const prev = sIdx > 0 ? latin[sIdx - 1] : ' ';
    const after = latin.slice(sIdx + 6, sIdx + 8);
    const validBefore = prev === '>' || prev === '\n' || prev === '\r' || prev === ' ' || prev === '\t' || prev === ']';
    const isCrlf = after === '\r\n';
    const isLf = after[0] === '\n';
    if (!validBefore || (!isCrlf && !isLf)) {
      pos = sIdx + 6;
      continue;
    }
    const dataStart = sIdx + 6 + (isCrlf ? 2 : 1);
    const eIdx = latin.indexOf('endstream', dataStart);
    if (eIdx === -1) break;
    let dataEnd = eIdx;
    if (dataEnd > dataStart && uint8[dataEnd - 1] === 10) dataEnd--;
    if (dataEnd > dataStart && uint8[dataEnd - 1] === 13) dataEnd--;

    const dictSnippet = latin.slice(Math.max(0, sIdx - 600), sIdx);
    const isFlate = /\/FlateDecode\b/.test(dictSnippet);
    const slice = uint8.subarray(dataStart, dataEnd);

    if (!isFlate) {
      const candidate = utf8.decode(slice);
      if (looksLikeEInvoiceXml(candidate)) {
        return { ok: true, xml: candidate.trim(), filename: filenameHint, method: 'uncompressed' };
      }
    } else if (typeof inflateFn === 'function') {
      try {
        const inflated = await inflateFn(slice);
        const candidate = utf8.decode(inflated);
        if (looksLikeEInvoiceXml(candidate)) {
          return { ok: true, xml: candidate.trim(), filename: filenameHint, method: 'FlateDecode' };
        }
      } catch {
        // Ignore non-XML or differently filtered streams
      }
    }
    pos = eIdx + 9;
  }

  return {
    ok: false,
    error: 'Keine eingebettete ZUGFeRD-, Factur-X- oder XRechnung-XML-Datei in diesem PDF gefunden. (Normale PDFs ohne PDF/A-3 XML-Anhang sind seit 01.01.2025 keine E-Rechnung nach § 14 UStG.)'
  };
}
