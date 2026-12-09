import type { Offer, ProposalLine, SpareIndexRow } from "./types";
import { askClaude, DEFAULT_MODEL, isApiKeyConfigured } from "./anthropic";
import { getIstruzioni } from "./istruzioni";

export const OFFER_SYSTEM_PROMPT = `Sei l'editor commerciale delle offerte ricambi Trasmec.

Ricevi una BOZZA OFFERTA già costruita da regole fisse (distinta, tabella indici, Spare Parts List, motori ML, sensori SL). Il tuo compito NON è ricalcolare l'offerta.

COMPITO
- Riscrivi il campo descriptionEN di ogni riga, in inglese commerciale conciso.
- descriptionEN deve essere SEMPRE e solo in inglese: traduci ogni parola italiana (es. cuscinetto → bearing, anello di tenuta → seal ring, ralla → washer, settore → sector, portella → door). Se la riga contiene la stessa descrizione in inglese e in italiano, tieni solo l'inglese. Codici, sigle e misure restano come sono.
- Se ci sono ISTRUZIONI AGGIUNTIVE DELL'OPERATORE, applicale: hanno la precedenza sulle regole di stile qui sotto.
  - Se un'istruzione dà la descrizione da usare per un pezzo (o un tipo di pezzo), usala.
  - Se un'istruzione dice che un pezzo (per codice, codice distinta, indice o descrizione) deve avere un codice diverso, restituisci "code" con il nuovo codice per quelle righe. Solo codici scritti nell'istruzione o ricavabili da essa senza inventare; se l'istruzione richiede dati che non hai, lascia il codice com'è.
- Applica la colonna "strutturaDescrizione" dell'indice se presente. Segnaposto: {modello}, {resto}, {model} = famiglia/modello ricavato dalla distinta (es. TM100CLC, UCFL208). "X più numero" → X + misura (es. UCFL208). Non aggiungere "Support" se l'indice non è un supporto.
- Per i gruppi "cuscinetti" (highlightGroup=cuscinetti): la prima riga è l'assieme (supporto/kit); le successive sono i componenti gialli della scheda (cuscinetti, ralle, tenute/ANT). Non fondere le righe. Descrizione assieme dal template; sotto = tipo + modello, breve.
- Motori e sensori: tieni modello/funzione, togli rumore di distinta.

VIETATO
- Aggiungere, togliere o riordinare righe.
- Cambiare code senza un'istruzione dell'operatore che lo chieda per quel pezzo.
- Cambiare bomCode, quantità, U.M., mapped, highlightGroup, compoundHue.
- Inventare codici o pezzi non presenti nella bozza o nelle istruzioni.
- Restituire markdown o testo fuori dal JSON.
- Ignorare le istruzioni aggiuntive dell'operatore quando riguardano descrizioni o codici.

OUTPUT
JSON stretto:
{"lines":[{"id":"string","descriptionEN":"string","code":"solo se cambia per istruzione"}]}
Una voce per ogni id ricevuto. Ometti "code" se il codice non cambia.`;

/** Righe per richiesta a Claude e richieste in parallelo. */
const BLOCCO = 60;
const PARALLELO = 8;

/**
 * Glossario minimo dei termini italiani più frequenti in distinta e listino: vale solo se Claude
 * non ha rifinito la riga (API assente o blocco fallito), così la descrizione esce comunque in inglese.
 */
const GLOSSARIO: [RegExp, string][] = [
  [/\bralla per cuscinetto assiale\b/gi, "Thrust bearing washer"],
  [/\bspruzzatore antincendio\b/gi, "Fire sprinkler"],
  [/\bcuscinetto radiale\b/gi, "Radial bearing"],
  [/\bcuscinetto assiale\b/gi, "Thrust bearing"],
  [/\bcuscinett[oi]\b/gi, "Bearing"],
  [/\banello (di )?tenuta\b/gi, "Seal ring"],
  [/\bralla\b/gi, "Washer"],
  [/\bsettor[ei]\b/gi, "Sector"],
  [/\bverniciat[oai]\b/gi, "painted"],
  [/\bsupport[oi]\b/gi, "Support"],
  [/\bcatena\b/gi, "Chain"],
  [/\btappeto\b/gi, "Belt"],
  [/\brull[oi]\b/gi, "Roller"],
  [/\bmotore\b/gi, "Motor"],
  [/\bsensore\b/gi, "Sensor"],
  [/\bbulloneria\b/gi, "bolts"],
  [/\bcompleti di\b/gi, "complete with"],
];

