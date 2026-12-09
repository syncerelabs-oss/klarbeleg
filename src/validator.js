// EN 16931 / XRechnung 3.0 / ZUGFeRD 2.x (UBL 2.1 + CII D16B) parser & validator
import { parseXml, findPath, findAllPath, textAt, attrAt } from './xml-utils.js';

export const TYPE_CODES = {
  '380': 'Handelsrechnung',
  '381': 'Gutschrift (Credit Note)',
  '384': 'Korrekturrechnung',
  '389': 'Selbstfakturierte Rechnung (Gutschrift)',
  '326': 'Teilrechnung',
  '386': 'Vorauszahlungsrechnung',
  '751': 'Rechnungsinformation',
  '875': 'Teilrechnung (Bauleistung)',
  '876': 'Teilschlussrechnung (Bauleistung)',
  '877': 'Schlussrechnung (Bauleistung)'
};

export const PAYMENT_MEANS = {
  '10': 'Barzahlung',
  '30': 'Ueberweisung',
  '42': 'Zahlung auf Bankkonto',
  '48': 'Kartenzahlung',
  '49': 'Lastschrift',
  '57': 'Dauerauftrag',
  '58': 'SEPA-Ueberweisung',
  '59': 'SEPA-Lastschrift',
  '97': 'Verrechnung'
};

export const VAT_CATEGORIES = {
  S: 'Standardsteuersatz',
  Z: 'Nullsteuersatz (0 %)',
  E: 'Steuerbefreit (§ 4 UStG / Kleinunternehmer)',
  AE: 'Reverse Charge (§ 13b UStG)',
  K: 'Innergemeinschaftliche Lieferung',
  G: 'Ausfuhrlieferung (Drittland)',
  O: 'Nicht steuerbar',
  L: 'IGIC (Kanaren)',
  M: 'IPSI (Ceuta/Melilla)'
};

export const UNIT_LABELS = {
  H87: 'Stk.',
  C62: 'Stk.',
  HUR: 'Std.',
  DAY: 'Tage',
  MON: 'Mon.',
  LS: 'Pausch.',
  XPK: 'Pkt.',
  KGM: 'kg',
  MTR: 'm',
  MTK: 'm2',
  LTR: 'l',
  SET: 'Set'
};

function toNum(val) {
  if (val === '' || val === null || val === undefined) return null;
  const n = Number(String(val).trim());
  return Number.isFinite(n) ? n : null;
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeDate(raw, fmt) {
  if (!raw) return '';
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if ((fmt === '102' || !fmt) && /^\d{8}$/.test(s)) {
    return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
  }
  return s;
}

function isValidIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateIban(raw) {
  if (!raw) return { valid: false, reason: 'Leer' };
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) {
    return { valid: false, reason: 'Ungueltiges IBAN-Format' };
  }
  const lens = { DE: 22, AT: 20, CH: 21, FR: 27, NL: 18, BE: 16, IT: 27, ES: 24, LU: 20, PL: 28 };
  const cc = iban.slice(0, 2);
  if (lens[cc] && iban.length !== lens[cc]) {
    return { valid: false, reason: cc + '-IBAN muss ' + lens[cc] + ' Zeichen lang sein (gefunden: ' + iban.length + ')' };
  }
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      rem = (rem * 10 + (code - 48)) % 97;
    } else {
      const val = code - 55;
      rem = (rem * 10 + Math.floor(val / 10)) % 97;
      rem = (rem * 10 + (val % 10)) % 97;
    }
  }
  return rem === 1 ? { valid: true, iban } : { valid: false, reason: 'IBAN-Pruefziffer (MOD-97) ungueltig' };
}

function detectProfile(profileId) {
  const id = (profileId || '').toLowerCase();
  if (!id) return { name: 'Unbekannt', isXRechnung: false, isXRechnung3: false, ustg14Ok: false, level: 'unknown' };
  if (id.includes('xrechnung_3.')) {
    return { name: 'XRechnung 3.0', isXRechnung: true, isXRechnung3: true, ustg14Ok: true, level: 'xrechnung3' };
  }
  if (id.includes('xrechnung_2.') || id.includes('xrechnung_1.')) {
    return { name: 'XRechnung (aeltere Version)', isXRechnung: true, isXRechnung3: false, ustg14Ok: true, level: 'xrechnung_old' };
  }
  if (id.includes('peppol.eu:poacc:billing:3.0')) {
    return { name: 'Peppol BIS Billing 3.0', isXRechnung: false, isXRechnung3: false, ustg14Ok: true, level: 'peppol' };
  }
  if (id.includes('extended')) {
    return { name: 'ZUGFeRD / Factur-X EXTENDED', isXRechnung: false, isXRechnung3: false, ustg14Ok: true, level: 'extended' };
  }
  if (id.includes('basicwl')) {
    return { name: 'ZUGFeRD / Factur-X BASIC WL (nicht § 14 UStG konform)', isXRechnung: false, isXRechnung3: false, ustg14Ok: false, level: 'basicwl' };
  }
  if (id.includes('minimum')) {
    return { name: 'ZUGFeRD / Factur-X MINIMUM (nicht § 14 UStG konform)', isXRechnung: false, isXRechnung3: false, ustg14Ok: false, level: 'minimum' };
  }
  if (id.includes('basic')) {
    return { name: 'ZUGFeRD / Factur-X BASIC', isXRechnung: false, isXRechnung3: false, ustg14Ok: true, level: 'basic' };
  }
  if (id.includes('en16931:2017')) {
    return { name: 'EN 16931 / ZUGFeRD COMFORT', isXRechnung: false, isXRechnung3: false, ustg14Ok: true, level: 'en16931' };
  }
  return { name: 'Benutzerdefiniertes Profil', isXRechnung: false, isXRechnung3: false, ustg14Ok: false, level: 'custom' };
}

