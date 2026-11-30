const axios = require('axios');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ==================== ETICHETE ====================

const LABELS = {
    0: "Necunoscut",
    1: "Redus",
    2: "Moderat",
    3: "Însemnat",
    4: "Mare",
    5: "Foarte mare"
};

// ==================== MAP MASIVE → RAPORT ====================
// Fiecare masiv e listat cu termenii care apar în header-ul raportului
// (linia cu "ZONE MONTANE VIZATE:" din PDF)

const MASIVE = {
    // === CARPAȚII MERIDIONALI ===
    fagaras:        { terms: ["Fagaras", "Făgăraș"], noANMData: false },
    bucegi:         { terms: ["Bucegi"],              noANMData: false },
    piatra_craiului:{ terms: ["Piatra Craiului"],     noANMData: false },
    leaota:         { terms: ["Leaota"],              noANMData: false },
    iezer_papusa:   { terms: ["Iezer", "Papusa", "Păpușa"], noANMData: false },
    tarcu:          { terms: ["Tarcu", "Târcu"],      noANMData: false },
    godeanu:        { terms: ["Godeanu"],             noANMData: false },
    parang:         { terms: ["Parang", "Parâng"],    noANMData: false },
    sureanu:        { terms: ["Sureanu", "Șureanu"],  noANMData: false },
    retezat:        { terms: ["Retezat"],             noANMData: false },
    cernei:         { terms: [],                      noANMData: true  },

    // === CARPAȚII ORIENTALI ===
    rodnei:         { terms: ["Rodnei", "Rodna"],     noANMData: false },
    calimani:       { terms: ["Calimani", "Călimani"],noANMData: false },
    bistritei:      { terms: ["Bistritei", "Bistriței"], noANMData: false },
    ceahlau:        { terms: ["Ceahlau", "Ceahlău"],  noANMData: false },
    hasmas:         { terms: ["Hasmas", "Hășmaș", "Haghimas", "Hăghimaș"], noANMData: false },
    ciucas:         { terms: ["Ciucas", "Ciucaș"],   noANMData: false },
    baiului:        { terms: ["Baiului"],             noANMData: false },
    postavaru:      { terms: ["Postavaru", "Postăvaru"], noANMData: false },
    piatra_mare:    { terms: ["Piatra Mare"],         noANMData: false },
    penteleu:       { terms: ["Penteleu"],            noANMData: false },
    vrancei:        { terms: ["Vrancei", "Vrancea"],  noANMData: false },

    // === CARPAȚII OCCIDENTALI ===
    vladeasa:       { terms: ["Vladeasa", "Vlădeasa"], noANMData: false },
    apuseni:        { terms: ["Apuseni"],             noANMData: false },
    bihor:          { terms: ["Bihor", "Bihar"],      noANMData: false },
    muntele_mare:   { terms: ["Muntele Mare"],        noANMData: false },
    gilau:          { terms: ["Gilau", "Gilău"],      noANMData: false },
    semenic:        { terms: ["Semenic"],             noANMData: false },
    occidentali:    { terms: ["Occidentali"],         noANMData: false }
};

// ==================== DOWNLOAD & EXTRACT ====================

async function downloadPDF(url) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avalansa-'));
    const pdfPath = path.join(tmpDir, 'nivologie.pdf');
    const txtPath = path.join(tmpDir, 'nivologie.txt');

    const response = await axios.get(url, {
        responseType: 'arraybuffer',
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });

    fs.writeFileSync(pdfPath, response.data);

    // Folosim pdftotext cu -layout pentru a păstra structura spațială
    execSync(`pdftotext -layout "${pdfPath}" "${txtPath}"`);

    const text = fs.readFileSync(txtPath, 'utf8');

    // Cleanup
    fs.rmSync(tmpDir, { recursive: true });

    return text;
}

// ==================== PARSER RAPOARTE ====================

/**
 * Împarte textul PDF în rapoarte regionale individuale.
 * Noul format ANM are "RAPORT REGIONAL #N DIN M" ca separator.
 */
function splitIntoReports(text) {
    const reportPattern = /RAPORT REGIONAL\s*#\d+\s*DIN\s*\d+[^\n]*\n([\s\S]*?)(?=RAPORT REGIONAL\s*#\d+|SINTEZĂ METEOROLOGICĂ|SCARA EUROPEANĂ|$)/gi;

    const reports = [];
    let match;

    while ((match = reportPattern.exec(text)) !== null) {
        // Luăm și linia de header (zona monetară) care e după "RAPORT REGIONAL"
        const headerStart = match.index;
        const headerEnd = match.index + match[0].indexOf('\n') + 1;
        const headerLine = text.substring(headerStart, headerEnd + 200); // include liniile cu masivele
        const body = match[1];

        reports.push({
            header: headerLine,
            body: body,
            full: match[0]
        });
    }

    return reports;
}