export function traduciTesto(text: string): string {
  let out = text;
  // «door PORTELL…»: la parola italiana ripete «door».
  out = out.replace(/\b(door)\s+portell[ae]?\b/gi, "$1").replace(/\bportell[ae]?\b/gi, "Door");
  // «Fire sprinkler X Spruzzatore antincendio X»: tieni la parte inglese.
  out = out.replace(/\s+spruzzatore antincendio\b.*$/i, "");
  for (const [re, en] of GLOSSARIO) out = out.replace(re, en);
  return out.replace(/\s+/g, " ").trim();
}

function traduciSenzaClaude(line: ProposalLine): void {
  const text = line.descriptionEN || line.descriptionIT || "";
  if (text) line.descriptionEN = traduciTesto(text);
}

function traduciTutteSenzaClaude(offer: Offer): void {
  for (const m of offer.machines) for (const l of [...m.spares, ...m.motors, ...m.sensors]) traduciSenzaClaude(l);
}

function systemPrompt(): string {
  const extra = getIstruzioni().trim();
  if (!extra) return OFFER_SYSTEM_PROMPT;
  return `${OFFER_SYSTEM_PROMPT}

ISTRUZIONI AGGIUNTIVE DELL'OPERATORE
Segui anche queste indicazioni. Restano validi i vincoli VIETATO e il formato OUTPUT.
${extra}`;
}

interface LinePayload {
  id: string;
  code: string;
  bomCode?: string;
  category: string;
  descriptionEN: string;
  notes?: string;
  highlightGroup?: string;
  indice?: string;
  strutturaDescrizione?: string;
  descrizioneOfferta?: string;
  gestione?: string;
}

function indexByName(indices: SpareIndexRow[]): Map<string, SpareIndexRow> {
  const map = new Map<string, SpareIndexRow>();
  for (const row of indices) {
    map.set(row.indice.trim().toUpperCase(), row);
  }
  return map;
}

function collectLines(
  offer: Offer,
  indices: SpareIndexRow[]
): { payload: LinePayload[]; apply: Array<{ line: ProposalLine }> } {
  const byIndice = indexByName(indices);
  const payload: LinePayload[] = [];
  const apply: Array<{ line: ProposalLine }> = [];
  let n = 0;

  const push = (line: ProposalLine, extra?: Partial<LinePayload>) => {
    n += 1;
    const id = String(n);
    const indice = extra?.indice || line.notes;
    const idx = indice ? byIndice.get(indice.toUpperCase()) : undefined;
    payload.push({
      id,
      code: line.code,
      bomCode: line.bomCode,
      category: line.category,
      descriptionEN: line.descriptionEN || line.descriptionIT || "",
      notes: line.notes,
      highlightGroup: line.highlightGroup,
      indice: idx?.indice ?? extra?.indice,
      strutturaDescrizione: idx?.strutturaDescrizione,
      descrizioneOfferta: idx?.descrizioneOfferta,
      gestione: idx?.gestione,
    });
    apply.push({ line });
  };

  for (const m of offer.machines) {
    for (const l of m.spares) push(l);
    for (const l of m.motors) push(l);
    for (const l of m.sensors) push(l);
  }
  return { payload, apply };
}

function extractJson(text: string): { lines?: { id: string; descriptionEN?: string; code?: string }[] } {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1].trim() : trimmed;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Risposta Claude senza JSON");
  return JSON.parse(raw.slice(start, end + 1));
}

/**
 * Chiede a Claude di rifinire le descrizioni commerciali sulla bozza già calcolata.
 * In caso di errore/assenza API key lascia l'offerta invariata.
 */
