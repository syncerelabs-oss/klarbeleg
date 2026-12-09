// KlarBeleg EN 16931 / XRechnung 3.0.2 (UBL 2.1) & ZUGFeRD 2.3 (CII) Generator (ESM)
export const XRECHNUNG_CUSTOMIZATION = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
export const XRECHNUNG_PROFILE = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';
export const ZUGFERD_CUSTOMIZATION = 'urn:cen.eu:en16931:2017';
export const KLEINUNTERNEHMER_NOTE = 'Kein Ausweis von Umsatzsteuer, da Kleinunternehmer gemaess Par. 19 UStG.';

const EXEMPTION_DEFAULTS = {
  E: KLEINUNTERNEHMER_NOTE,
  AE: 'Steuerschuldnerschaft des Leistungsempfaengers (Par. 13b UStG).',
  K: 'Steuerfreie innergemeinschaftliche Lieferung.',
  G: 'Steuerfreie Ausfuhrlieferung.',
  O: 'Nicht steuerbarer Umsatz.'
};

function esc(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function round2(n) {
  const num = Number(n) || 0;
  return Math.round((num + (num >= 0 ? 1 : -1) * 1e-12) * 100) / 100;
}

function fmt2(n) {
  return round2(n).toFixed(2);
}

function fmtDateCii(iso) {
  return String(iso || '').replace(/-/g, '').slice(0, 8);
}

function normIsoDate(raw, fallback = '') {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (de) return `${de[3]}-${de[2].padStart(2, '0')}-${de[1].padStart(2, '0')}`;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return fallback;
}

function tag(name, val, attrs) {
  let a = '';
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null && v !== '') a += ` ${k}="${esc(v)}"`;
    }
  }
  return `<${name}${a}>${esc(val)}</${name}>`;
}

export function parseGermanNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let s = String(val == null ? '' : val).trim().replace(/[\u00a0\s€]/g, '').replace(/EUR$/i, '');
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

export function computeTotals(data) {
  const isKlein = Boolean(data?.kleinunternehmer);
  const lines = (data?.lines || []).map((ln, idx) => {
    const quantity = ln.quantity != null ? parseGermanNumber(ln.quantity) : 1;
    const unitPrice = ln.unitPrice != null ? parseGermanNumber(ln.unitPrice) : 0;
    const rawCat = String(ln.taxCategory || (isKlein ? 'E' : 'S')).trim().toUpperCase();
    const taxCategory = isKlein ? 'E' : rawCat;
    const taxRate = isKlein ? 0 : (ln.taxRate != null ? parseGermanNumber(ln.taxRate) : (taxCategory === 'S' ? 19 : 0));
    const netAmount = ln.lineTotal != null ? round2(ln.lineTotal) : round2(quantity * unitPrice);
    return {
      id: String(ln.id || idx + 1),
      name: String(ln.name || `Position ${idx + 1}`).trim(),
      description: String(ln.description || '').trim(),
      quantity,
      unitCode: String(ln.unitCode || 'HUR').trim().toUpperCase(),
      unitPrice: round2(unitPrice),
      taxCategory,
      taxRate: round2(taxRate),
      netAmount,
      exemptionReason: String(ln.exemptionReason || '').trim()
    };
  });

  const groups = new Map();
  for (const ln of lines) {
    const key = `${ln.taxCategory}|${ln.taxRate.toFixed(2)}`;
    const g = groups.get(key) || {
      categoryCode: ln.taxCategory,
      rate: ln.taxRate,
      taxableAmount: 0,
      exemptionReason: ln.exemptionReason || EXEMPTION_DEFAULTS[ln.taxCategory] || ''
    };
    g.taxableAmount = round2(g.taxableAmount + ln.netAmount);
    groups.set(key, g);
  }

  const taxBreakdown = Array.from(groups.values()).map((g) => ({
    ...g,
    taxAmount: round2(g.taxableAmount * g.rate / 100)
  }));

  const lineNetTotal = round2(lines.reduce((s, l) => s + l.netAmount, 0));
  const allowancesTotal = round2(data?.allowancesTotal || 0);
  const chargesTotal = round2(data?.chargesTotal || 0);
  const taxExclusiveTotal = round2(lineNetTotal - allowancesTotal + chargesTotal);
  const taxTotal = round2(taxBreakdown.reduce((s, t) => s + t.taxAmount, 0));
  const taxInclusiveTotal = round2(taxExclusiveTotal + taxTotal);
  const prepaidAmount = round2(data?.prepaidAmount || 0);
  const payableAmount = round2(taxInclusiveTotal - prepaidAmount);

  return { lines, taxBreakdown, lineNetTotal, allowancesTotal, chargesTotal, taxExclusiveTotal, taxTotal, taxInclusiveTotal, prepaidAmount, payableAmount };
}

