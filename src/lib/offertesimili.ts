import { commesseNelTesto, varianteCommessa } from "./nasesito";

/**
 * Offerte simili sul NAS: dalla richiesta del cliente ai termini da cercare nelle offerte
 * già fatte (PDF IT00126SPO… in "Archiviazione SAGE\Vendita Ricambi\Offerte"), e lettura
 * della risposta del gateway. Nessun accesso alla rete: è testabile da sola.
 *
 * La somiglianza "a parole" la calcola il gateway (indice full-text dei PDF, BM25):
 * qui scegliamo solo le parole che contano.
 */

/** Massimo di termini mandati al gateway: oltre, la ricerca diventa rumore. */
export const MAX_TERMINI = 30;
export const MAX_RISULTATI = 20;

/** Parole che compaiono in quasi tutte le offerte o richieste e non distinguono niente. */
const VUOTE = new Set(
  [
    // italiano
    "il lo la le gli una uno un del dello della dei degli delle al allo alla ai agli alle dal dalla dai",
    "di da in con su per tra fra che chi non come anche piu più sono siamo essere avere questo questa",
    "quello quella nostro nostra vostro vostra vs ns cortese cortesemente gentile richiesta offerta",
    "prezzo prezzi quotazione ricambio ricambi pezzo pezzi pz nr num numero codice cod quantita quantità",
    "saluti grazie buongiorno salve distinti macchina impianto matricola commessa disegno fwd fw re rif",
    "completo completa completi tipo come",
    // inglese
    "the a an and or of to for with from on at by in is are be we our your you please kindly",
    "request quotation quote offer price prices spare spares part parts item items pcs pc qty quantity",
    "code number nr no regards thanks thank dear hello best machine plant serial drawing",
    "need needed send following below above as per this that these those it its",
    // tedesco / francese / spagnolo più frequenti nelle richieste
    "und der die das für mit von bitte angebot ersatzteile et le les des pour avec offre pièces",
    "el los las para con por oferta repuestos piezas",
  ]
    .join(" ")
    .split(/\s+/)
);

function senzaAccenti(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "");
}

/** Codice tecnico: lettere e cifre insieme (BE1134C, R007622, TK35HPC, C008516-01, KIT-SET-R14-P142). */
function eCodice(token: string): boolean {
  return /\d/.test(token) && /[A-Za-z]/.test(token) && token.replace(/[^A-Za-z0-9]/g, "").length >= 4;
}

/**
 * Termini di ricerca dalla richiesta: prima i codici (commessa, disegni, modello macchina),
 * poi le parole tecniche nell'ordine in cui compaiono. Niente doppioni, max MAX_TERMINI.
 */
export function terminiRicerca(testi: Array<string | null | undefined>): string[] {
  const codici: string[] = [];
  const parole: string[] = [];
  const visti = new Set<string>();
  for (const testo of testi) {
    if (!testo) continue;
    const tokens = senzaAccenti(testo).match(/[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]|[A-Za-z0-9]/g) ?? [];
    for (const grezzo of tokens) {
      if (eCodice(grezzo)) {
        const codice = grezzo.toUpperCase();
        if (visti.has(codice)) continue;
        visti.add(codice);
        codici.push(codice);
        continue;
      }
      // Parole con trattino non codici ("left-hand"): si spezzano.
      for (const pezzo of grezzo.split("-")) {
        const parola = pezzo.toLowerCase();
        if (parola.length < 3 || /^\d+$/.test(parola) || VUOTE.has(parola) || visti.has(parola)) continue;
        visti.add(parola);
        parole.push(parola);
      }
    }
  }
  return [...codici, ...parole].slice(0, MAX_TERMINI);
}

/** Termini scritti a mano dall'operatore (separati da spazi o virgole). */
export function terminiDaTesto(testo: string): string[] {
  return terminiRicerca([testo]);
}