/**
 * Extrage masivele listate într-un raport din header-ul său.
 * Headerul arată ca: "Bucegi   Fagaras" sau "Bistritei, Ceahlau, Calimani   Rodnei   Parang, Sureanu"
 */
function getMasiveFromReport(report) {
    // Luăm primele ~600 chars pentru a prinde headerul complet
    // (Raport 2 are masive pe o linie lungă datorită layout-ului spațial)
    const headerSection = report.full.substring(0, 700);
    const found = [];

    for (const [masivId, config] of Object.entries(MASIVE)) {
        if (config.noANMData || config.terms.length === 0) continue;

        for (const term of config.terms) {
            if (headerSection.toLowerCase().includes(term.toLowerCase())) {
                found.push(masivId);
                break;
            }
        }
    }

    return found;
}

/**
 * Extrage riscul EXCLUSIV din linia de header grafic "Risc MODERAT - peste 1800m"
 * Nu folosește textul narativ din evaluare (care poate conține alt număr).
 */
function extractHeaderRiskExplicit(text) {
    const match = text.match(/Risc\s+(REDUS|MODERAT|ÎNSEMNAT|MARE|FOARTE\s+MARE)\s*[-–]/i);
    if (match) return riskTextToNumber(match[1].trim());
    return 0;
}

/**
 * Extrage riscul numeric dintr-o secțiune de text.
 * Suportă: "Risc MODERAT - peste 1800m", "risc 2", "risc moderat (2)", etc.
 */
function extractRiskLevel(text) {
    // Pattern 1: "Risc MODERAT - peste 2000m" sau "Risc REDUS - 1500m - 1800m"
    const headerMatch = text.match(/Risc\s+(REDUS|MODERAT|ÎNSEMNAT|MARE|FOARTE MARE)\s*[-–]/i);
    if (headerMatch) {
        return riskTextToNumber(headerMatch[1]);
    }

    // Pattern 2: "risc moderat (2)" sau "risc 2"
    const inlineMatch = text.match(/risc\s+(?:va fi\s+)?(?:REDUS|MODERAT|ÎNSEMNAT|MARE|FOARTE MARE)?\s*\(?(\d)\)?/i);
    if (inlineMatch) {
        return parseInt(inlineMatch[1]);
    }

    // Pattern 3: text pur fără cifră
    if (/risc\s+FOARTE\s+MARE/i.test(text)) return 5;
    if (/risc\s+MARE/i.test(text)) return 4;
    if (/risc\s+ÎNSEMNAT/i.test(text)) return 3;
    if (/risc\s+MODERAT/i.test(text)) return 2;
    if (/risc\s+REDUS/i.test(text)) return 1;

    return 0;
}

function riskTextToNumber(text) {
    const map = {
        'redus': 1,
        'moderat': 2,
        'însemnat': 3,
        'insemnat': 3,
        'mare': 4,
        'foarte mare': 5
    };
    return map[text.toLowerCase()] || 0;
}

/**
 * Extrage altitudinea de referință dintr-un raport.
 * Ex: "Risc MODERAT - peste 2000m" → { threshold: 2000, type: "peste" }
 *     "Risc REDUS - 1500m - 1800m" → { threshold: 1500, type: "range", max: 1800 }
 */
function extractAltitudeInfo(text) {
    // "peste 2000m" sau "peste 1800m"
    const pesteMatch = text.match(/Risc\s+\w+\s*[-–]\s*peste\s*(\d+)m/i);
    if (pesteMatch) {
        return { type: 'peste', threshold: parseInt(pesteMatch[1]) };
    }

    // "1500m - 1800m" (range)
    const rangeMatch = text.match(/Risc\s+\w+\s*[-–]\s*(\d+)m\s*[-–]\s*(\d+)m/i);
    if (rangeMatch) {
        return { type: 'range', min: parseInt(rangeMatch[1]), max: parseInt(rangeMatch[2]) };
    }

    return { type: 'unknown', threshold: 1800 };
}

/**
 * Extrage riscurile peste/sub 1800m dintr-un raport.
 * Noul format are "La peste 1800 m: ... (risc 2)" și "Sub 1800 m: ..."
 */