export function generateXRechnungUbl(data = {}) {
  const cur = String(data.currency || 'EUR').trim().toUpperCase();
  const seller = data.seller || {};
  const buyer = data.buyer || {};
  const payment = data.payment || {};
  const calc = computeTotals(data);
  const issueDate = normIsoDate(data.issueDate, '2026-12-08');
  const dueDate = normIsoDate(data.dueDate, '');
  const deliveryDate = normIsoDate(data.deliveryDate, issueDate);
  const sellerEmail = seller.electronicAddress || seller.contactEmail || seller.email || '';
  const buyerEmail = buyer.electronicAddress || buyer.email || '';
  const notes = [];
  if (data.note) notes.push(String(data.note).trim());
  if (data.kleinunternehmer && !notes.some((n) => n.includes('19 UStG'))) notes.push(KLEINUNTERNEHMER_NOTE);
  const iban = String(payment.iban || '').replace(/\s+/g, '').toUpperCase();
  const meansCode = String(payment.meansCode || '58');

  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">',
    '  ' + tag('cbc:CustomizationID', data.customizationId || XRECHNUNG_CUSTOMIZATION),
    '  ' + tag('cbc:ProfileID', data.profileId || XRECHNUNG_PROFILE),
    '  ' + tag('cbc:ID', data.invoiceNumber || 'RE-2026-1001'),
    '  ' + tag('cbc:IssueDate', issueDate),
    dueDate ? '  ' + tag('cbc:DueDate', dueDate) : '',
    '  ' + tag('cbc:InvoiceTypeCode', data.typeCode || '380'),
    ...notes.map((n) => '  ' + tag('cbc:Note', n)),
    '  ' + tag('cbc:DocumentCurrencyCode', cur),
    data.buyerReference ? '  ' + tag('cbc:BuyerReference', data.buyerReference) : '',
    data.orderReference ? `  <cac:OrderReference>${tag('cbc:ID', data.orderReference)}</cac:OrderReference>` : '',
    '  <cac:AccountingSupplierParty><cac:Party>',
    sellerEmail ? '    ' + tag('cbc:EndpointID', sellerEmail, { schemeID: seller.electronicScheme || 'EM' }) : '',
    `    <cac:PartyName>${tag('cbc:Name', seller.tradingName || seller.name || '')}</cac:PartyName>`,
    '    <cac:PostalAddress>',
    seller.street ? '      ' + tag('cbc:StreetName', seller.street) : '',
    seller.city ? '      ' + tag('cbc:CityName', seller.city) : '',
    seller.postalCode ? '      ' + tag('cbc:PostalZone', seller.postalCode) : '',
    `      <cac:Country>${tag('cbc:IdentificationCode', (seller.country || 'DE').toUpperCase())}</cac:Country>`,
    '    </cac:PostalAddress>',
    seller.vatId ? `    <cac:PartyTaxScheme>${tag('cbc:CompanyID', seller.vatId.replace(/\s+/g, ''))}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '',
    seller.taxNumber ? `    <cac:PartyTaxScheme>${tag('cbc:CompanyID', seller.taxNumber)}<cac:TaxScheme><cbc:ID>FC</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '',
    `    <cac:PartyLegalEntity>${tag('cbc:RegistrationName', seller.name || '')}${seller.legalRegId ? tag('cbc:CompanyID', seller.legalRegId) : ''}</cac:PartyLegalEntity>`,
    '    <cac:Contact>',
    seller.contactName ? '      ' + tag('cbc:Name', seller.contactName) : '',
    seller.contactPhone ? '      ' + tag('cbc:Telephone', seller.contactPhone) : '',
    (seller.contactEmail || sellerEmail) ? '      ' + tag('cbc:ElectronicMail', seller.contactEmail || sellerEmail) : '',
    '    </cac:Contact>',
    '  </cac:Party></cac:AccountingSupplierParty>',
    '  <cac:AccountingCustomerParty><cac:Party>',
    buyerEmail ? '    ' + tag('cbc:EndpointID', buyerEmail, { schemeID: buyer.electronicScheme || 'EM' }) : '',
    `    <cac:PartyName>${tag('cbc:Name', buyer.name || '')}</cac:PartyName>`,
    '    <cac:PostalAddress>',
    buyer.street ? '      ' + tag('cbc:StreetName', buyer.street) : '',
    buyer.city ? '      ' + tag('cbc:CityName', buyer.city) : '',
    buyer.postalCode ? '      ' + tag('cbc:PostalZone', buyer.postalCode) : '',
    `      <cac:Country>${tag('cbc:IdentificationCode', (buyer.country || 'DE').toUpperCase())}</cac:Country>`,
    '    </cac:PostalAddress>',
    buyer.vatId ? `    <cac:PartyTaxScheme>${tag('cbc:CompanyID', buyer.vatId.replace(/\s+/g, ''))}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '',
    `    <cac:PartyLegalEntity>${tag('cbc:RegistrationName', buyer.name || '')}</cac:PartyLegalEntity>`,
    '  </cac:Party></cac:AccountingCustomerParty>',
    deliveryDate ? `  <cac:Delivery>${tag('cbc:ActualDeliveryDate', deliveryDate)}</cac:Delivery>` : '',
    '  <cac:PaymentMeans>',
    '    ' + tag('cbc:PaymentMeansCode', meansCode),
    '    ' + tag('cbc:PaymentID', payment.paymentId || data.invoiceNumber || ''),
    iban ? `    <cac:PayeeFinancialAccount>${tag('cbc:ID', iban)}${tag('cbc:Name', payment.accountName || seller.name || '')}${payment.bic ? `<cac:FinancialInstitutionBranch>${tag('cbc:ID', payment.bic.replace(/\s+/g, '').toUpperCase())}</cac:FinancialInstitutionBranch>` : ''}</cac:PayeeFinancialAccount>` : '',
    '  </cac:PaymentMeans>',
    (data.paymentTerms || data.note) ? `  <cac:PaymentTerms>${tag('cbc:Note', data.paymentTerms || data.note)}</cac:PaymentTerms>` : '',
    '  <cac:TaxTotal>',
    '    ' + tag('cbc:TaxAmount', fmt2(calc.taxTotal), { currencyID: cur }),
    ...calc.taxBreakdown.map((t) => [
      '    <cac:TaxSubtotal>',
      '      ' + tag('cbc:TaxableAmount', fmt2(t.taxableAmount), { currencyID: cur }),
      '      ' + tag('cbc:TaxAmount', fmt2(t.taxAmount), { currencyID: cur }),
      '      <cac:TaxCategory>',
      '        ' + tag('cbc:ID', t.categoryCode),
      t.categoryCode !== 'O' ? '        ' + tag('cbc:Percent', fmt2(t.rate)) : '',
      t.exemptionReason ? '        ' + tag('cbc:TaxExemptionReason', t.exemptionReason) : '',
      '        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>',
      '      </cac:TaxCategory>',
      '    </cac:TaxSubtotal>'
    ].filter(Boolean).join('\n')),
    '  </cac:TaxTotal>',
    '  <cac:LegalMonetaryTotal>',
    '    ' + tag('cbc:LineExtensionAmount', fmt2(calc.lineNetTotal), { currencyID: cur }),
    '    ' + tag('cbc:TaxExclusiveAmount', fmt2(calc.taxExclusiveTotal), { currencyID: cur }),
    '    ' + tag('cbc:TaxInclusiveAmount', fmt2(calc.taxInclusiveTotal), { currencyID: cur }),
    calc.prepaidAmount ? '    ' + tag('cbc:PrepaidAmount', fmt2(calc.prepaidAmount), { currencyID: cur }) : '',
    '    ' + tag('cbc:PayableAmount', fmt2(calc.payableAmount), { currencyID: cur }),
    '  </cac:LegalMonetaryTotal>',
    ...calc.lines.map((ln) => [
      '  <cac:InvoiceLine>',
      '    ' + tag('cbc:ID', ln.id),
      '    ' + tag('cbc:InvoicedQuantity', String(ln.quantity), { unitCode: ln.unitCode }),
      '    ' + tag('cbc:LineExtensionAmount', fmt2(ln.netAmount), { currencyID: cur }),
      '    <cac:Item>',
      ln.description ? '      ' + tag('cbc:Description', ln.description) : '',
      '      ' + tag('cbc:Name', ln.name),
      `      <cac:ClassifiedTaxCategory>${tag('cbc:ID', ln.taxCategory)}${ln.taxCategory !== 'O' ? tag('cbc:Percent', fmt2(ln.taxRate)) : ''}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory>`,
      '    </cac:Item>',
      `    <cac:Price>${tag('cbc:PriceAmount', fmt2(ln.unitPrice), { currencyID: cur })}${tag('cbc:BaseQuantity', '1', { unitCode: ln.unitCode })}</cac:Price>`,
      '  </cac:InvoiceLine>'
    ].filter(Boolean).join('\n')),
    '</ubl:Invoice>'
  ];
  return out.filter(Boolean).join('\n');
}

export function generateZugferdCii(data = {}) {
  const cur = String(data.currency || 'EUR').trim().toUpperCase();
  const seller = data.seller || {};
  const buyer = data.buyer || {};
  const payment = data.payment || {};
  const calc = computeTotals(data);
  const issueDate = normIsoDate(data.issueDate, '2026-12-08');
  const dueDate = normIsoDate(data.dueDate, '');
  const deliveryDate = normIsoDate(data.deliveryDate, issueDate);
  const sellerEmail = seller.electronicAddress || seller.contactEmail || seller.email || '';
  const buyerEmail = buyer.electronicAddress || buyer.email || '';
  const notes = [];
  if (data.note) notes.push(String(data.note).trim());
  if (data.kleinunternehmer && !notes.some((n) => n.includes('19 UStG'))) notes.push(KLEINUNTERNEHMER_NOTE);
  const iban = String(payment.iban || '').replace(/\s+/g, '').toUpperCase();
  const meansCode = String(payment.meansCode || '58');

  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">',
    '  <rsm:ExchangedDocumentContext>',
    `    <ram:GuidelineSpecifiedDocumentContextParameter>${tag('ram:ID', data.customizationId || ZUGFERD_CUSTOMIZATION)}</ram:GuidelineSpecifiedDocumentContextParameter>`,
    '  </rsm:ExchangedDocumentContext>',
    '  <rsm:ExchangedDocument>',
    '    ' + tag('ram:ID', data.invoiceNumber || 'RE-2026-1001'),
    '    ' + tag('ram:TypeCode', data.typeCode || '380'),
    `    <ram:IssueDateTime>${tag('udt:DateTimeString', fmtDateCii(issueDate), { format: '102' })}</ram:IssueDateTime>`,
    ...notes.map((n) => `    <ram:IncludedNote>${tag('ram:Content', n)}</ram:IncludedNote>`),
    '  </rsm:ExchangedDocument>',
    '  <rsm:SupplyChainTradeTransaction>',
    ...calc.lines.map((ln) => [
      '    <ram:IncludedSupplyChainTradeLineItem>',
      `      <ram:AssociatedDocumentLineDocument>${tag('ram:LineID', ln.id)}</ram:AssociatedDocumentLineDocument>`,
      `      <ram:SpecifiedTradeProduct>${tag('ram:Name', ln.name)}${ln.description ? tag('ram:Description', ln.description) : ''}</ram:SpecifiedTradeProduct>`,
      `      <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice>${tag('ram:ChargeAmount', fmt2(ln.unitPrice))}${tag('ram:BasisQuantity', '1', { unitCode: ln.unitCode })}</ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>`,
      `      <ram:SpecifiedLineTradeDelivery>${tag('ram:BilledQuantity', String(ln.quantity), { unitCode: ln.unitCode })}</ram:SpecifiedLineTradeDelivery>`,
      '      <ram:SpecifiedLineTradeSettlement>',
      `        <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode>${tag('ram:CategoryCode', ln.taxCategory)}${ln.taxCategory !== 'O' ? tag('ram:RateApplicablePercent', fmt2(ln.taxRate)) : ''}</ram:ApplicableTradeTax>`,
      `        <ram:SpecifiedTradeSettlementLineMonetarySummation>${tag('ram:LineTotalAmount', fmt2(ln.netAmount))}</ram:SpecifiedTradeSettlementLineMonetarySummation>`,
      '      </ram:SpecifiedLineTradeSettlement>',
      '    </ram:IncludedSupplyChainTradeLineItem>'
    ].join('\n')),
    '    <ram:ApplicableHeaderTradeAgreement>',
    data.buyerReference ? '      ' + tag('ram:BuyerReference', data.buyerReference) : '',
    '      <ram:SellerTradeParty>',
    '        ' + tag('ram:Name', seller.name || ''),
    '        <ram:DefinedTradeContact>',
    seller.contactName ? '          ' + tag('ram:PersonName', seller.contactName) : '',
    seller.contactPhone ? `          <ram:TelephoneUniversalCommunication>${tag('ram:CompleteNumber', seller.contactPhone)}</ram:TelephoneUniversalCommunication>` : '',
    (seller.contactEmail || sellerEmail) ? `          <ram:EmailURIUniversalCommunication>${tag('ram:URIID', seller.contactEmail || sellerEmail)}</ram:EmailURIUniversalCommunication>` : '',
    '        </ram:DefinedTradeContact>',
    '        <ram:PostalTradeAddress>',
    seller.postalCode ? '          ' + tag('ram:PostcodeCode', seller.postalCode) : '',
    seller.street ? '          ' + tag('ram:LineOne', seller.street) : '',
    seller.city ? '          ' + tag('ram:CityName', seller.city) : '',
    '          ' + tag('ram:CountryID', (seller.country || 'DE').toUpperCase()),
    '        </ram:PostalTradeAddress>',
    sellerEmail ? `        <ram:URIUniversalCommunication>${tag('ram:URIID', sellerEmail, { schemeID: seller.electronicScheme || 'EM' })}</ram:URIUniversalCommunication>` : '',
    seller.vatId ? `        <ram:SpecifiedTaxRegistration>${tag('ram:ID', seller.vatId.replace(/\s+/g, ''), { schemeID: 'VA' })}</ram:SpecifiedTaxRegistration>` : '',
    seller.taxNumber ? `        <ram:SpecifiedTaxRegistration>${tag('ram:ID', seller.taxNumber, { schemeID: 'FC' })}</ram:SpecifiedTaxRegistration>` : '',
    '      </ram:SellerTradeParty>',
    '      <ram:BuyerTradeParty>',
    '        ' + tag('ram:Name', buyer.name || ''),
    '        <ram:PostalTradeAddress>',
    buyer.postalCode ? '          ' + tag('ram:PostcodeCode', buyer.postalCode) : '',
    buyer.street ? '          ' + tag('ram:LineOne', buyer.street) : '',
    buyer.city ? '          ' + tag('ram:CityName', buyer.city) : '',
    '          ' + tag('ram:CountryID', (buyer.country || 'DE').toUpperCase()),
    '        </ram:PostalTradeAddress>',
    buyerEmail ? `        <ram:URIUniversalCommunication>${tag('ram:URIID', buyerEmail, { schemeID: buyer.electronicScheme || 'EM' })}</ram:URIUniversalCommunication>` : '',
    buyer.vatId ? `        <ram:SpecifiedTaxRegistration>${tag('ram:ID', buyer.vatId.replace(/\s+/g, ''), { schemeID: 'VA' })}</ram:SpecifiedTaxRegistration>` : '',
    '      </ram:BuyerTradeParty>',
    '    </ram:ApplicableHeaderTradeAgreement>',
    '    <ram:ApplicableHeaderTradeDelivery>',
    deliveryDate ? `      <ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>${tag('udt:DateTimeString', fmtDateCii(deliveryDate), { format: '102' })}</ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent>` : '',
    '    </ram:ApplicableHeaderTradeDelivery>',
    '    <ram:ApplicableHeaderTradeSettlement>',
    '      ' + tag('ram:PaymentReference', payment.paymentId || data.invoiceNumber || ''),
    '      ' + tag('ram:InvoiceCurrencyCode', cur),
    '      <ram:SpecifiedTradeSettlementPaymentMeans>',
    '        ' + tag('ram:TypeCode', meansCode),
    iban ? `        <ram:PayeePartyCreditorFinancialAccount>${tag('ram:IBANID', iban)}${tag('ram:AccountName', payment.accountName || seller.name || '')}</ram:PayeePartyCreditorFinancialAccount>` : '',
    payment.bic ? `        <ram:PayeeSpecifiedCreditorFinancialInstitution>${tag('ram:BICID', payment.bic.replace(/\s+/g, '').toUpperCase())}</ram:PayeeSpecifiedCreditorFinancialInstitution>` : '',
    '      </ram:SpecifiedTradeSettlementPaymentMeans>',
    ...calc.taxBreakdown.map((t) => [
      '      <ram:ApplicableTradeTax>',
      '        ' + tag('ram:CalculatedAmount', fmt2(t.taxAmount)),
      '        <ram:TypeCode>VAT</ram:TypeCode>',
      t.exemptionReason ? '        ' + tag('ram:ExemptionReason', t.exemptionReason) : '',
      '        ' + tag('ram:BasisAmount', fmt2(t.taxableAmount)),
      '        ' + tag('ram:CategoryCode', t.categoryCode),
      t.categoryCode !== 'O' ? '        ' + tag('ram:RateApplicablePercent', fmt2(t.rate)) : '',
      '      </ram:ApplicableTradeTax>'
    ].filter(Boolean).join('\n')),
    '      <ram:SpecifiedTradePaymentTerms>',
    (data.paymentTerms || data.note) ? '        ' + tag('ram:Description', data.paymentTerms || data.note) : '',
    dueDate ? `        <ram:DueDateDateTime>${tag('udt:DateTimeString', fmtDateCii(dueDate), { format: '102' })}</ram:DueDateDateTime>` : '',
    '      </ram:SpecifiedTradePaymentTerms>',
    '      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>',
    '        ' + tag('ram:LineTotalAmount', fmt2(calc.lineNetTotal)),
    '        ' + tag('ram:TaxBasisTotalAmount', fmt2(calc.taxExclusiveTotal)),
    '        ' + tag('ram:TaxTotalAmount', fmt2(calc.taxTotal), { currencyID: cur }),
    '        ' + tag('ram:GrandTotalAmount', fmt2(calc.taxInclusiveTotal)),
    calc.prepaidAmount ? '        ' + tag('ram:TotalPrepaidAmount', fmt2(calc.prepaidAmount)) : '',
    '        ' + tag('ram:DuePayableAmount', fmt2(calc.payableAmount)),
    '      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>',
    '    </ram:ApplicableHeaderTradeSettlement>',
    '  </rsm:SupplyChainTradeTransaction>',
    '</rsm:CrossIndustryInvoice>'
  ];
  return out.filter(Boolean).join('\n');
}

function splitCsvLine(line, delim) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === delim) {
      out.push(cur.trim()); cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function normKey(h) {
  return String(h || '').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]/g, '');
}

export function parseBatchCsv(csvText, defaults = {}) {
  const clean = String(csvText || '').replace(/^\uFEFF/, '').trim();
  if (!clean) return { ok: false, invoices: [], errors: ['CSV-Inhalt ist leer.'], rowCount: 0 };
  const rows = clean.split(/\r?\n/).filter((r) => r.trim().length > 0);
  if (rows.length < 2) return { ok: false, invoices: [], errors: ['CSV braucht mindestens Kopfzeile und eine Datenzeile.'], rowCount: 0 };
  const first = rows[0];
  const delim = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  const headers = splitCsvLine(first, delim).map(normKey);
  const col = (...names) => headers.findIndex((h) => names.includes(h));
  const idx = {
    nr: col('rechnungsnummer', 'invoicenumber', 'rechnungnr', 'nr', 'id'),
    date: col('rechnungsdatum', 'issuedate', 'datum'),
    due: col('faelligkeitsdatum', 'duedate', 'faellig', 'faelligam'),
    ref: col('leitwegid', 'kaeuferreferenz', 'buyerreference', 'referenz'),
    cur: col('waehrung', 'currency'),
    bName: col('kundename', 'buyername', 'kunde', 'empfaenger'),
    bStreet: col('kundestrasse', 'buyerstreet', 'strasse'),
    bZip: col('kundeplz', 'buyerzip', 'buyerpostal', 'plz'),
    bCity: col('kundeort', 'buyercity', 'ort', 'stadt'),
    bCountry: col('kundeland', 'buyercountry', 'land'),
    bEmail: col('kundeemail', 'buyeremail', 'email'),
    item: col('bezeichnung', 'position', 'itemname', 'beschreibung', 'leistung'),
    qty: col('menge', 'quantity', 'anzahl'),
    unit: col('einheit', 'unit', 'unitcode'),
    price: col('einzelpreis', 'unitprice', 'preis', 'nettopreis'),
    rate: col('ustsatz', 'taxrate', 'ust', 'mwst', 'steuersatz'),
    cat: col('ustkategorie', 'taxcategory', 'steuerkategorie'),
    note: col('hinweis', 'note', 'notiz')
  };
  const errors = [];
  if (idx.nr < 0) errors.push('Spalte Rechnungsnummer fehlt.');
  if (idx.bName < 0) errors.push('Spalte Kunde_Name fehlt.');
  if (idx.item < 0) errors.push('Spalte Bezeichnung/Position fehlt.');
  if (errors.length) return { ok: false, invoices: [], errors, rowCount: rows.length - 1 };

  const get = (cells, i, fb = '') => (i >= 0 && cells[i] !== undefined && cells[i] !== '' ? cells[i] : fb);
  const grouped = new Map();
  for (let r = 1; r < rows.length; r++) {
    const cells = splitCsvLine(rows[r], delim);
    const nr = get(cells, idx.nr);
    if (!nr) { errors.push(`Zeile ${r + 1}: Rechnungsnummer leer.`); continue; }
    if (!grouped.has(nr)) {
      grouped.set(nr, {
        invoiceNumber: nr,
        issueDate: normIsoDate(get(cells, idx.date), defaults.issueDate || '2026-12-08'),
        dueDate: normIsoDate(get(cells, idx.due), defaults.dueDate || '2026-12-22'),
        buyerReference: get(cells, idx.ref, nr),
        currency: get(cells, idx.cur, defaults.currency || 'EUR').toUpperCase(),
        note: get(cells, idx.note, defaults.note || 'Zahlbar innerhalb von 14 Tagen ohne Abzug.'),
        kleinunternehmer: Boolean(defaults.kleinunternehmer),
        seller: { ...(defaults.seller || {}) },
        payment: { ...(defaults.payment || {}) },
        buyer: {
          name: get(cells, idx.bName),
          street: get(cells, idx.bStreet),
          postalCode: get(cells, idx.bZip),
          city: get(cells, idx.bCity),
          country: get(cells, idx.bCountry, 'DE').toUpperCase(),
          electronicAddress: get(cells, idx.bEmail, 'rechnung@kunde.example')
        },
        lines: []
      });
    }
    const inv = grouped.get(nr);
    const rate = parseGermanNumber(get(cells, idx.rate, defaults.kleinunternehmer ? '0' : '19'));
    const cat = get(cells, idx.cat, defaults.kleinunternehmer ? 'E' : (rate === 0 ? 'E' : 'S')).toUpperCase();
    inv.lines.push({
      id: String(inv.lines.length + 1),
      name: get(cells, idx.item, 'Leistung'),
      quantity: parseGermanNumber(get(cells, idx.qty, '1')),
      unitCode: get(cells, idx.unit, 'HUR').toUpperCase(),
      unitPrice: parseGermanNumber(get(cells, idx.price, '0')),
      taxRate: rate,
      taxCategory: cat
    });
  }
  return { ok: errors.length === 0 && grouped.size > 0, invoices: Array.from(grouped.values()), errors, rowCount: rows.length - 1 };
}

function pdfText(str) {
  return String(str || '')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss').replace(/€/g, 'EUR').replace(/§/g, 'Par. ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

export function buildSampleZugferdPdf(xmlString, meta = {}) {
  const enc = new TextEncoder();
  const xmlBytes = enc.encode(String(xmlString || ''));
  const fname = 'factur-x.xml';
  const lines = [
    'ZUGFeRD 2.3 / Factur-X Hybrid-Rechnung (KlarBeleg Demo)',
    `Rechnungsnummer: ${meta.invoiceNumber || 'RE-2026-2001'}`,
    `Rechnungsdatum:  ${meta.issueDate || '2026-12-08'}`,
    `Verkaeufer:      ${meta.sellerName || 'Studio Nordwind Design'}`,
    `Kaeufer:         ${meta.buyerName || 'Kunde Technik AG'}`,
    `Gesamtbetrag:    ${meta.total || '1.450,00 EUR'}`,
    'Eingebettete EN 16931 XML-Datei: factur-x.xml (PDF /EmbeddedFile)'
  ];
  const streamLines = ['BT', '/F1 15 Tf', '50 780 Td', `(${pdfText(lines[0])}) Tj`, '/F1 11 Tf', '0 -30 Td'];
  for (let i = 1; i < lines.length; i++) streamLines.push(`(${pdfText(lines[i])}) Tj`, '0 -20 Td');
  streamLines.push('ET');
  const pageBytes = enc.encode(streamLines.join('\n'));

  const header = new Uint8Array([...enc.encode('%PDF-1.7\n%'), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
  const chunks = [header];
  let offset = header.length;
  const offsets = [0];
  const push = (u8) => { chunks.push(u8); offset += u8.length; };
  const pushObj = (num, headStr, bodyBytes) => {
    offsets[num] = offset;
    push(enc.encode(`${num} 0 obj\n${headStr}`));
    if (bodyBytes) { push(enc.encode('\nstream\n')); push(bodyBytes); push(enc.encode('\nendstream')); }
    push(enc.encode('\nendobj\n'));
  };

  pushObj(1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 6 0 R >> /AF [5 0 R] >>');
  pushObj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  pushObj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 8 0 R >> >> /Contents 4 0 R >>');
  pushObj(4, `<< /Length ${pageBytes.length} >>`, pageBytes);
  pushObj(5, `<< /Type /Filespec /F (${fname}) /UF (${fname}) /Desc (ZUGFeRD EN 16931 XML) /AFRelationship /Alternative /EF << /F 7 0 R /UF 7 0 R >> >>`);
  pushObj(6, `<< /Names [(${fname}) 5 0 R] >>`);
  pushObj(7, `<< /Type /EmbeddedFile /Subtype /text#2Fxml /Length ${xmlBytes.length} >>`, xmlBytes);
  pushObj(8, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const xrefPos = offset;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  push(enc.encode(xref));

  const pdf = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) { pdf.set(c, pos); pos += c.length; }
  return pdf;
}