export async function refineOfferWithClaude(
  offer: Offer,
  indices: SpareIndexRow[]
): Promise<Offer> {
  if (!isApiKeyConfigured()) {
    traduciTutteSenzaClaude(offer);
    return {
      ...offer,
      meta: {
        ...offer.meta,
        claude: { used: false, reason: "API key mancante" },
      },
    };
  }

  const { payload, apply } = collectLines(offer, indices);
  if (!payload.length) {
    return {
      ...offer,
      meta: { ...offer.meta, claude: { used: false, reason: "nessuna riga" } },
    };
  }

  const intestazione = `Bozza offerta ricambi Trasmec da rifinire (descriptionEN; code solo se un'istruzione dell'operatore lo chiede).

Cliente: ${offer.header.customer || "—"}
Progetto: ${offer.header.projectName || "—"}
Ordine: ${offer.header.orderNumber || "—"}

Tabella indici:
${JSON.stringify(
  indices.map((i) => ({
    indice: i.indice,
    descrizioneOfferta: i.descrizioneOfferta,
    gestione: i.gestione,
    strutturaDescrizione: i.strutturaDescrizione,
    sparePartsList: i.sparePartsList,
  })),
  null,
  2
)}`;

  // Offerte grandi (centinaia di righe) in un'unica risposta uscivano troncate e il JSON non si leggeva:
  // nessuna riga veniva rifinita né tradotta. A blocchi, un errore tocca solo il suo blocco.
  const blocchi: LinePayload[][] = [];
  for (let i = 0; i < payload.length; i += BLOCCO) blocchi.push(payload.slice(i, i + BLOCCO));

  try {
    const byId = new Map<string, { id: string; descriptionEN?: string; code?: string }>();
    const errori: string[] = [];
    let prossimo = 0;
    const worker = async () => {
      while (prossimo < blocchi.length) {
        const blocco = blocchi[prossimo++];
        try {
          const text = await askClaude({
            system: systemPrompt(),
            prompt: `${intestazione}\n\nRighe (id da ripetere in output):\n${JSON.stringify(blocco, null, 2)}`,
            maxTokens: 8192,
          });
          for (const l of extractJson(text).lines ?? []) byId.set(String(l.id), l);
        } catch (err) {
          errori.push(err instanceof Error ? err.message : String(err));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLELO, blocchi.length) }, worker));
    if (errori.length === blocchi.length) throw new Error(errori[0]);

    const hasRules = getIstruzioni().trim().length > 0;
    let updated = 0;
    const codesChanged: string[] = [];
    for (let i = 0; i < apply.length; i++) {
      const line = apply[i].line;
      const out = byId.get(String(i + 1));
      const desc = (out?.descriptionEN ?? "").trim();
      if (desc) {
        line.descriptionEN = desc;
        updated += 1;
      } else {
        traduciSenzaClaude(line);
      }
      if (!out) continue;
      // Codice diverso solo su istruzione dell'operatore: il vecchio resta come codice distinta.
      const code = (out.code ?? "").trim();
      if (hasRules && code && code.toUpperCase() !== line.code.toUpperCase()) {
        codesChanged.push(`${line.code} → ${code}`);
        if (!line.bomCode) line.bomCode = line.code;
        line.code = code;
        line.mapped = true;
      }
    }
    const avvisi = [
      ...((offer.meta?.warnings as string[] | undefined) ?? []),
      ...(codesChanged.length ? [`Codici cambiati dalle istruzioni personalizzate: ${codesChanged.join(", ")}.`] : []),
      ...(errori.length
        ? [`Rifinitura Claude non riuscita su ${errori.length} blocchi di righe su ${blocchi.length}: quelle descrizioni sono tradotte solo con il glossario base.`]
        : []),
    ];
    return {
      ...offer,
      meta: {
        ...offer.meta,
        claude: {
          used: true,
          model: DEFAULT_MODEL,
          linesSent: payload.length,
          linesUpdated: updated,
          codesChanged: codesChanged.length ? codesChanged : undefined,
        },
        warnings: avvisi.length ? avvisi : offer.meta?.warnings,
      },
    };
  } catch (err) {
    traduciTutteSenzaClaude(offer);
    return {
      ...offer,
      meta: {
        ...offer.meta,
        claude: {
          used: false,
          model: DEFAULT_MODEL,
          error: err instanceof Error ? err.message : String(err),
        },
      },
    };
  }
}