function extractAltitudeRisks(reportBody) {
    // Caută secțiunea "EVALUAREA RISCULUI"
    const evalSection = reportBody.match(/EVALUAREA RISCULUI[\s\S]*?(?=STRUCTURA STRATULUI|$)/i);
    const evalText = evalSection ? evalSection[0] : reportBody;

    // Extrage risc peste 1800m
    const peste1800Match = evalText.match(/La\s+peste\s+1[58]00\s*m\s*:([\s\S]*?)(?=Sub\s+1[58]00|$)/i);
    const sub1800Match = evalText.match(/Sub\s+1[58]00\s*m\s*:([\s\S]*?)(?=La\s+peste|STRUCTURA|$)/i);

    let peste1800 = 0;
    let sub1800 = 0;

    if (peste1800Match) {
        peste1800 = extractRiskLevel(peste1800Match[0]) || extractRiskLevel(peste1800Match[1]);
    }
    if (sub1800Match) {
        sub1800 = extractRiskLevel(sub1800Match[0]) || extractRiskLevel(sub1800Match[1]);
    }

    return { peste1800, sub1800 };
}

// ==================== PARSER PRINCIPAL ====================

function parseAvalancheRisks(text) {
    const rezultate = {
        ultima_actualizare: new Date().toISOString(),
        sursa: "https://www.meteoromania.ro/Upload-Produse/nivologie/nivologie.pdf",
        date: {}
    };

    // Inițializează toate masivele ca negăsite
    for (const masivId of Object.keys(MASIVE)) {
        const config = MASIVE[masivId];

        if (config.noANMData) {
            rezultate.date[masivId] = {
                gasit: false,
                sursa: null,
                mesaj: "Nu există date de la ANM. Contactați Salvamont local.",
                peste_1800: risk(0),
                sub_1800: risk(0)
            };
        } else {
            rezultate.date[masivId] = {
                gasit: false,
                sursa: null,
                peste_1800: risk(0),
                sub_1800: risk(0)
            };
        }
    }

    // Împarte în rapoarte regionale
    const reports = splitIntoReports(text);

    for (const report of reports) {
        // Riscul din headerul grafic explicit ("Risc MODERAT - peste 2000m")
        // Acesta are prioritate față de textul narativ din evaluare
        const headerRisk = extractHeaderRiskExplicit(report.full.substring(0, 600));
        const altInfo = extractAltitudeInfo(report.full.substring(0, 600));

        // Riscul sub 1800m din "EVALUAREA RISCULUI" (textul narativ)
        const { sub1800 } = extractAltitudeRisks(report.body);

        // riskPeste = headerul grafic (autoritar)
        // riskSub = din textul narativ dacă există, altfel 0
        const riskPeste = headerRisk;
        let riskSub = sub1800;

        // Raport cu range altitudinal (ex: "1500m-1800m") → riscul e sub 1800
        if (altInfo.type === 'range') {
            riskSub = headerRisk;
        }

        // Atribuie riscul masivelor din acest raport
        const masiveDinRaport = getMasiveFromReport(report);

        for (const masivId of masiveDinRaport) {
            if (MASIVE[masivId]?.noANMData) continue;

            rezultate.date[masivId] = {
                gasit: true,
                sursa: 'raport_regional',
                peste_1800: risk(riskPeste),
                sub_1800: risk(riskSub)
            };
        }
    }

    return rezultate;
}

// ==================== HELPERS ====================

function risk(nivel) {
    nivel = Math.max(0, Math.min(5, nivel || 0));
    return {
        nivel,
        text: LABELS[nivel] || "Necunoscut"
    };
}

// ==================== MAIN ====================

async function main() {
    const url = "https://www.meteoromania.ro/Upload-Produse/nivologie/nivologie.pdf";

    console.log("⬇️  Descărcare PDF...");
    const text = await downloadPDF(url);

    console.log("🔍 Parsare...");
    const rezultate = parseAvalancheRisks(text);

    fs.writeFileSync('date_meteo.json', JSON.stringify(rezultate, null, 2));
    console.log("✓ JSON generat: date_meteo.json\n");
    console.log(JSON.stringify(rezultate, null, 2));
}

// ==================== EXPORT ====================

module.exports = { parseAvalancheRisks, MASIVE, LABELS };

if (require.main === module) {
    main().catch(err => {
        console.error("Eroare:", err.message);
        process.exit(1);
    });
}