function extractUbl(root) {
  const isCreditNote = root.local === 'CreditNote';
  const lineTag = isCreditNote ? 'CreditNoteLine' : 'InvoiceLine';
  const qtyTag = isCreditNote ? 'CreditedQuantity' : 'InvoicedQuantity';
  const typeTag = isCreditNote ? 'CreditNoteTypeCode' : 'InvoiceTypeCode';

  const sellerParty = findPath(root, ['AccountingSupplierParty', 'Party']);
  const buyerParty = findPath(root, ['AccountingCustomerParty', 'Party']);
  const sellerTaxSchemes = findAllPath(sellerParty, ['PartyTaxScheme']);
  let sellerVatId = '';
  let sellerTaxNum = '';
  for (const pts of sellerTaxSchemes) {
    const scheme = textAt(pts, ['TaxScheme', 'ID']).toUpperCase();
    const cid = textAt(pts, ['CompanyID']);
    if (scheme === 'VAT') sellerVatId = cid;
    else if (cid) sellerTaxNum = cid;
  }
  const buyerTaxSchemes = findAllPath(buyerParty, ['PartyTaxScheme']);
  let buyerVatId = '';
  for (const pts of buyerTaxSchemes) {
    if (textAt(pts, ['TaxScheme', 'ID']).toUpperCase() === 'VAT') buyerVatId = textAt(pts, ['CompanyID']);
  }

  const pm = findPath(root, ['PaymentMeans']);
  const totals = findPath(root, ['LegalMonetaryTotal']);
  const taxTotalNode = findAllPath(root, ['TaxTotal']).find((n) => findAllPath(n, ['TaxSubtotal']).length > 0) || findPath(root, ['TaxTotal']);

  const taxBreakdown = findAllPath(taxTotalNode, ['TaxSubtotal']).map((st) => ({
    taxableAmount: toNum(textAt(st, ['TaxableAmount'])),
    taxAmount: toNum(textAt(st, ['TaxAmount'])),
    categoryCode: textAt(st, ['TaxCategory', 'ID']),
    rate: toNum(textAt(st, ['TaxCategory', 'Percent'])),
    exemptionReason: textAt(st, ['TaxCategory', 'TaxExemptionReason']),
    exemptionCode: textAt(st, ['TaxCategory', 'TaxExemptionReasonCode'])
  }));

  const allowancesCharges = findAllPath(root, ['AllowanceCharge']).map((ac) => ({
    isCharge: textAt(ac, ['ChargeIndicator']).toLowerCase() === 'true',
    reason: textAt(ac, ['AllowanceChargeReason']),
    amount: toNum(textAt(ac, ['Amount'])),
    categoryCode: textAt(ac, ['TaxCategory', 'ID']),
    rate: toNum(textAt(ac, ['TaxCategory', 'Percent']))
  }));

  const lines = findAllPath(root, [lineTag]).map((ln) => ({
    id: textAt(ln, ['ID']),
    quantity: toNum(textAt(ln, [qtyTag])),
    unitCode: attrAt(ln, [qtyTag], 'unitCode'),
    netAmount: toNum(textAt(ln, ['LineExtensionAmount'])),
    name: textAt(ln, ['Item', 'Name']),
    description: textAt(ln, ['Item', 'Description']),
    sellerItemId: textAt(ln, ['Item', 'SellersItemIdentification', 'ID']),
    taxCategory: textAt(ln, ['Item', 'ClassifiedTaxCategory', 'ID']),
    taxRate: toNum(textAt(ln, ['Item', 'ClassifiedTaxCategory', 'Percent'])),
    unitPrice: toNum(textAt(ln, ['Price', 'PriceAmount'])),
    baseQuantity: toNum(textAt(ln, ['Price', 'BaseQuantity'])) || 1
  }));

  const profileId = textAt(root, ['CustomizationID']);
  const profile = detectProfile(profileId);
  const sellerName = textAt(sellerParty, ['PartyLegalEntity', 'RegistrationName']) || textAt(sellerParty, ['PartyName', 'Name']);
  const buyerName = textAt(buyerParty, ['PartyLegalEntity', 'RegistrationName']) || textAt(buyerParty, ['PartyName', 'Name']);

  return {
    syntax: isCreditNote ? 'UBL 2.1 CreditNote' : 'UBL 2.1 Invoice',
    isCreditNote,
    profileId,
    profileName: profile.name,
    isXRechnung: profile.isXRechnung,
    isXRechnung3: profile.isXRechnung3,
    ustg14CompliantProfile: profile.ustg14Ok,
    profileLevel: profile.level,
    businessProcess: textAt(root, ['ProfileID']),
    invoiceNumber: textAt(root, ['ID']),
    issueDate: normalizeDate(textAt(root, ['IssueDate'])),
    dueDate: normalizeDate(textAt(root, ['DueDate'])),
    typeCode: textAt(root, [typeTag]) || (isCreditNote ? '381' : ''),
    currency: textAt(root, ['DocumentCurrencyCode']),
    buyerReference: textAt(root, ['BuyerReference']),
    orderReference: textAt(root, ['OrderReference', 'ID']),
    contractReference: textAt(root, ['ContractDocumentReference', 'ID']),
    deliveryDate: normalizeDate(textAt(root, ['Delivery', 'ActualDeliveryDate'])),
    billingPeriodStart: normalizeDate(textAt(root, ['InvoicePeriod', 'StartDate'])),
    billingPeriodEnd: normalizeDate(textAt(root, ['InvoicePeriod', 'EndDate'])),
    notes: findAllPath(root, ['Note']).map((n) => n.text.trim()).filter(Boolean),
    paymentTerms: textAt(root, ['PaymentTerms', 'Note']),
    seller: {
      name: sellerName,
      tradingName: textAt(sellerParty, ['PartyName', 'Name']),
      vatId: sellerVatId,
      taxNumber: sellerTaxNum,
      legalRegId: textAt(sellerParty, ['PartyLegalEntity', 'CompanyID']),
      electronicAddress: textAt(sellerParty, ['EndpointID']),
      electronicScheme: attrAt(sellerParty, ['EndpointID'], 'schemeID'),
      street: textAt(sellerParty, ['PostalAddress', 'StreetName']),
      additionalStreet: textAt(sellerParty, ['PostalAddress', 'AdditionalStreetName']),
      city: textAt(sellerParty, ['PostalAddress', 'CityName']),
      postalCode: textAt(sellerParty, ['PostalAddress', 'PostalZone']),
      country: textAt(sellerParty, ['PostalAddress', 'Country', 'IdentificationCode']),
      contactName: textAt(sellerParty, ['Contact', 'Name']),
      contactPhone: textAt(sellerParty, ['Contact', 'Telephone']),
      contactEmail: textAt(sellerParty, ['Contact', 'ElectronicMail'])
    },
    buyer: {
      name: buyerName,
      vatId: buyerVatId,
      electronicAddress: textAt(buyerParty, ['EndpointID']),
      electronicScheme: attrAt(buyerParty, ['EndpointID'], 'schemeID'),
      street: textAt(buyerParty, ['PostalAddress', 'StreetName']),
      city: textAt(buyerParty, ['PostalAddress', 'CityName']),
      postalCode: textAt(buyerParty, ['PostalAddress', 'PostalZone']),
      country: textAt(buyerParty, ['PostalAddress', 'Country', 'IdentificationCode'])
    },
    payment: {
      meansCode: textAt(pm, ['PaymentMeansCode']),
      paymentId: textAt(pm, ['PaymentID']),
      iban: textAt(pm, ['PayeeFinancialAccount', 'ID']),
      accountName: textAt(pm, ['PayeeFinancialAccount', 'Name']),
      bic: textAt(pm, ['PayeeFinancialAccount', 'FinancialInstitutionBranch', 'ID'])
    },
    taxBreakdown,
    allowancesCharges,
    totals: {
      lineNetTotal: toNum(textAt(totals, ['LineExtensionAmount'])),
      allowancesTotal: toNum(textAt(totals, ['AllowanceTotalAmount'])),
      chargesTotal: toNum(textAt(totals, ['ChargeTotalAmount'])),
      taxExclusiveTotal: toNum(textAt(totals, ['TaxExclusiveAmount'])),
      taxTotal: toNum(textAt(taxTotalNode, ['TaxAmount'])),
      taxInclusiveTotal: toNum(textAt(totals, ['TaxInclusiveAmount'])),
      prepaidAmount: toNum(textAt(totals, ['PrepaidAmount'])),
      roundingAmount: toNum(textAt(totals, ['PayableRoundingAmount'])),
      payableAmount: toNum(textAt(totals, ['PayableAmount']))
    },
    lines
  };
}