export function getSampleInvoices() {
  const xrechnungValid = {
    invoiceNumber: 'RE-2026-1042',
    issueDate: '2026-12-08',
    dueDate: '2026-12-22',
    deliveryDate: '2026-12-08',
    typeCode: '380',
    currency: 'EUR',
    buyerReference: '991-12345-67',
    note: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.',
    seller: {
      name: 'Muster Beratung GmbH',
      street: 'Friedrichstrasse 120',
      postalCode: '10117',
      city: 'Berlin',
      country: 'DE',
      vatId: 'DE123456789',
      electronicAddress: 'rechnung@muster-beratung.example',
      contactName: 'Anna Beispiel',
      contactPhone: '+49 30 1234567',
      contactEmail: 'rechnung@muster-beratung.example'
    },
    buyer: {
      name: 'Kunde Technik AG',
      street: 'Leopoldstrasse 44',
      postalCode: '80802',
      city: 'Muenchen',
      country: 'DE',
      vatId: 'DE987654321',
      electronicAddress: 'eingang@kunde-technik.example'
    },
    payment: { meansCode: '58', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX', paymentId: 'RE-2026-1042' },
    lines: [
      { id: '1', name: 'EN 16931 Prozessberatung & Workshop', quantity: 8, unitCode: 'HUR', unitPrice: 145, taxCategory: 'S', taxRate: 19 },
      { id: '2', name: 'Dokumentation & Pruefprotokoll', quantity: 1, unitCode: 'LS', unitPrice: 390, taxCategory: 'S', taxRate: 19 }
    ]
  };

  const kleinunternehmerCii = {
    invoiceNumber: 'KU-2026-088',
    issueDate: '2026-12-08',
    dueDate: '2026-12-22',
    deliveryDate: '2026-12-05',
    typeCode: '380',
    currency: 'EUR',
    buyerReference: 'PO-2026-411',
    kleinunternehmer: true,
    note: 'Zahlbar innerhalb von 14 Tagen. ' + KLEINUNTERNEHMER_NOTE,
    seller: {
      name: 'Studio Nordwind Design (Inh. Lea Weber)',
      street: 'Eppendorfer Weg 91',
      postalCode: '20259',
      city: 'Hamburg',
      country: 'DE',
      taxNumber: '143/234/56789',
      electronicAddress: 'billing@nordwind.example',
      contactName: 'Lea Weber',
      contactPhone: '+49 40 987654',
      contactEmail: 'billing@nordwind.example'
    },
    buyer: {
      name: 'Alster Handel GmbH',
      street: 'Moenckebergstrasse 12',
      postalCode: '20095',
      city: 'Hamburg',
      country: 'DE',
      electronicAddress: 'rechnungen@alster-handel.example'
    },
    payment: { meansCode: '58', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX', paymentId: 'KU-2026-088' },
    lines: [
      { id: '1', name: 'Corporate Webdesign Entwurf (Sprint 1)', quantity: 1, unitCode: 'LS', unitPrice: 950, taxCategory: 'E', taxRate: 0 },
      { id: '2', name: 'Icon-Set & Typografie-Leitfaden', quantity: 5, unitCode: 'HUR', unitPrice: 100, taxCategory: 'E', taxRate: 0 }
    ]
  };

  const xrechnungBroken = generateXRechnungUbl({
    ...xrechnungValid,
    invoiceNumber: 'ERR-2026-009',
    buyerReference: '',
    buyer: { ...xrechnungValid.buyer, electronicAddress: '' },
    payment: { meansCode: '58', iban: 'DE00370400440532013000', paymentId: 'ERR-2026-009' }
  }).replace('<cbc:PayableAmount currencyID="EUR">1844.50</cbc:PayableAmount>', '<cbc:PayableAmount currencyID="EUR">1999.99</cbc:PayableAmount>');

  const sampleCsv = [
    'Rechnungsnummer;Rechnungsdatum;Faelligkeitsdatum;Leitweg_ID;Kunde_Name;Kunde_Strasse;Kunde_PLZ;Kunde_Ort;Kunde_Land;Kunde_Email;Bezeichnung;Menge;Einheit;Einzelpreis;USt_Satz',
    'RE-2026-3001;08.12.2026;22.12.2026;991-10001-01;Nordbau GmbH;Hafenstrasse 5;28217;Bremen;DE;fi@nordbau.example;IT-Wartung Dezember;4;HUR;125,00;19',
    'RE-2026-3001;08.12.2026;22.12.2026;991-10001-01;Nordbau GmbH;Hafenstrasse 5;28217;Bremen;DE;fi@nordbau.example;Backup-Lizenz;1;LS;89,50;19',
    'RE-2026-3002;08.12.2026;22.12.2026;992-20002-02;RheinLogistik AG;Rheinallee 18;50679;Koeln;DE;ap@rheinlog.example;Security-Audit;2;DAY;980,00;19',
    'RE-2026-3003;08.12.2026;22.12.2026;993-30003-03;IsarWerk KG;Talstrasse 9;80331;Muenchen;DE;inv@isarwerk.example;Schulung E-Rechnung;3,5;HUR;140,00;19'
  ].join('\n');

  return { xrechnungValid, kleinunternehmerCii, xrechnungBroken, sampleCsv };
}
