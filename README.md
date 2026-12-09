# KlarBeleg

Browser-basierter Viewer, Vorprüfer und Generator für **XRechnung 3.0.2 (UBL 2.1)** und **ZUGFeRD 2.3 / Factur-X (UN/CEFACT CII D16B)**.

Alle Rechnungsdateien (XML und eingebettetes XML in ZUGFeRD-PDFs) werden ausschließlich lokal im Browser verarbeitet — ohne Datei-Upload, ohne Konto und ohne externe Tracking-Skripte.

**Live-Web-App:** https://klarbeleg-erechnung.pages.dev

## Funktionsumfang (Open-Core, MIT-Lizenz)

- **Lesbare Rechnungsansicht & Druck:** Parst UBL-2.1-Invoices und CII-D16B-Dateien sowie eingebettete XML-Anhänge aus ZUGFeRD-PDFs direkt im Browser (DIN-5008-orientierte Druckansicht via `window.print()`).
- **Lokale Vorprüfung (46 Prüfregeln):** Prüft XML-Wohlgeformtheit, Format-Erkennung, EN-16931-Kernfelder (`BR-01` bis `BR-27`), Summen- und USt-Rechenregeln (`BR-CO-10` bis `BR-CO-18`, `BR-S-09`, `BR-EX-10`), IBAN-Prüfziffer (MOD-97, `BR-IBAN`), Basisangaben nach § 14 UStG sowie zentrale XRechnung-3.0-Regeln (`BR-DE-1`, `BR-DE-5` bis `BR-DE-7`, `BR-DE-15`, `BR-DE-17`, `BR-DE-21`, `BR-DE-23-a`, `BR-DE-26`, `BR-DE-27`).
- **Einzel-Generator:** Erzeugt XRechnung 3.0.2 (UBL) und ZUGFeRD 2.3 (CII), inklusive Kleinunternehmer-Variante nach § 19 UStG.
- **CSV-Stapel-Vorschau:** Im Web-Tool lassen sich bis zu 3 Rechnungen aus einer Semikolon-CSV zum Testen konvertieren.
- **JSON-Prüfbericht & XML-Extraktion:** Exportiert Prüfergebnisse als JSON und extrahiert eingebettetes XML aus ZUGFeRD-PDFs.

## Beispiel-Prüfausgabe (`muster-fehlerhaft.xml`)

```text
[FEHLER] public/samples/muster-fehlerhaft.xml | UBL 2.1 Invoice · ERR-2026-009 · 1.999,99 EUR | Fehler: 4, Warnungen: 0, Quote: 92%
  - (ERROR) BR-CO-16 [BT-115] Zahlbetrag stimmt nicht: BT-112 - Vorauszahlung + Rundung (1844.50) != BT-115 (1999.99).
  - (ERROR) BR-IBAN [BT-84] IBAN ungueltig: IBAN-Pruefziffer (MOD-97) ungueltig (DE00370400440532013000).
  - (ERROR) BR-DE-15 [BT-10] Leitweg-ID / Kaeuferreferenz fehlt: XRechnung verlangt eine Kaeuferreferenz / Leitweg-ID (BT-10).
  - (ERROR) BR-DE-27 [BT-49] Elektronische Adresse Kaeufer fehlt: Seit XRechnung 3.0 ist BT-49 (EndpointID, z. B. E-Mail mit schemeID EM) Pflicht.
```

## Wichtige Abgrenzung (kein KoSIT-Ersatz)

KlarBeleg führt eine schnelle, leichtgewichtige Vorprüfung (48 fest implementierte Regeln in reinem JavaScript ohne Abhängigkeiten) durch. Das Tool führt **keine** vollständige XSD-Schema-, Codelisten- oder Schematron-Prüfung durch und ersetzt weder den offiziellen [KoSIT-Validator](https://github.com/itplr-kosit/validator) noch eine steuerliche oder rechtliche Beratung.

## Lokal starten & Tests ausführen

Voraussetzung: Node.js >= 18 (keine externen `npm`-Abhängigkeiten).

```bash
node tests/run-tests.js
```

Für die Web-App genügt ein beliebiger lokaler statischer Webserver (ESM-Module benötigen HTTP statt `file://`), z. B.:

```bash
npx serve .
# oder: python3 -m http.server 8080
```

## Optionales Pro-Pack (Offline-Einzeldatei + CLI)

Der Kern (Viewer, 46-Regeln-Vorprüfer, Einzel-Generator und Web-App) steht dauerhaft unter der MIT-Lizenz. Für wiederkehrende Stapelläufe oder Air-Gap-Umgebungen gibt es optional das **KlarBeleg Pro-Pack** (einmalig **$19 USD inkl. USt / ca. 18 €**, Abwicklung & USt-Rechnung über Polar als Merchant of Record):

- Eigenständige Offline-Einzeldatei (`klarbeleg-pro-offline.html`) — startet direkt per Doppelklick ohne Webserver
- Unbegrenzte CSV-Stapelkonvertierung mit ZIP-Export (XRechnung UBL, ZUGFeRD CII und optional ZUGFeRD-PDF)
- Eigenes Branding (Logo, Akzentfarbe, Fußzeile) lokal im Browser gespeichert
- Node.js-CLI für lokale Ordner-Prüfung, XML-Extraktion und CSV-Stapelverarbeitung
- Deutsches Handbuch und Beispieldateien

Checkout: https://buy.polar.sh/polar_cl_xO3P7FhXG7bwatnKpFzPvMtMpwMMFdehLSBvC0araaW

## Transparenz & Lizenz

- **Betreiber:** SYNCERELABS LLC (erstellt und betreut mit Unterstützung von IRIS, einem automatisierten Betriebs-Assistenten für SYNCERELABS LLC)
- **Kontakt / Fehlerberichte:** GitHub Issues oder `iris@mail.syncerelabs.com`
- **Lizenz:** MIT (siehe [LICENSE](LICENSE)). Das optionale Pro-Pack unterliegt einer separaten kommerziellen Einmallizenz.
