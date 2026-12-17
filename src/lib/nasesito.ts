/**
 * Logica pura del gateway NAS: validazione dei codici, lettura della risposta di /cerca
 * e scelta di cosa importare. Nessun accesso alla rete: è testabile da sola.
 */

export type NasSorgente =
  | "archivio-root"
  | "disegni-commessa"
  | "backup-old"
  | "distinte"
  | "motor-list"
  | "sensor-list";

export interface NasFile {
  sorgente: string;
  nome: string;
  /** Minuscola, col punto (".pdf"). */
  estensione: string;
  bytes: number;
  modificato: string;
  percorso: string;
}

export interface NasRisultato {
  codice: string;
  trovati: number;
  pdf: number;
  migliore: NasFile | null;
  /** Solo con &tutti=1. */
  occorrenze?: NasFile[];
}

export type NasStato =
  | "trovato"
  | "solo-dwg"
  | "da-scegliere"
  | "non-trovato"
  | "nas-offline"
  | "errore";

/** Decisione su un codice prima del download. */
export interface NasDecisione {
  codice: string;
  stato: NasStato;
  /** File da importare in automatico (uno, o due per un ordine: ML + SL). */
  daImportare: NasFile[];
  /** Il file mostrato all'utente (il migliore o quello scelto). */
  file: NasFile | null;
  /** Quante copie esistono sul NAS. */
  copie: number;
  messaggio: string;
}

export const CODICE_RE = /^[A-Za-z0-9._-]{3,40}$/;
export const MAX_CODICI = 50;

/** Numeri d'ordine (conferme d'ordine), es. IT00126COC00104: portano a motor list e sensor list. */
export const ORDINE_RE = /^IT\d{5,}[A-Z]{2,4}\d{3,}$/i;

/**
 * Matricola della macchina (= commessa): due lettere per l'anno di vendita, da AA (2000) in
 * avanti (AB, AC… poi BA, BB…), quattro cifre e la C finale: BA0985C, BF1510C, AA1107C.
 * Spesso scritta senza C (BE2698). Solo A… e B…: "CR1548" o "DV1264" sono disegni.
 */
export const COMMESSA_RE = /^[AB][A-Z]\d{4}[A-Z]?$/i;

/** Massimo di commesse cercate in automatico per una richiesta cliente. */
export const MAX_COMMESSE_AUTO = 4;

/**
 * Commesse citate nei testi (mail, commessa scritta dall'operatore, lettura di Claude), per
 * recuperare dal NAS la distinta senza caricarla a mano. "BE1134C-R007622" → BE1134C.
 */
export function commesseNelTesto(testi: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const testo of testi) {
    if (!testo) continue;
    // Attaccata (BA0985C, anche minuscola) o staccata in maiuscolo come nelle mail (BA 0985, BA-0985 C).
    const attaccate = [...testo.toUpperCase().matchAll(/(?<![A-Z0-9])([AB][A-Z]\d{4}C?)(?![A-Z0-9])/g)];
    const staccate = [...testo.matchAll(/(?<![A-Za-z0-9])([AB][A-Z])[ -](\d{4})(?:[ -]?(C))?(?![A-Za-z0-9])/g)];
    const trovate = [
      ...attaccate.map((m) => ({ i: m.index ?? 0, codice: m[1] })),
      ...staccate.map((m) => ({ i: m.index ?? 0, codice: `${m[1]}${m[2]}${m[3] ?? ""}` })),
    ].sort((x, y) => x.i - y.i);
    for (const { codice } of trovate) {
      if (!COMMESSA_RE.test(codice)) continue;
      // BF0779 e BF0779C sono la stessa commessa: tiene la prima forma vista.
      const radice = codice.replace(/C$/, "");
      if (out.some((c) => c.replace(/C$/, "") === radice)) continue;
      out.push(codice);
    }
  }
  return out.slice(0, MAX_COMMESSE_AUTO);
}

/**
 * Il gateway cerca il codice come parola intera: "BF0779" non trova "BF0779C-R007860.xlsx".
 * Per una commessa senza lettera finale cerchiamo anche la variante con la C.
 */
export function varianteCommessa(codice: string): string | null {
  return /^[AB][A-Z]\d{4}$/i.test(codice) ? `${codice.toUpperCase()}C` : null;
}

/** Unisce al risultato del codice quello della sua variante (occorrenze senza doppioni). */
export function unisciVariante(r: NasRisultato | undefined, v: NasRisultato | undefined, codice: string): NasRisultato {
  const base: NasRisultato = r ?? { codice, trovati: 0, pdf: 0, migliore: null };
  if (!v || v.trovati <= 0) return base;
  const visti = new Set<string>();
  const occorrenze = [...(base.occorrenze ?? []), ...(v.occorrenze ?? (v.migliore ? [v.migliore] : []))].filter(
    (f) => !visti.has(f.percorso) && visti.add(f.percorso)
  );
  return {
    codice,
    trovati: Math.max(occorrenze.length, base.trovati + v.trovati),
    pdf: base.pdf + v.pdf,
    migliore: base.migliore ?? v.migliore,
    occorrenze,
  };
}