/** Commesse con la variante con la C (BF0779 → BF0779, BF0779C): nell'offerta c'è "BF0779C-R…". */
export function conVarianti(commesse: string[]): string[] {
  const out: string[] = [];
  for (const c of commesse) {
    for (const v of [c.toUpperCase(), varianteCommessa(c)]) if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Parole del nome cliente (o di persone) da non cercare: "KRONOSPAN UA LLC" → kronospan. */
function paroleDa(escludi: Array<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const t of escludi) for (const p of terminiRicerca([t])) out.add(p.toLowerCase());
  return out;
}

/**
 * Termini per le offerte simili, in ordine di importanza: prima le commesse/matricole della
 * macchina (BF0779C), poi gli altri codici e le descrizioni dei pezzi. Mai il cliente: offerte
 * allo stesso cliente per altre macchine non sono "simili".
 */
export function terminiPerSimili(p: {
  commesse: string[];
  componenti: Array<string | null | undefined>;
  escludi?: Array<string | null | undefined>;
}): string[] {
  const commesse = conVarianti(p.commesse);
  const vietate = paroleDa(p.escludi ?? []);
  const resto = terminiRicerca(p.componenti).filter(
    (t) => !vietate.has(t.toLowerCase()) && !commesse.includes(t.toUpperCase())
  );
  return [...commesse, ...resto].slice(0, MAX_TERMINI);
}

/** Commesse fra i termini (anche scritte dall'operatore nel campo di ricerca). */
export function commesseDeiTermini(termini: string[]): string[] {
  return conVarianti(commesseNelTesto([termini.join(" ")]));
}

export interface OffertaSimile {
  /** Percorso relativo alla cartella offerte: identifica il PDF per aprirlo. */
  id: string;
  nome: string;
  /** Numero offerta senza revisione, es. IT00126SPO00929. */
  numero: string;
  /** Revisione più alta presente, es. R01. */
  revisione: string;
  cliente: string;
  data: string;
  /** Riferimento interno = numero ticket dell'offerta vecchia, se letto. */
  ticket: string;
  modificato: string;
  punteggio: number;
  /** Righe dell'offerta che contengono i termini cercati. */
  estratto: string;
  /** Offerta fatta per la stessa commessa/matricola della richiesta. */
  stessaCommessa?: boolean;
  /** Termini della ricerca presenti nell'offerta (dal gateway, o ricavati dall'estratto). */
  trovati: string[];
  /** Quanto dell'oggetto della richiesta si ritrova nell'offerta, 0–100. */
  percentuale?: number;
  /** Macchine dell'offerta (riga blu "SPARE PARTS FOR <modello>" + "<matricola>-<disegno>"). */
  macchine: { matricola: string; modello: string }[];
  /** Perché combacia: cosa della richiesta c'è nell'offerta, diviso per tipo. */
  perche?: { commesse: string[]; codici: string[]; parole: string[] };
}

export interface EsitoSimili {
  risultati: OffertaSimile[];
  /** Quante offerte ci sono nell'indice del gateway. */
  indicizzate: number;
  /** Ultimo aggiornamento dell'indice (ISO), vuoto se ignoto. */
  aggiornato: string;
}

function testo(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

/** id valido: percorso relativo a un PDF, senza risalire di cartella né percorsi assoluti. */
export function idValido(id: unknown): id is string {
  if (typeof id !== "string" || !id || id.length > 400) return false;
  if (!/\.pdf$/i.test(id)) return false;
  if (/^[\\/]|^[A-Za-z]:|\0/.test(id)) return false;
  return !id.split(/[\\/]/).some((parte) => parte === ".." || parte === ".");
}

/**
 * Macchine dell'offerta: dal gateway, o dall'estratto ("SPARE PARTS FOR TKK24 BRZ STD-V" e sotto
 * "BA0985C-R006769"). Senza modello resta solo la matricola.
 */
export function leggiMacchine(raw: unknown, estratto: string): { matricola: string; modello: string }[] {
  const out: { matricola: string; modello: string }[] = [];
  const aggiungi = (matricola: string, modello: string) => {
    const m = matricola.toUpperCase().trim();
    if (!/^[AB][A-Z]\d{4}C?$/.test(m) || out.some((x) => x.matricola === m)) return;
    out.push({ matricola: m, modello: modello.trim().slice(0, 60) });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") {
        const r = item as Record<string, unknown>;
        aggiungi(testo(r.matricola), testo(r.modello));
      } else aggiungi(testo(item), "");
    }
    if (out.length) return out;
  }
  for (const m of estratto.matchAll(/SPARE\s+PARTS?\s+FOR\s+([^\n]+)\s*\n\s*([AB][A-Z]\d{4}C?)(?![A-Z0-9])/gi)) {
    aggiungi(m[2], m[1]);
  }
  for (const m of estratto.matchAll(/(?<![A-Z0-9])([AB][A-Z]\d{4}C)(?=-[A-Z]{1,2}\d)/gi)) aggiungi(m[1], "");
  return out;
}

export function leggiRispostaSimili(json: unknown): EsitoSimili {
  const raw = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  const lista = Array.isArray(raw.risultati) ? raw.risultati : Array.isArray(json) ? json : [];
  const risultati: OffertaSimile[] = [];
  for (const item of lista) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = testo(r.id);
    if (!idValido(id)) continue;
    const nome = testo(r.nome) || id.split(/[\\/]/).pop() || id;
    risultati.push({
      id,
      nome,
      numero: testo(r.numero) || nome.replace(/R\d{2}\.pdf$/i, "").replace(/\.pdf$/i, ""),
      revisione: testo(r.revisione),
      cliente: testo(r.cliente),
      data: testo(r.data),
      ticket: testo(r.ticket),
      modificato: testo(r.modificato),
      punteggio: Number(r.punteggio) || 0,
      estratto: testo(r.estratto).slice(0, 600),
      trovati: Array.isArray(r.trovati) ? r.trovati.map(testo).filter(Boolean).slice(0, MAX_TERMINI) : [],
      macchine: leggiMacchine(r.macchine, testo(r.estratto)),
    });
  }
  return {
    risultati: risultati.slice(0, MAX_RISULTATI),
    indicizzate: Number(raw.indicizzate) || 0,
    aggiornato: testo(raw.aggiornato),
  };
}

