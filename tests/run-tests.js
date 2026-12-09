import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { extractXmlFromPdfBytes } from '../src/xml-utils.js';
import { parseAndValidateInvoice, validateIban } from '../src/validator.js';
import { generateXRechnungUbl, generateZugferdCii, parseGermanNumber, parseBatchCsv, buildSampleZugferdPdf, getSampleInvoices } from '../src/generator.js';
import { createServer } from '../src/server.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS: ${name}`); }
  catch (err) { console.error(`FAIL: ${name}\n  ${err.stack || err}`); process.exitCode = 1; }
}

const samples = getSampleInvoices();

await test('IBAN validation (valid DE + invalid checksum)', () => {
  assert.equal(validateIban('DE89 3704 0044 0532 0130 00').valid, true);
  assert.equal(validateIban('DE00370400440532013000').valid, false);
});

await test('XRechnung 3.0.2 UBL round-trip validates with 0 errors & 0 warnings', () => {
  const xml = generateXRechnungUbl(samples.xrechnungValid);
  const res = parseAndValidateInvoice(xml);
  assert.equal(res.ok, true, JSON.stringify(res.findings));
  assert.equal(res.status, 'valid', JSON.stringify(res.findings));
  assert.equal(res.invoice.totals.taxExclusiveTotal, 1550);
  assert.equal(res.invoice.totals.taxTotal, 294.5);
  assert.equal(res.invoice.totals.payableAmount, 1844.5);
});

await test('ZUGFeRD 2.3 CII Kleinunternehmer (§ 19 UStG) validates cleanly', () => {
  const xml = generateZugferdCii(samples.kleinunternehmerCii);
  const res = parseAndValidateInvoice(xml);
  assert.equal(res.ok, true, JSON.stringify(res.findings));
  assert.equal(res.status, 'valid', JSON.stringify(res.findings));
  assert.equal(res.invoice.totals.taxTotal, 0);
  assert.equal(res.invoice.totals.payableAmount, 1450);
});

await test('Broken XRechnung catches IBAN, Leitweg-ID, BT-49, and sum errors', () => {
  const res = parseAndValidateInvoice(samples.xrechnungBroken);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'invalid');
  const ids = res.findings.map((f) => f.id);
  for (const req of ['BR-IBAN', 'BR-DE-15', 'BR-DE-27', 'BR-CO-16']) {
    assert.ok(ids.includes(req), `Missing ${req} in ${ids.join(',')}`);
  }
});

await test('ZUGFeRD PDF embed + extractXmlFromPdfBytes round-trip', async () => {
  const pdf = fs.readFileSync('public/samples/muster-zugferd-2.3.pdf');
  const ext = await extractXmlFromPdfBytes(new Uint8Array(pdf), (b) => new Uint8Array(zlib.inflateSync(b)));
  const xml = typeof ext === 'string' ? ext : ext?.xml;
  assert.ok(xml && xml.includes('CrossIndustryInvoice'), `Unexpected extract result: ${JSON.stringify(ext)}`);
  const res = parseAndValidateInvoice(xml);
  assert.equal(res.ok, true, JSON.stringify(res.findings));
});

await test('German number parsing & CSV batch grouping', () => {
  assert.equal(parseGermanNumber('1.250,50 €'), 1250.5);
  assert.equal(parseGermanNumber('3,5'), 3.5);
  assert.equal(parseGermanNumber('1.000'), 1000);
  const parsed = parseBatchCsv(samples.sampleCsv, samples.xrechnungValid);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  assert.equal(parsed.invoices.length, 3);
  assert.equal(parsed.invoices[0].lines.length, 2);
  for (const inv of parsed.invoices) {
    const res = parseAndValidateInvoice(generateXRechnungUbl(inv));
    assert.equal(res.ok, true, `${inv.invoiceNumber}: ${JSON.stringify(res.findings)}`);
  }
});

await test('HTTP server endpoints, CSP, module serving & traversal guard', async () => {
  const server = createServer({ metrics: { startedAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z', totals: {}, humanTotals: {}, formats: { ubl: 0, cii: 0, unknown: 0 }, feedbackCount: 0 } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const humanUa = { 'User-Agent': 'Mozilla/5.0 KlarBelegTest' };
  try {
    const h = await fetch(`${base}/healthz`);
    assert.equal(h.status, 200);
    assert.ok(h.headers.get('content-security-policy').includes("script-src 'self'"));
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/app.js`)).status, 200);
    assert.equal((await fetch(`${base}/src/generator.js`)).status, 200);
    assert.equal((await fetch(`${base}/src/server.js`)).status, 404);
    assert.equal((await fetch(`${base}/samples/muster-zugferd-2.3.pdf`)).headers.get('content-type'), 'application/pdf');
    const xrXml = fs.readFileSync('public/samples/muster-xrechnung-3.0.xml', 'utf8');
    const vr = await fetch(`${base}/api/validate`, { method: 'POST', headers: { ...humanUa, 'Content-Type': 'application/xml' }, body: xrXml });
    const vj = await vr.json();
    assert.equal(vj.ok, true);
    const fb = await fetch(`${base}/api/feedback`, { method: 'POST', headers: { ...humanUa, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pro_waitlist', contact: 'test@example.de', message: 'Pro-Pack Anfrage Test' }) });
    assert.equal((await fb.json()).ok, true);
    const ms = await (await fetch(`${base}/api/metrics/summary`)).json();
    assert.equal(ms.humanValidations, 1);
    assert.equal(ms.feedbackCount, 1);
  } finally { server.close(); }
});

console.log(`TOTAL_PASSED: ${passed}`);