/** Codici per cui serve l'elenco completo delle occorrenze (&tutti=1). */
export function vuoleTutti(codice: string): boolean {
  return ORDINE_RE.test(codice) || COMMESSA_RE.test(codice);
}

/** Estensioni che l'app sa leggere e importa in automatico. */
const IMPORTABILI = new Set([".pdf", ".xlsx", ".xlsm", ".xls"]);
const SOLO_CAD = new Set([".dwg", ".dxf"]);
/** Sorgenti dove il nome del file inizia col codice ma è più lungo per natura (BF1510C-R007887.xlsx). */
const SORGENTI_PREFISSO = new Set(["distinte", "motor-list", "sensor-list"]);

export class CodiciNonValidi extends Error {}

/** Pulisce e valida i codici: maiuscoli, senza doppioni, max 50. Lancia CodiciNonValidi. */
export function normalizzaCodici(input: unknown): string[] {
  const grezzi = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\s,;]+/)
      : [];
  const codici: string[] = [];
  const scartati: string[] = [];
  for (const item of grezzi) {
    const codice = String(item ?? "").trim().toUpperCase();
    if (!codice) continue;
    if (!CODICE_RE.test(codice)) {
      scartati.push(codice.slice(0, 40));
      continue;
    }
    if (!codici.includes(codice)) codici.push(codice);
  }
  if (scartati.length) throw new CodiciNonValidi(`Codici non validi: ${scartati.join(", ")}`);
  if (!codici.length) throw new CodiciNonValidi("Nessun codice da cercare");
  if (codici.length > MAX_CODICI) throw new CodiciNonValidi(`Massimo ${MAX_CODICI} codici per volta`);
  return codici;
}

function testo(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function leggiFile(value: unknown): NasFile | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const nome = testo(raw.nome);
  const percorso = testo(raw.percorso);
  if (!nome || !percorso) return null;
  const estensione = (testo(raw.estensione) || nome.slice(nome.lastIndexOf("."))).toLowerCase();
  return {
    sorgente: testo(raw.sorgente),
    nome,
    estensione: estensione.startsWith(".") ? estensione : `.${estensione}`,
    bytes: Number(raw.bytes) || 0,
    modificato: testo(raw.modificato),
    percorso,
  };
}

/** La risposta di /cerca è sempre trattata come array (un singolo oggetto diventa [oggetto]). */
export function leggiRispostaCerca(json: unknown): NasRisultato[] {
  const lista = Array.isArray(json) ? json : json && typeof json === "object" ? [json] : [];
  const out: NasRisultato[] = [];
  for (const item of lista) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const codice = testo(raw.codice).toUpperCase();
    if (!codice) continue;
    const occ = Array.isArray(raw.occorrenze)
      ? raw.occorrenze.map(leggiFile).filter((f): f is NasFile => Boolean(f))
      : undefined;
    out.push({
      codice,
      trovati: Number(raw.trovati) || 0,
      pdf: Number(raw.pdf) || 0,
      migliore: leggiFile(raw.migliore),
      ...(occ ? { occorrenze: occ } : {}),
    });
  }
  return out;
}

function base(nome: string): string {
  const dot = nome.lastIndexOf(".");
  return (dot > 0 ? nome.slice(0, dot) : nome).toUpperCase();
}

/**
 * Il file corrisponde esattamente al codice? Ammesse solo le revisioni (R001324-V01, -REV2).
 * Una "famiglia" (R005276-006-01) non è il codice.
 */
export function nomeEsatto(nome: string, codice: string): boolean {
  const b = base(nome);
  const c = codice.toUpperCase();
  if (b === c) return true;
  if (!b.startsWith(c)) return false;
  return /^[-_ ]?(V|REV\.?\s*)\d{1,3}$/i.test(b.slice(c.length));
}

/** Data "2020-08-29 11:17" in millisecondi; 0 se non leggibile. */
function quando(file: NasFile): number {
  const ms = Date.parse(file.modificato.replace(" ", "T"));
  return Number.isNaN(ms) ? 0 : ms;
}

function rangoEstensione(est: string): number {
  if (est === ".pdf" || est === ".xlsx" || est === ".xlsm") return 0;
  if (est === ".xls" || est === ".dwg") return 1;
  return 2;
}

/** Il più adatto fra più file: estensione leggibile, poi il più recente. */
export function piuRecente(files: NasFile[]): NasFile | null {
  return (
    [...files].sort(
      (a, b) => rangoEstensione(a.estensione) - rangoEstensione(b.estensione) || quando(b) - quando(a)
    )[0] ?? null
  );
}

function tipoLista(file: NasFile): "ML" | "SL" | null {
  if (file.sorgente === "motor-list" || /-ML(\b|[-_. ])/i.test(file.nome)) return "ML";
  if (file.sorgente === "sensor-list" || /-SL(\b|[-_. ])/i.test(file.nome)) return "SL";
  return null;
}

function descrivi(file: NasFile): string {
  return `${file.nome} (${file.sorgente || "NAS"}, ${file.modificato || "data ignota"})`;
}