/** Prima le offerte della stessa commessa, poi le altre simili a parole; senza doppioni. */
export function unisciRisultati(stessa: OffertaSimile[], simili: OffertaSimile[], max = 10): OffertaSimile[] {
  const visti = new Set<string>();
  const out: OffertaSimile[] = [];
  const daSimili = new Map(simili.map((r) => [r.id, r]));
  for (const r of stessa) {
    if (visti.has(r.id)) continue;
    visti.add(r.id);
    // La ricerca per commessa vede solo la commessa: i pezzi trovati vengono dall'altra ricerca.
    const altra = daSimili.get(r.id);
    const trovati = [...new Set([...(r.trovati ?? []), ...(altra?.trovati ?? [])])];
    out.push({ ...(altra ?? r), trovati, stessaCommessa: true });
  }
  for (const r of simili) if (!visti.has(r.id) && visti.add(r.id)) out.push(r);
  return out.slice(0, max);
}

function normale(v: string): string {
  return senzaAccenti(v).toLowerCase();
}

/** Il termine compare nel testo come parola (o inizio di parola: "chain" trova "chains"). */
function contiene(testoNorm: string, termine: string): boolean {
  const t = normale(termine).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${t}`).test(testoNorm);
}

/** Termini presenti in un testo (estratto + nome file), quando il gateway non li dice. */
export function terminiNelTesto(termini: string[], testo: string): string[] {
  const n = normale(testo);
  return termini.filter((t) => contiene(n, t));
}

export interface Match {
  percentuale: number;
  commesse: string[];
  codici: string[];
  parole: string[];
}

/**
 * Punteggio di match: con una commessa nella ricerca vale metà (l'altra metà sono i pezzi);
 * fra i pezzi un codice (disegno, modello) pesa il doppio di una parola.
 */
export function calcolaMatch(termini: string[], trovati: string[]): Match {
  const presi = new Set(trovati.map((t) => t.toUpperCase()));
  const commesseRicerca = commesseDeiTermini(termini);
  const radice = (c: string) => c.toUpperCase().replace(/C$/, "");
  const radiciRicerca = [...new Set(commesseRicerca.map(radice))];
  const commesse = commesseRicerca.filter((c) => presi.has(c));
  const radiciTrovate = new Set(commesse.map(radice));
  const altri = termini.filter((t) => !commesseRicerca.includes(t.toUpperCase()));
  const peso = (t: string) => (eCodice(t) ? 2 : 1);
  const totale = altri.reduce((sum, t) => sum + peso(t), 0);
  const preso = altri.filter((t) => presi.has(t.toUpperCase()));
  const quotaPezzi = totale ? preso.reduce((sum, t) => sum + peso(t), 0) / totale : 0;
  const quotaCommessa = radiciRicerca.length ? radiciTrovate.size / radiciRicerca.length : 0;
  const percentuale = radiciRicerca.length
    ? totale
      ? 50 * quotaCommessa + 50 * quotaPezzi
      : 100 * quotaCommessa
    : 100 * quotaPezzi;
  return {
    percentuale: Math.round(percentuale),
    commesse,
    codici: preso.filter(eCodice),
    parole: preso.filter((t) => !eCodice(t)),
  };
}

/** Aggiunge match e percentuale; dentro ogni gruppo (stessa commessa / altre) dalla più alta. */
export function conPunteggio(termini: string[], risultati: OffertaSimile[]): OffertaSimile[] {
  const conMatch = risultati.map((r, ordine) => {
    const trovati = r.trovati.length ? r.trovati : terminiNelTesto(termini, `${r.nome}\n${r.estratto}`);
    // Uscita dalla ricerca per commessa: la commessa c'è anche se l'estratto non la mostra.
    const commesse = r.stessaCommessa ? commesseDeiTermini(termini).filter((c) => !trovati.includes(c)) : [];
    const tutti = [...trovati, ...commesse];
    const { percentuale, ...perche } = calcolaMatch(termini, tutti);
    return { r: { ...r, trovati: tutti, percentuale, perche }, ordine };
  });
  return conMatch
    .sort(
      (a, b) =>
        Number(Boolean(b.r.stessaCommessa)) - Number(Boolean(a.r.stessaCommessa)) ||
        (b.r.percentuale ?? 0) - (a.r.percentuale ?? 0) ||
        a.ordine - b.ordine
    )
    .map((x) => x.r);
}