function extractCii(root) {
  const ctx = findPath(root, ['ExchangedDocumentContext']);
  const doc = findPath(root, ['ExchangedDocument']);
  const tx = findPath(root, ['SupplyChainTradeTransaction']);
  const agr = findPath(tx, ['ApplicableHeaderTradeAgreement']);
  const del = findPath(tx, ['ApplicableHeaderTradeDelivery']);
  const set = findPath(tx, ['ApplicableHeaderTradeSettlement']);

  const seller = findPath(agr, ['SellerTradeParty']);
  const buyer = findPath(agr, ['BuyerTradeParty']);
  let sellerVatId = '';
  let sellerTaxNum = '';
  for (const reg of findAllPath(seller, ['SpecifiedTaxRegistration'])) {
    const scheme = attrAt(reg, ['ID'], 'schemeID').toUpperCase();
    const val = textAt(reg, ['ID']);
    if (scheme === 'VA') sellerVatId = val;
    else if (scheme === 'FC' || val) sellerTaxNum = val;
  }
  let buyerVatId = '';
  for (const reg of findAllPath(buyer, ['SpecifiedTaxRegistration'])) {
    if (attrAt(reg, ['ID'], 'schemeID').toUpperCase() === 'VA') buyerVatId = textAt(reg, ['ID']);
  }

  const pm = findPath(set, ['SpecifiedTradeSettlementPaymentMeans']);
  const sum = findPath(set, ['SpecifiedTradeSettlementHeaderMonetarySummation']);
  const terms = findPath(set, ['SpecifiedTradePaymentTerms']);
  const issueRaw = textAt(doc, ['IssueDateTime', 'DateTimeString']);
  const issueFmt = attrAt(doc, ['IssueDateTime', 'DateTimeString'], 'format');
  const dueRaw = textAt(terms, ['DueDateDateTime', 'DateTimeString']);
  const dueFmt = attrAt(terms, ['DueDateDateTime', 'DateTimeString'], 'format');
  const delRaw = textAt(del, ['ActualDeliverySupplyChainEvent', 'OccurrenceDateTime', 'DateTimeString']);
  const delFmt = attrAt(del, ['ActualDeliverySupplyChainEvent', 'OccurrenceDateTime', 'DateTimeString'], 'format');
  const bpStart = textAt(set, ['BillingSpecifiedPeriod', 'StartDateTime', 'DateTimeString']);
  const bpEnd = textAt(set, ['BillingSpecifiedPeriod', 'EndDateTime', 'DateTimeString']);

  const taxBreakdown = findAllPath(set, ['ApplicableTradeTax']).map((t) => ({
    taxableAmount: toNum(textAt(t, ['BasisAmount'])),
    taxAmount: toNum(textAt(t, ['CalculatedAmount'])),
    categoryCode: textAt(t, ['CategoryCode']),
    rate: toNum(textAt(t, ['RateApplicablePercent'])),
    exemptionReason: textAt(t, ['ExemptionReason']),
    exemptionCode: textAt(t, ['ExemptionReasonCode'])
  }));

  const allowancesCharges = findAllPath(set, ['SpecifiedTradeAllowanceCharge']).map((ac) => ({
    isCharge: textAt(ac, ['ChargeIndicator', 'Indicator']).toLowerCase() === 'true',
    reason: textAt(ac, ['Reason']),
    amount: toNum(textAt(ac, ['ActualAmount'])),
    categoryCode: textAt(ac, ['CategoryTradeTax', 'CategoryCode']),
    rate: toNum(textAt(ac, ['CategoryTradeTax', 'RateApplicablePercent']))
  }));

  const lines = findAllPath(tx, ['IncludedSupplyChainTradeLineItem']).map((li) => {
    const la = findPath(li, ['SpecifiedLineTradeAgreement']);
    const ld = findPath(li, ['SpecifiedLineTradeDelivery']);
    const ls = findPath(li, ['SpecifiedLineTradeSettlement']);
    const prod = findPath(li, ['SpecifiedTradeProduct']);
    return {
      id: textAt(li, ['AssociatedDocumentLineDocument', 'LineID']),
      quantity: toNum(textAt(ld, ['BilledQuantity'])),
      unitCode: attrAt(ld, ['BilledQuantity'], 'unitCode'),
      netAmount: toNum(textAt(ls, ['SpecifiedTradeSettlementLineMonetarySummation', 'LineTotalAmount'])),
      name: textAt(prod, ['Name']),
      description: textAt(prod, ['Description']),
      sellerItemId: textAt(prod, ['SellerAssignedID']),
      taxCategory: textAt(ls, ['ApplicableTradeTax', 'CategoryCode']),
      taxRate: toNum(textAt(ls, ['ApplicableTradeTax', 'RateApplicablePercent'])),
      unitPrice: toNum(textAt(la, ['NetPriceProductTradePrice', 'ChargeAmount'])),
      baseQuantity: toNum(textAt(la, ['NetPriceProductTradePrice', 'BasisQuantity'])) || 1
    };
  });

  const profileId = textAt(ctx, ['GuidelineSpecifiedDocumentContextParameter', 'ID']);
  const profile = detectProfile(profileId);
  const typeCode = textAt(doc, ['TypeCode']);
  const currency = textAt(set, ['InvoiceCurrencyCode']);
  const taxTotalEl = findAllPath(sum, ['TaxTotalAmount']).find((n) => !n.attrs.currencyID || n.attrs.currencyID === currency) || findPath(sum, ['TaxTotalAmount']);

  return {
    syntax: 'UN/CEFACT CII (D16B)',
    isCreditNote: typeCode === '381',
    profileId,
    profileName: profile.name,
    isXRechnung: profile.isXRechnung,
    isXRechnung3: profile.isXRechnung3,
    ustg14CompliantProfile: profile.ustg14Ok,
    profileLevel: profile.level,
    businessProcess: textAt(ctx, ['BusinessProcessSpecifiedDocumentContextParameter', 'ID']),
    invoiceNumber: textAt(doc, ['ID']),
    issueDate: normalizeDate(issueRaw, issueFmt),
    dueDate: normalizeDate(dueRaw, dueFmt),
    typeCode,
    currency,
    buyerReference: textAt(agr, ['BuyerReference']),
    orderReference: textAt(agr, ['BuyerOrderReferencedDocument', 'IssuerAssignedID']),
    contractReference: textAt(agr, ['ContractReferencedDocument', 'IssuerAssignedID']),
    deliveryDate: normalizeDate(delRaw, delFmt),
    billingPeriodStart: normalizeDate(bpStart),
    billingPeriodEnd: normalizeDate(bpEnd),
    notes: findAllPath(doc, ['IncludedNote']).map((n) => textAt(n, ['Content'])).filter(Boolean),
    paymentTerms: textAt(terms, ['Description']),
    seller: {
      name: textAt(seller, ['Name']),
      tradingName: textAt(seller, ['SpecifiedLegalOrganization', 'TradingBusinessName']),
      vatId: sellerVatId,
      taxNumber: sellerTaxNum,
      legalRegId: textAt(seller, ['SpecifiedLegalOrganization', 'ID']),
      electronicAddress: textAt(seller, ['URIUniversalCommunication', 'URIID']),
      electronicScheme: attrAt(seller, ['URIUniversalCommunication', 'URIID'], 'schemeID'),
      street: textAt(seller, ['PostalTradeAddress', 'LineOne']),
      additionalStreet: textAt(seller, ['PostalTradeAddress', 'LineTwo']),
      city: textAt(seller, ['PostalTradeAddress', 'CityName']),
      postalCode: textAt(seller, ['PostalTradeAddress', 'PostcodeCode']),
      country: textAt(seller, ['PostalTradeAddress', 'CountryID']),
      contactName: textAt(seller, ['DefinedTradeContact', 'PersonName']) || textAt(seller, ['DefinedTradeContact', 'DepartmentName']),
      contactPhone: textAt(seller, ['DefinedTradeContact', 'TelephoneUniversalCommunication', 'CompleteNumber']),
      contactEmail: textAt(seller, ['DefinedTradeContact', 'EmailURIUniversalCommunication', 'URIID'])
    },
    buyer: {
      name: textAt(buyer, ['Name']),
      vatId: buyerVatId,
      electronicAddress: textAt(buyer, ['URIUniversalCommunication', 'URIID']),
      electronicScheme: attrAt(buyer, ['URIUniversalCommunication', 'URIID'], 'schemeID'),
      street: textAt(buyer, ['PostalTradeAddress', 'LineOne']),
      city: textAt(buyer, ['PostalTradeAddress', 'CityName']),
      postalCode: textAt(buyer, ['PostalTradeAddress', 'PostcodeCode']),
      country: textAt(buyer, ['PostalTradeAddress', 'CountryID'])
    },
    payment: {
      meansCode: textAt(pm, ['TypeCode']),
      paymentId: textAt(set, ['PaymentReference']),
      iban: textAt(pm, ['PayeePartyCreditorFinancialAccount', 'IBANID']),
      accountName: textAt(pm, ['PayeePartyCreditorFinancialAccount', 'AccountName']),
      bic: textAt(pm, ['PayeeSpecifiedCreditorFinancialInstitution', 'BICID'])
    },
    taxBreakdown,
    allowancesCharges,
    totals: {
      lineNetTotal: toNum(textAt(sum, ['LineTotalAmount'])),
      allowancesTotal: toNum(textAt(sum, ['AllowanceTotalAmount'])),
      chargesTotal: toNum(textAt(sum, ['ChargeTotalAmount'])),
      taxExclusiveTotal: toNum(textAt(sum, ['TaxBasisTotalAmount'])),
      taxTotal: taxTotalEl ? toNum(taxTotalEl.text) : null,
      taxInclusiveTotal: toNum(textAt(sum, ['GrandTotalAmount'])),
      prepaidAmount: toNum(textAt(sum, ['TotalPrepaidAmount'])),
      roundingAmount: toNum(textAt(sum, ['RoundingAmount'])),
      payableAmount: toNum(textAt(sum, ['DuePayableAmount']))
    },
    lines
  };
}