/** Ordine (IT…): importa la motor list e la sensor list più recenti fra le occorrenze. */
function decidiOrdine(r: NasRisultato): NasDecisione {
  const tutte = r.occorrenze?.length ? r.occorrenze : r.migliore ? [r.migliore] : [];
  const leggibili = tutte.filter((f) => IMPORTABILI.has(f.estensione));
  const ml = piuRecente(leggibili.filter((f) => tipoLista(f) === "ML"));
  const sl = piuRecente(leggibili.filter((f) => tipoLista(f) === "SL"));
  const daImportare = [ml, sl].filter((f): f is NasFile => Boolean(f));
  if (!daImportare.length) {
    return {
      codice: r.codice,
      stato: tutte.length ? "da-scegliere" : "non-trovato",
      daImportare: [],
      file: r.migliore,
      copie: r.trovati,
      messaggio: tutte.length
        ? "Nessuna motor list o sensor list riconoscibile: scegli il file."
        : "Ordine non trovato sul NAS: carica le liste a mano.",
    };
  }
  const mancanti = [!ml ? "motor list" : "", !sl ? "sensor list" : ""].filter(Boolean);
  return {
    codice: r.codice,
    stato: "trovato",
    daImportare,
    file: daImportare[0],
    copie: r.trovati,
    messaggio:
      daImportare.map(descrivi).join(" + ") + (mancanti.length ? ` · manca ${mancanti.join(" e ")}` : ""),
  };
}

/**
 * Commessa: la distinta più recente fra le occorrenze "distinte". Il "migliore" del gateway
 * può essere il PDF dello schema (BB2669C-TN003118.pdf), che all'offerta non serve.
 */
function decidiCommessa(r: NasRisultato): NasDecisione | null {
  const distinte = (r.occorrenze ?? []).filter(
    (f) => f.sorgente === "distinte" && IMPORTABILI.has(f.estensione) && base(f.nome).startsWith(r.codice)
  );
  const scelta = piuRecente(distinte);
  if (!scelta) return null;
  const altre = distinte.length > 1 ? ` · ${distinte.length} distinte, puoi sceglierne un'altra` : "";
  return {
    codice: r.codice,
    stato: "trovato",
    daImportare: [scelta],
    file: scelta,
    copie: r.trovati,
    messaggio: descrivi(scelta) + altre,
  };
}

/** Decide cosa fare di un risultato di /cerca. `scelta` = percorso indicato dall'utente. */
export function decidi(r: NasRisultato, scelta?: string): NasDecisione {
  const vuoto = { codice: r.codice, daImportare: [] as NasFile[], copie: r.trovati };

  if (scelta) {
    const file = [...(r.occorrenze ?? []), ...(r.migliore ? [r.migliore] : [])].find(
      (f) => f.percorso === scelta
    );
    if (!file) {
      return { ...vuoto, stato: "errore", file: null, messaggio: "La copia scelta non è più sul NAS." };
    }
    if (!IMPORTABILI.has(file.estensione)) {
      return {
        ...vuoto,
        stato: "solo-dwg",
        file,
        messaggio: `${descrivi(file)}: formato CAD, l'app non lo legge. Carica il PDF a mano.`,
      };
    }
    return { ...vuoto, stato: "trovato", daImportare: [file], file, messaggio: descrivi(file) };
  }

  if (ORDINE_RE.test(r.codice)) return decidiOrdine(r);
  if (COMMESSA_RE.test(r.codice)) {
    const commessa = decidiCommessa(r);
    if (commessa) return commessa;
  }

  const m = r.migliore;
  if (!m || r.trovati <= 0) {
    return { ...vuoto, stato: "non-trovato", file: null, messaggio: "Non trovato sul NAS: carica il file a mano." };
  }

  const accettato = nomeEsatto(m.nome, r.codice) || (SORGENTI_PREFISSO.has(m.sorgente) && base(m.nome).startsWith(r.codice));
  if (!accettato) {
    return {
      ...vuoto,
      stato: "da-scegliere",
      file: m,
      messaggio: `Nessun file con nome esatto ${r.codice} (${r.trovati} simili, es. ${m.nome}): scegli tu la copia.`,
    };
  }

  if (SOLO_CAD.has(m.estensione) || !IMPORTABILI.has(m.estensione)) {
    return {
      ...vuoto,
      stato: "solo-dwg",
      file: m,
      messaggio: `Disponibile solo ${m.estensione.slice(1).toUpperCase()} (${descrivi(m)}): carica il PDF a mano.`,
    };
  }

  const altre = r.trovati > 1 ? ` · ${r.trovati} copie, puoi sceglierne un'altra` : "";
  return { ...vuoto, stato: "trovato", daImportare: [m], file: m, messaggio: descrivi(m) + altre };
}

/** Chiave di cache: lo stesso file sul NAS non si riscarica se percorso, data e dimensione non cambiano. */
export function chiaveCache(file: NasFile): string {
  return `${file.modificato}|${file.bytes}`;
}
