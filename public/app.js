// KlarBeleg Browser App (ESM, 100% client-side, strict CSP safe)
import { extractXmlFromPdfBytes } from '/src/xml-utils.js';
import { parseAndValidateInvoice, TYPE_CODES, PAYMENT_MEANS, VAT_CATEGORIES, UNIT_LABELS } from '/src/validator.js';
import { computeTotals, generateXRechnungUbl, generateZugferdCii, parseBatchCsv, buildSampleZugferdPdf, getSampleInvoices } from '/src/generator.js';

const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const FREE_BATCH_LIMIT = 3;
const state = { xml: '', filename: 'rechnung.xml', result: null, batch: [] };

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmtMoney(n, cur = 'EUR') {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + cur;
}

function fmtDateDe(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : (iso || '—');
}

function track() { /* 100% lokal: CSP connect-src 'none' */ }

function downloadBlob(data, filename, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function browserInflate(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream nicht verfügbar');
  for (const fmt of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(fmt);
      const w = ds.writable.getWriter();
      w.write(bytes); w.close();
      return new Uint8Array(await new Response(ds.readable).arrayBuffer());
    } catch { /* try next */ }
  }
  throw new Error('PDF-Stream konnte nicht dekomprimiert werden.');
}

function switchTab(name) {
  $$('.tab-btn').forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${name}`));
}

function switchView(view) {
  $$('[data-view]').forEach((b) => b.classList.toggle('btn-primary', b.dataset.view === view));
  ['sheet', 'findings', 'xml'].forEach((v) => $(`view-${v}`)?.classList.toggle('hidden', v !== view));
}

function openModal(id) {
  const el = $(id);
  if (!el) return;
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
  if (id === 'modal-pro') track('pro_click');
}

function closeModal(id) {
  const el = $(id);
  if (!el) return;
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
}

function renderInvoiceSheet(inv) {
  if (!inv) return '<p class="muted">Keine darstellbare Rechnungsstruktur erkannt. Bitte prüfen Sie den Prüfbericht.</p>';
  const cur = inv.currency || 'EUR';
  const s = inv.seller || {}; const b = inv.buyer || {}; const t = inv.totals || {}; const p = inv.payment || {};
  const typeLabel = TYPE_CODES[inv.typeCode] || `Beleg (${inv.typeCode || '?'})`;
  const retLine = [s.name, s.street, [s.postalCode, s.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const linesHtml = (inv.lines || []).map((ln) => `
    <tr>
      <td>${esc(ln.id)}</td>
      <td><strong>${esc(ln.name)}</strong>${ln.description ? `<div class="muted" style="font-size:12px">${esc(ln.description)}</div>` : ''}</td>
      <td class="num">${esc(ln.quantity ?? '—')} ${esc(UNIT_LABELS[ln.unitCode] || ln.unitCode || '')}</td>
      <td class="num">${fmtMoney(ln.unitPrice, cur)}</td>
      <td class="num">${ln.taxRate != null ? `${esc(ln.taxRate)} %` : '—'} <span class="muted">(${esc(ln.taxCategory || '?')})</span></td>
      <td class="num">${fmtMoney(ln.netAmount, cur)}</td>
    </tr>`).join('');
  const taxRows = (inv.taxBreakdown || []).map((tx) => `
    <div class="inv-total-row"><span>USt ${esc(tx.rate ?? 0)} % (${esc(tx.categoryCode)} · Basis ${fmtMoney(tx.taxableAmount, cur)})</span><span>${fmtMoney(tx.taxAmount, cur)}</span></div>`).join('');
  const exemptions = (inv.taxBreakdown || []).map((x) => x.exemptionReason).filter(Boolean);
  const allNotes = [...new Set([...(inv.notes || []), ...exemptions])];

  return `
    <div class="inv-head">
      <div>
        <div class="inv-brand">${esc(s.name || 'Verkäufer')}</div>
        <div class="muted" style="font-size:13px">${esc(s.street)} &middot; ${esc(s.postalCode)} ${esc(s.city)} (${esc(s.country)})</div>
        <div class="inv-return-line mt-16">${esc(retLine)}</div>
        <div class="mt-12"><strong>${esc(b.name || 'Käufer')}</strong><br>${esc(b.street)}<br>${esc(b.postalCode)} ${esc(b.city)} ${esc(b.country)}</div>
      </div>
      <div class="inv-meta-box">
        <div class="inv-title">${esc(typeLabel)}</div>
        <div class="inv-meta-row"><span>Nummer</span><strong>${esc(inv.invoiceNumber || '—')}</strong></div>
        <div class="inv-meta-row"><span>Datum</span><span>${fmtDateDe(inv.issueDate)}</span></div>
        ${inv.deliveryDate ? `<div class="inv-meta-row"><span>Leistungsdatum</span><span>${fmtDateDe(inv.deliveryDate)}</span></div>` : ''}
        ${inv.dueDate ? `<div class="inv-meta-row"><span>Fällig am</span><span>${fmtDateDe(inv.dueDate)}</span></div>` : ''}
        ${inv.buyerReference ? `<div class="inv-meta-row"><span>Referenz / Leitweg</span><span>${esc(inv.buyerReference)}</span></div>` : ''}
        <div class="inv-meta-row"><span>Profil</span><span>${esc(inv.profileName)}</span></div>
      </div>
    </div>
    <div class="tbl-wrap mt-16">
      <table class="tbl"><thead><tr><th>Pos.</th><th>Beschreibung</th><th class="num">Menge</th><th class="num">Einzelpreis</th><th class="num">USt</th><th class="num">Netto</th></tr></thead>
      <tbody>${linesHtml || '<tr><td colspan="6" class="muted">Keine Positionen</td></tr>'}</tbody></table>
    </div>
    <div class="inv-totals mt-16">
      <div class="inv-total-row"><span>Nettobetrag</span><span>${fmtMoney(t.taxExclusiveTotal, cur)}</span></div>
      ${taxRows}
      <div class="inv-total-row"><span>Bruttobetrag</span><span>${fmtMoney(t.taxInclusiveTotal, cur)}</span></div>
      ${t.prepaidAmount ? `<div class="inv-total-row"><span>Vorauszahlung</span><span>−${fmtMoney(t.prepaidAmount, cur)}</span></div>` : ''}
      <div class="inv-total-row inv-total-grand"><span>Zahlbetrag</span><span>${fmtMoney(t.payableAmount, cur)}</span></div>
    </div>
    ${allNotes.length ? `<div class="mt-16" style="font-size:13px"><strong>Hinweise:</strong><br>${allNotes.map(esc).join('<br>')}</div>` : ''}
    <div class="inv-footer mt-16">
      <div><strong>Zahlung:</strong> ${esc(PAYMENT_MEANS[p.meansCode] || p.meansCode || '—')}${p.iban ? ` &middot; IBAN: <code>${esc(p.iban)}</code>` : ''}${p.bic ? ` &middot; BIC: ${esc(p.bic)}` : ''}${p.paymentId ? ` &middot; Verwendungszweck: ${esc(p.paymentId)}` : ''}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">${s.vatId ? `USt-IdNr.: ${esc(s.vatId)}` : ''}${s.taxNumber ? ` Steuernr.: ${esc(s.taxNumber)}` : ''}${s.contactEmail ? ` &middot; ${esc(s.contactEmail)}` : ''}${s.contactPhone ? ` &middot; ${esc(s.contactPhone)}` : ''}</div>
    </div>`;
}

function runValidation(xmlString, filename, sourceEvent = 'validate_xml') {
  const result = parseAndValidateInvoice(xmlString);
  state.xml = xmlString; state.filename = filename || 'rechnung.xml'; state.result = result;
  const { summary, invoice, findings, status } = result;
  const box = $('val-status');
  box.className = 'status-box no-print ' + (status === 'valid' ? 'status-valid' : status === 'valid_with_warnings' ? 'status-warn' : 'status-invalid');
  const label = status === 'valid' ? 'Gültig — keine Fehler gefunden' : status === 'valid_with_warnings' ? `Gültig mit ${summary.warningCount} Warnung(en)` : `Ungültig — ${summary.errorCount} Fehler gefunden`;
  box.innerHTML = `<div class="status-title">${esc(label)}</div><div class="status-meta">Datei: <strong>${esc(state.filename)}</strong> &middot; ${esc(invoice ? `${invoice.syntax} · ${invoice.profileName}` : 'Unbekanntes Format')} &middot; Prüfquote: ${summary.score} % (${summary.passedCount}/${summary.totalChecks})</div>`;

  const cur = invoice?.currency || 'EUR';
  $('val-kpis').innerHTML = [
    ['Zahlbetrag', invoice ? fmtMoney(invoice.totals.payableAmount, cur) : '—'],
    ['Netto / USt', invoice ? `${fmtMoney(invoice.totals.taxExclusiveTotal, cur)} / ${fmtMoney(invoice.totals.taxTotal, cur)}` : '—'],
    ['Positionen', invoice ? String(invoice.lines.length) : '0'],
    ['Fehler / Warnungen', `${summary.errorCount} / ${summary.warningCount}`]
  ].map(([k, v]) => `<div class="kpi"><div class="kpi-label">${esc(k)}</div><div class="kpi-val">${esc(v)}</div></div>`).join('');

  $('findings-count').textContent = String(findings.length);
  $('invoice-sheet').innerHTML = renderInvoiceSheet(invoice);
  $('finding-list').innerHTML = findings.length
    ? findings.map((f) => `<div class="finding finding-${esc(f.severity)}"><div><span class="finding-code">${esc(f.id)}</span> <span class="finding-bt">${esc(f.bt)}</span> <strong>${esc(f.title)}</strong></div><div class="muted" style="margin-top:4px">${esc(f.message)}</div></div>`).join('')
    : '<div class="finding finding-info"><strong>Alle technischen Prüfregeln bestanden.</strong> Keine Fehler oder Warnungen.</div>';
  $('xml-source').textContent = xmlString;
  $('val-result').classList.remove('hidden');
  switchView(status === 'invalid' ? 'findings' : 'sheet');
  $('val-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  const fmt = invoice?.syntax?.startsWith('UBL') ? 'ubl' : invoice?.syntax?.includes('CII') ? 'cii' : 'unknown';
  track(sourceEvent, fmt);
  track(status === 'valid' ? 'validate_valid' : status === 'valid_with_warnings' ? 'validate_warn' : 'validate_invalid', fmt);
}

async function handleFile(file) {
  if (!file) return;
  if (file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const extracted = await extractXmlFromPdfBytes(bytes, browserInflate);
      const xml = typeof extracted === 'string' ? extracted : (extracted?.xml || '');
      if (!xml) throw new Error(extracted?.error || 'Kein eingebettetes ZUGFeRD-/Factur-X-XML im PDF gefunden.');
      runValidation(xml, `${file.name} (${extracted?.filename || 'factur-x.xml'})`, 'validate_pdf');
    } catch (err) {
      $('val-result').classList.remove('hidden');
      $('val-status').className = 'status-box status-invalid no-print';
      $('val-status').innerHTML = `<div class="status-title">PDF enthält keine lesbare E-Rechnung</div><div class="status-meta">${esc(err.message)}</div>`;
      $('val-kpis').innerHTML = ''; $('invoice-sheet').innerHTML = ''; $('finding-list').innerHTML = ''; $('xml-source').textContent = '';
    }
    return;
  }
  runValidation(await file.text(), file.name, 'validate_xml');
}

function addGenLine(item = { name: 'Beratungsleistung', quantity: 4, unitCode: 'HUR', unitPrice: 120, taxRate: 19 }) {
  const tr = document.createElement('tr');
  const units = ['HUR', 'DAY', 'H87', 'LS', 'MON', 'C62'].map((u) => `<option value="${u}"${u === item.unitCode ? ' selected' : ''}>${u} (${UNIT_LABELS[u] || u})</option>`).join('');
  tr.innerHTML = `
    <td><input type="text" class="gl-name" value="${esc(item.name)}" required></td>
    <td class="num"><input type="number" class="gl-qty" step="0.01" min="0" value="${esc(item.quantity)}" style="width:80px"></td>
    <td><select class="gl-unit">${units}</select></td>
    <td class="num"><input type="number" class="gl-price" step="0.01" min="0" value="${esc(item.unitPrice)}" style="width:95px"></td>
    <td class="num"><input type="number" class="gl-rate" step="0.1" min="0" max="30" value="${esc(item.taxRate)}" style="width:70px"></td>
    <td class="num gl-net">0,00</td>
    <td><button type="button" class="btn btn-danger btn-sm gl-del" aria-label="Entfernen">&times;</button></td>`;
  $('gen-lines-body').appendChild(tr);
  updateGenPreview();
}

function collectGenData() {
  const klein = $('g-klein').checked;
  const lines = Array.from($('gen-lines-body').querySelectorAll('tr')).map((tr, i) => {
    const rate = klein ? 0 : Number(tr.querySelector('.gl-rate').value || 0);
    return {
      id: String(i + 1),
      name: tr.querySelector('.gl-name').value.trim() || `Position ${i + 1}`,
      quantity: Number(tr.querySelector('.gl-qty').value || 0),
      unitCode: tr.querySelector('.gl-unit').value,
      unitPrice: Number(tr.querySelector('.gl-price').value || 0),
      taxRate: rate,
      taxCategory: klein ? 'E' : (rate === 0 ? 'E' : 'S')
    };
  });
  return {
    format: $('g-format').value,
    invoiceNumber: $('g-number').value.trim(),
    currency: ($('g-currency').value.trim() || 'EUR').toUpperCase(),
    issueDate: $('g-date').value,
    dueDate: $('g-due').value,
    deliveryDate: $('g-date').value,
    buyerReference: $('g-buyer-ref').value.trim(),
    note: $('g-note').value.trim(),
    kleinunternehmer: klein,
    seller: {
      name: $('g-s-name').value.trim(), street: $('g-s-street').value.trim(),
      postalCode: $('g-s-zip').value.trim(), city: $('g-s-city').value.trim(),
      country: ($('g-s-country').value.trim() || 'DE').toUpperCase(),
      vatId: $('g-s-vat').value.trim(), taxNumber: klein && !$('g-s-vat').value.trim() ? '143/234/56789' : '',
      electronicAddress: $('g-s-email').value.trim(), contactName: $('g-s-contact').value.trim(),
      contactPhone: $('g-s-phone').value.trim(), contactEmail: $('g-s-email').value.trim()
    },
    buyer: {
      name: $('g-b-name').value.trim(), street: $('g-b-street').value.trim(),
      postalCode: $('g-b-zip').value.trim(), city: $('g-b-city').value.trim(),
      country: ($('g-b-country').value.trim() || 'DE').toUpperCase(),
      electronicAddress: $('g-b-email').value.trim()
    },
    payment: { meansCode: '58', iban: $('g-iban').value.trim(), bic: $('g-bic').value.trim(), paymentId: $('g-number').value.trim() },
    lines
  };
}

function updateGenPreview() {
  const d = collectGenData();
  const c = computeTotals(d);
  const rows = $('gen-lines-body').querySelectorAll('tr');
  c.lines.forEach((ln, i) => { if (rows[i]) rows[i].querySelector('.gl-net').textContent = fmtMoney(ln.netAmount, d.currency); });
  $('gen-totals-preview').textContent = `Netto: ${fmtMoney(c.taxExclusiveTotal, d.currency)} · USt: ${fmtMoney(c.taxTotal, d.currency)} · Brutto: ${fmtMoney(c.payableAmount, d.currency)}`;
}

function buildGenXml() {
  const d = collectGenData();
  const xml = d.format === 'cii' ? generateZugferdCii(d) : generateXRechnungUbl(d);
  track('generate_xml', d.format);
  return { d, xml, fname: `${(d.invoiceNumber || 'rechnung').replace(/[^a-zA-Z0-9_-]/g, '_')}_${d.format}.xml` };
}

function runBatch() {
  const defaults = collectGenData();
  const fmt = $('b-format').value;
  const parsed = parseBatchCsv($('b-csv').value, defaults);
  const box = $('batch-results');
  box.classList.remove('hidden');
  if (!parsed.invoices.length) {
    box.innerHTML = `<div class="finding finding-error"><strong>CSV-Fehler:</strong> ${parsed.errors.map(esc).join(' ')}</div>`;
    return;
  }
  state.batch = parsed.invoices.map((inv, idx) => {
    const xml = fmt === 'cii' ? generateZugferdCii(inv) : generateXRechnungUbl(inv);
    const val = parseAndValidateInvoice(xml);
    return { inv, xml, val, locked: idx >= FREE_BATCH_LIMIT, fname: `${inv.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}_${fmt}.xml` };
  });
  track('batch_csv', fmt);
  const rows = state.batch.map((b, i) => `
    <tr>
      <td><strong>${esc(b.inv.invoiceNumber)}</strong></td>
      <td>${esc(b.inv.buyer.name)}</td>
      <td class="num">${b.inv.lines.length}</td>
      <td class="num">${fmtMoney(b.val.invoice?.totals.payableAmount, b.inv.currency)}</td>
      <td>${b.val.ok ? 'OK' : `${b.val.summary.errorCount} Fehler`}</td>
      <td>${b.locked ? '<button type="button" class="btn btn-accent btn-sm batch-unlock">Pro (19 $)</button>' : `<button type="button" class="btn btn-sm batch-dl" data-idx="${i}">XML</button> <button type="button" class="btn btn-sm batch-view" data-idx="${i}">Prüfen</button>`}</td>
    </tr>`).join('');
  const lockedCount = Math.max(0, state.batch.length - FREE_BATCH_LIMIT);
  box.innerHTML = `<p class="muted">${state.batch.length} Rechnung(en) aus ${parsed.rowCount} CSV-Zeilen erzeugt.${lockedCount ? ` Im Gratis-Test sind die ersten ${FREE_BATCH_LIMIT} Downloads freigeschaltet.` : ''}</p>
    <div class="tbl-wrap mt-12"><table class="tbl"><thead><tr><th>Nr.</th><th>Kunde</th><th class="num">Pos.</th><th class="num">Brutto</th><th>Status</th><th>Aktion</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function init() {
  const samples = getSampleInvoices();
  $$('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  $$('[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  $('btn-nav-faq')?.addEventListener('click', () => switchTab('faq'));
  ['btn-open-pro', 'btn-pro-cta', 'link-pro-footer'].forEach((id) => $(id)?.addEventListener('click', (e) => { e.preventDefault(); openModal('modal-pro'); }));
  ['link-impressum', 'link-datenschutz'].forEach((id) => $(id)?.addEventListener('click', (e) => { e.preventDefault(); openModal('modal-legal'); }));
  $$('[data-close-modal]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.closeModal)));
  $$('.modal-backdrop').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) closeModal(m.id); }));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $$('.modal-backdrop.open').forEach((m) => closeModal(m.id)); });

  const dz = $('dropzone'); const fi = $('file-input');
  dz?.addEventListener('click', () => fi.click());
  dz?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } });
  dz?.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz?.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz?.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('dragover'); handleFile(e.dataTransfer?.files?.[0]); });
  fi?.addEventListener('change', () => { handleFile(fi.files?.[0]); fi.value = ''; });

  $$('[data-sample]').forEach((b) => b.addEventListener('click', async () => {
    const k = b.dataset.sample;
    if (k === 'xrechnung-valid') runValidation(generateXRechnungUbl(samples.xrechnungValid), 'muster-xrechnung-3.0.xml', 'validate_sample');
    else if (k === 'klein-cii') runValidation(generateZugferdCii(samples.kleinunternehmerCii), 'muster-kleinunternehmer-cii.xml', 'validate_sample');
    else if (k === 'xrechnung-broken') runValidation(samples.xrechnungBroken, 'muster-fehlerhaft.xml', 'validate_sample');
    else if (k === 'zugferd-pdf') {
      const cii = generateZugferdCii(samples.kleinunternehmerCii);
      const pdf = buildSampleZugferdPdf(cii, { invoiceNumber: 'KU-2026-088', sellerName: samples.kleinunternehmerCii.seller.name, buyerName: samples.kleinunternehmerCii.buyer.name, total: '1.450,00 EUR' });
      const ext = await extractXmlFromPdfBytes(pdf, browserInflate);
      runValidation(typeof ext === 'string' ? ext : (ext?.xml || cii), 'muster-zugferd-2.3.pdf (factur-x.xml)', 'validate_sample');
    }
  }));

  $('btn-toggle-paste')?.addEventListener('click', () => $('paste-box').classList.toggle('hidden'));
  $('btn-clear-paste')?.addEventListener('click', () => { $('xml-paste').value = ''; });
  $('btn-run-paste')?.addEventListener('click', () => { const v = $('xml-paste').value.trim(); if (v) runValidation(v, 'eingefuegt.xml', 'validate_xml'); });
  $('btn-print-invoice')?.addEventListener('click', () => { switchView('sheet'); track('print_pdf'); window.print(); });
  $('btn-download-json')?.addEventListener('click', () => { if (state.result) downloadBlob(JSON.stringify(state.result, null, 2), 'pruefbericht.json', 'application/json'); });
  $('btn-download-extracted-xml')?.addEventListener('click', () => { if (state.xml) downloadBlob(state.xml, state.filename.replace(/\.pdf.*$/i, '.xml'), 'application/xml'); });
  $('btn-copy-xml')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(state.xml); $('btn-copy-xml').textContent = 'Kopiert!'; setTimeout(() => { $('btn-copy-xml').textContent = 'XML kopieren'; }, 1500); } catch {} });

  addGenLine({ name: 'IT-Beratung & Analyse', quantity: 8, unitCode: 'HUR', unitPrice: 135, taxRate: 19 });
  addGenLine({ name: 'Dokumentation', quantity: 1, unitCode: 'LS', unitPrice: 280, taxRate: 19 });
  $('btn-add-line')?.addEventListener('click', () => addGenLine());
  $('gen-lines-body')?.addEventListener('input', updateGenPreview);
  $('gen-lines-body')?.addEventListener('change', updateGenPreview);
  $('gen-lines-body')?.addEventListener('click', (e) => { if (e.target.closest('.gl-del') && $('gen-lines-body').children.length > 1) { e.target.closest('tr').remove(); updateGenPreview(); } });
  $('g-klein')?.addEventListener('change', updateGenPreview);
  $('g-currency')?.addEventListener('input', updateGenPreview);
  $('gen-form')?.addEventListener('submit', (e) => { e.preventDefault(); const { xml, fname } = buildGenXml(); switchTab('validate'); runValidation(xml, fname, 'validate_xml'); });
  $('btn-gen-download')?.addEventListener('click', () => { const { xml, fname } = buildGenXml(); downloadBlob(xml, fname, 'application/xml'); $('gen-feedback').textContent = `Datei ${fname} heruntergeladen.`; });
  $('btn-gen-zugferd')?.addEventListener('click', () => {
    const d = collectGenData(); const c = computeTotals(d); const xml = generateZugferdCii(d);
    const pdf = buildSampleZugferdPdf(xml, { invoiceNumber: d.invoiceNumber, issueDate: d.issueDate, sellerName: d.seller.name, buyerName: d.buyer.name, total: fmtMoney(c.payableAmount, d.currency) });
    const fname = `${(d.invoiceNumber || 'rechnung').replace(/[^a-zA-Z0-9_-]/g, '_')}_zugferd.pdf`;
    downloadBlob(pdf, fname, 'application/pdf'); $('gen-feedback').textContent = `ZUGFeRD-PDF ${fname} erzeugt.`;
  });

  $('btn-load-sample-csv')?.addEventListener('click', () => { $('b-csv').value = samples.sampleCsv; });
  $('b-file')?.addEventListener('change', async () => { const f = $('b-file').files?.[0]; if (f) $('b-csv').value = await f.text(); });
  $('btn-run-batch')?.addEventListener('click', runBatch);
  $('batch-results')?.addEventListener('click', (e) => {
    const dl = e.target.closest('.batch-dl'); if (dl) { const b = state.batch[Number(dl.dataset.idx)]; if (b) downloadBlob(b.xml, b.fname, 'application/xml'); return; }
    const vw = e.target.closest('.batch-view'); if (vw) { const b = state.batch[Number(vw.dataset.idx)]; if (b) { switchTab('validate'); runValidation(b.xml, b.fname, 'validate_xml'); } return; }
    if (e.target.closest('.batch-unlock')) openModal('modal-pro');
  });

  }

init();