export function parseAndValidateInvoice(xmlString) {
  const parsed = parseXml(xmlString);
  if (!parsed.ok) {
    return {
      ok: false,
      status: 'invalid',
      invoice: null,
      findings: [{ id: 'XML-01', severity: 'error', bt: 'XML', title: 'XML nicht wohlgeformt', message: parsed.error + ' (Zeile ' + parsed.line + ')' }],
      summary: { errorCount: 1, warningCount: 0, infoCount: 0, passedCount: 0, totalChecks: 1, score: 0 },
      disclaimer: 'Lokale technische Pruefung nach EN 16931 / XRechnung 3.0 / § 14 UStG. Ersetzt keine amtliche KoSIT-Schematron-Zertifizierung.'
    };
  }

  const root = parsed.root;
  let inv;
  if (root.local === 'Invoice' || root.local === 'CreditNote') {
    inv = extractUbl(root);
  } else if (root.local === 'CrossIndustryInvoice') {
    inv = extractCii(root);
  } else {
    return {
      ok: false,
      status: 'invalid',
      invoice: null,
      findings: [{ id: 'FMT-01', severity: 'error', bt: 'Syntax', title: 'Unbekanntes XML-Format', message: 'Wurzelelement <' + root.name + '> ist weder UBL 2.1 (Invoice/CreditNote) noch UN/CEFACT CII (CrossIndustryInvoice).' }],
      summary: { errorCount: 1, warningCount: 0, infoCount: 0, passedCount: 0, totalChecks: 1, score: 0 },
      disclaimer: 'Lokale technische Pruefung nach EN 16931 / XRechnung 3.0 / § 14 UStG. Ersetzt keine amtliche KoSIT-Schematron-Zertifizierung.'
    };
  }

  const findings = [];
  let passed = 0;
  const check = (cond, id, severity, bt, title, message) => {
    if (cond) passed++;
    else findings.push({ id, severity, bt, title, message });
  };

  // Core EN 16931 rules
  check(!!inv.profileId, 'BR-01', 'error', 'BT-24', 'Spezifikationskennung fehlt', 'BT-24 (CustomizationID / GuidelineID) ist Pflichtfeld.');
  check(!!inv.invoiceNumber, 'BR-02', 'error', 'BT-1', 'Rechnungsnummer fehlt', 'Jede Rechnung muss eine eindeutige Rechnungsnummer (BT-1) enthalten.');
  check(isValidIsoDate(inv.issueDate), 'BR-03', 'error', 'BT-2', 'Rechnungsdatum ungueltig oder fehlt', 'BT-2 muss ein gueltiges Datum im Format YYYY-MM-DD (bzw. YYYYMMDD in CII) sein.');
  check(!!inv.typeCode && !!TYPE_CODES[inv.typeCode], 'BR-04', inv.typeCode ? 'warning' : 'error', 'BT-3', 'Rechnungsartcode pruefen', inv.typeCode ? 'Unueblicher TypeCode ' + inv.typeCode + ' (Standard: 380 Rechnung, 381 Gutschrift).' : 'Rechnungsartcode (BT-3) fehlt.');
  check(/^[A-Z]{3}$/.test(inv.currency), 'BR-05', 'error', 'BT-5', 'Waehrungscode fehlt/ungueltig', 'BT-5 muss ein gueltiger ISO-4217-Code sein (z. B. EUR).');
  check(!!inv.seller.name, 'BR-06', 'error', 'BT-27', 'Verkaeufername fehlt', 'Name des Rechnungsstellers (BT-27) ist Pflichtfeld.');
  check(!!inv.buyer.name, 'BR-07', 'error', 'BT-44', 'Kaeufername fehlt', 'Name des Rechnungsempfaengers (BT-44) ist Pflichtfeld.');
  check(/^[A-Z]{2}$/.test(inv.seller.country), 'BR-09', 'error', 'BT-40', 'Verkaeufer-Laendercode fehlt', 'ISO-3166-1 Alpha-2 Laendercode des Verkaeufers (BT-40) fehlt (z. B. DE).');
  check(!!inv.seller.city && !!inv.seller.postalCode, 'BR-08', 'warning', 'BT-37/38', 'Verkaeuferadresse unvollstaendig', 'PLZ (BT-38) und Ort (BT-37) des Verkaeufers sollten angegeben sein.');
  check(/^[A-Z]{2}$/.test(inv.buyer.country), 'BR-11', 'error', 'BT-55', 'Kaeufer-Laendercode fehlt', 'ISO-3166-1 Alpha-2 Laendercode des Kaeufers (BT-55) fehlt (z. B. DE).');
  check(!!inv.buyer.city && !!inv.buyer.postalCode, 'BR-10', 'warning', 'BT-52/53', 'Kaeuferadresse unvollstaendig', 'PLZ (BT-53) und Ort (BT-52) des Kaeufers sollten angegeben sein.');

  // § 14 UStG profile & German tax fields
  if (inv.profileLevel === 'minimum' || inv.profileLevel === 'basicwl') {
    check(false, 'USTG-14-PROFILE', 'error', 'BT-24', 'Profil nicht § 14 UStG konform', inv.profileName + ' enthaelt keine Rechnungspositionen und gilt in Deutschland nicht als gueltige E-Rechnung.');
  } else if (inv.profileLevel === 'xrechnung_old') {
    check(false, 'BR-DE-21', 'warning', 'BT-24', 'Veraltete XRechnung-Version', 'Erkannt: ' + inv.profileId + '. Seit 01.02.2024 ist XRechnung 3.0 verbindlich.');
  } else if (inv.profileId) {
    passed++;
  }
  check(!!inv.seller.vatId || !!inv.seller.taxNumber, 'USTG-14-TAX', 'error', 'BT-31/32', 'USt-IdNr. oder Steuernummer fehlt', 'Nach § 14 Abs. 4 Nr. 2 UStG muss entweder USt-IdNr. (BT-31) oder Steuernummer (BT-32) angegeben werden.');
  if (inv.seller.vatId && inv.seller.country === 'DE') {
    check(/^DE[0-9]{9}$/.test(inv.seller.vatId.replace(/\s+/g, '')), 'USTG-VAT-DE', 'warning', 'BT-31', 'Format der deutschen USt-IdNr. pruefen', 'Deutsche USt-IdNr. hat das Format DE + 9 Ziffern (gefunden: ' + inv.seller.vatId + ').');
  }
  check(!!inv.deliveryDate || (!!inv.billingPeriodStart && !!inv.billingPeriodEnd), 'USTG-14-DELIVERY', 'warning', 'BT-72/73/74', 'Leistungsdatum / -zeitraum fehlt', 'Nach § 14 Abs. 4 Nr. 6 UStG sollte ein Liefer-/Leistungsdatum (BT-72) oder Abrechnungszeitraum angegeben werden.');

  // Mandatory monetary totals
  const t = inv.totals;
  check(t.lineNetTotal !== null, 'BR-12', 'error', 'BT-106', 'Summe Positionen netto fehlt', 'BT-106 (Sum of Invoice line net amount) ist Pflichtfeld.');
  check(t.taxExclusiveTotal !== null, 'BR-13', 'error', 'BT-109', 'Nettobetrag gesamt fehlt', 'BT-109 (Invoice total without VAT) ist Pflichtfeld.');
  check(t.taxInclusiveTotal !== null, 'BR-14', 'error', 'BT-112', 'Bruttobetrag gesamt fehlt', 'BT-112 (Invoice total with VAT) ist Pflichtfeld.');
  check(t.payableAmount !== null, 'BR-15', 'error', 'BT-115', 'Zahlbetrag fehlt', 'BT-115 (Amount due for payment) ist Pflichtfeld.');

  // Invoice lines
  check(inv.lines.length > 0, 'BR-16', 'error', 'BG-25', 'Keine Rechnungspositionen', 'Eine EN-16931-Rechnung muss mindestens eine Position (BG-25) enthalten.');
  let lineSum = 0;
  inv.lines.forEach((ln, idx) => {
    const label = 'Pos. ' + (ln.id || (idx + 1));
    check(!!ln.id, 'BR-21', 'error', 'BT-126', label + ': Positions-ID fehlt', 'Jede Position benoetigt eine ID (BT-126).');
    check(ln.quantity !== null, 'BR-22', 'error', 'BT-129', label + ': Menge fehlt', 'Menge (BT-129) ist Pflichtfeld.');
    check(!!ln.unitCode, 'BR-23', 'error', 'BT-130', label + ': Mengeneinheit fehlt', 'UN/ECE Rec 20 Einheitencode (BT-130, z. B. H87, HUR) fehlt.');
    check(ln.netAmount !== null, 'BR-24', 'error', 'BT-131', label + ': Positionsbetrag fehlt', 'Nettobetrag der Position (BT-131) fehlt.');
    check(!!ln.name, 'BR-25', 'error', 'BT-153', label + ': Artikelbezeichnung fehlt', 'Bezeichnung (BT-153) ist Pflichtfeld.');
    check(ln.unitPrice !== null && ln.unitPrice >= 0, 'BR-27', 'error', 'BT-146', label + ': Einzelpreis fehlt/negativ', 'Netto-Einzelpreis (BT-146) darf nicht fehlen oder negativ sein.');
    if (ln.netAmount !== null) lineSum += ln.netAmount;
    if (ln.quantity !== null && ln.unitPrice !== null && ln.netAmount !== null) {
      const expected = round2((ln.quantity / (ln.baseQuantity || 1)) * ln.unitPrice);
      if (Math.abs(expected - ln.netAmount) > 0.02) {
        findings.push({
          id: 'BR-LINE-CALC',
          severity: 'warning',
          bt: 'BT-131',
          title: label + ': Abweichung Menge x Preis',
          message: 'Erwartet ' + expected.toFixed(2) + ', im XML ' + ln.netAmount.toFixed(2) + ' (kann durch Positionsrabatte/-zuschlaege legitim sein).'
        });
      }
    }
  });

  // Arithmetic checks (BR-CO-*)
  if (t.lineNetTotal !== null && inv.lines.length > 0) {
    const diff = Math.abs(round2(lineSum) - round2(t.lineNetTotal));
    check(diff <= 0.01, 'BR-CO-10', 'error', 'BT-106', 'Positionssumme stimmt nicht', 'Summe BT-131 (' + round2(lineSum).toFixed(2) + ') != BT-106 (' + t.lineNetTotal.toFixed(2) + ').');
  }
  if (t.lineNetTotal !== null && t.taxExclusiveTotal !== null) {
    const calcNet = round2(t.lineNetTotal - (t.allowancesTotal || 0) + (t.chargesTotal || 0));
    check(Math.abs(calcNet - round2(t.taxExclusiveTotal)) <= 0.01, 'BR-CO-13', 'error', 'BT-109', 'Netto-Gesamtbetrag stimmt nicht', 'BT-106 - Nachlaesse + Zuschlaege (' + calcNet.toFixed(2) + ') != BT-109 (' + t.taxExclusiveTotal.toFixed(2) + ').');
  }
  check(inv.taxBreakdown.length > 0, 'BR-CO-18', 'error', 'BG-23', 'Umsatzsteuer-Aufschluesselung fehlt', 'Mindestens eine Steuerkategorie (BG-23) ist erforderlich.');
  if (inv.taxBreakdown.length > 0) {
    let sumTax = 0;
    let sumBase = 0;
    for (const tb of inv.taxBreakdown) {
      if (tb.taxAmount !== null) sumTax += tb.taxAmount;
      if (tb.taxableAmount !== null) sumBase += tb.taxableAmount;
      if (tb.categoryCode === 'S' && tb.taxableAmount !== null && tb.rate !== null && tb.taxAmount !== null) {
        const expTax = round2((tb.taxableAmount * tb.rate) / 100);
        check(Math.abs(expTax - round2(tb.taxAmount)) <= 0.02, 'BR-S-09', 'error', 'BT-117', 'USt-Berechnung (' + tb.rate + ' %) fehlerhaft', 'Erwartet ' + expTax.toFixed(2) + ' auf ' + tb.taxableAmount.toFixed(2) + ', gefunden ' + tb.taxAmount.toFixed(2) + '.');
      }
      if (['E', 'AE', 'K', 'G', 'O'].includes(tb.categoryCode)) {
        check(!!tb.exemptionReason || !!tb.exemptionCode, 'BR-EX-10', 'error', 'BT-120/121', 'Steuerbefreiungsgrund fehlt (' + tb.categoryCode + ')', 'Bei Kategorie ' + tb.categoryCode + ' muss ein Grund (BT-120) oder Code (BT-121) angegeben werden.');
      }
    }
    if (t.taxTotal !== null) {
      check(Math.abs(round2(sumTax) - round2(t.taxTotal)) <= 0.01, 'BR-CO-14', 'error', 'BT-110', 'Steuersumme stimmt nicht', 'Summe BT-117 (' + round2(sumTax).toFixed(2) + ') != BT-110 (' + t.taxTotal.toFixed(2) + ').');
    }
    if (t.taxExclusiveTotal !== null) {
      check(Math.abs(round2(sumBase) - round2(t.taxExclusiveTotal)) <= 0.01, 'BR-CO-13b', 'warning', 'BT-116', 'Summe Steuerbasen != Nettobetrag', 'Summe BT-116 (' + round2(sumBase).toFixed(2) + ') != BT-109 (' + t.taxExclusiveTotal.toFixed(2) + ').');
    }
  }
  if (t.taxExclusiveTotal !== null && t.taxInclusiveTotal !== null) {
    const calcGross = round2(t.taxExclusiveTotal + (t.taxTotal || 0));
    check(Math.abs(calcGross - round2(t.taxInclusiveTotal)) <= 0.01, 'BR-CO-15', 'error', 'BT-112', 'Bruttobetrag stimmt nicht', 'BT-109 + BT-110 (' + calcGross.toFixed(2) + ') != BT-112 (' + t.taxInclusiveTotal.toFixed(2) + ').');
  }
  if (t.taxInclusiveTotal !== null && t.payableAmount !== null) {
    const calcPay = round2(t.taxInclusiveTotal - (t.prepaidAmount || 0) + (t.roundingAmount || 0));
    check(Math.abs(calcPay - round2(t.payableAmount)) <= 0.01, 'BR-CO-16', 'error', 'BT-115', 'Zahlbetrag stimmt nicht', 'BT-112 - Vorauszahlung + Rundung (' + calcPay.toFixed(2) + ') != BT-115 (' + t.payableAmount.toFixed(2) + ').');
  }

  // IBAN checksum verification
  if (inv.payment.iban) {
    const ibanCheck = validateIban(inv.payment.iban);
    check(ibanCheck.valid, 'BR-IBAN', 'error', 'BT-84', 'IBAN ungueltig', ibanCheck.reason + ' (' + inv.payment.iban + ').');
  }

  // German CIUS / XRechnung 3.0 rules (BR-DE-*)
  const xrSev = inv.isXRechnung ? 'error' : 'info';
  check(!!inv.payment.meansCode, 'BR-DE-1', xrSev, 'BT-81', 'Zahlungsart (BT-81) fehlt', 'In XRechnung sind Zahlungsanweisungen (BG-16 / BT-81) verpflichtend.');
  check(!!inv.seller.contactName, 'BR-DE-5', xrSev, 'BT-41', 'Kontaktperson des Verkaeufers fehlt', 'XRechnung verlangt einen Ansprechpartner beim Verkaeufer (BT-41).');
  check(!!inv.seller.contactPhone, 'BR-DE-6', xrSev, 'BT-42', 'Telefonnummer des Verkaeufers fehlt', 'XRechnung verlangt eine Kontakt-Telefonnummer (BT-42).');
  check(!!inv.seller.contactEmail, 'BR-DE-7', xrSev, 'BT-43', 'E-Mail des Verkaeufers fehlt', 'XRechnung verlangt eine Kontakt-E-Mail-Adresse (BT-43).');
  check(!!inv.buyerReference, 'BR-DE-15', xrSev, 'BT-10', 'Leitweg-ID / Kaeuferreferenz fehlt', 'XRechnung verlangt eine Kaeuferreferenz / Leitweg-ID (BT-10).');
  check(!!inv.dueDate || !!inv.paymentTerms, 'BR-DE-17', xrSev, 'BT-9/BT-20', 'Faelligkeitsdatum oder Zahlungsbedingungen fehlen', 'XRechnung verlangt entweder Faelligkeitsdatum (BT-9) oder Zahlungsbedingungen (BT-20).');
  if (['30', '58'].includes(inv.payment.meansCode)) {
    check(!!inv.payment.iban, 'BR-DE-23-a', xrSev, 'BT-84', 'IBAN fehlt fuer Ueberweisung', 'Bei Zahlungsart ' + inv.payment.meansCode + ' (Ueberweisung) muss eine IBAN (BT-84) angegeben sein.');
  }
  if (inv.isXRechnung3) {
    check(!!inv.seller.electronicAddress, 'BR-DE-26', 'error', 'BT-34', 'Elektronische Adresse Verkaeufer fehlt', 'Seit XRechnung 3.0 ist BT-34 (EndpointID, z. B. E-Mail mit schemeID EM) Pflicht.');
    check(!!inv.buyer.electronicAddress, 'BR-DE-27', 'error', 'BT-49', 'Elektronische Adresse Kaeufer fehlt', 'Seit XRechnung 3.0 ist BT-49 (EndpointID, z. B. E-Mail mit schemeID EM) Pflicht.');
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const infoCount = findings.filter((f) => f.severity === 'info').length;
  const totalChecks = passed + errorCount + warningCount;
  const score = totalChecks > 0 ? Math.max(0, Math.round((passed / totalChecks) * 100)) : 0;
  const status = errorCount > 0 ? 'invalid' : warningCount > 0 ? 'valid_with_warnings' : 'valid';

  return {
    ok: errorCount === 0,
    status,
    invoice: inv,
    findings,
    summary: { errorCount, warningCount, infoCount, passedCount: passed, totalChecks, score },
    disclaimer: 'Lokale technische Pruefung nach EN 16931 / XRechnung 3.0 / § 14 UStG. Ersetzt keine amtliche KoSIT-Schematron-Zertifizierung.'
  };
}
