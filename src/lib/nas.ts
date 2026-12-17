import "server-only";
import { leggiRispostaCerca, MAX_CODICI, type NasRisultato } from "./nasesito";
import {
  commesseDeiTermini,
  conPunteggio,
  idValido,
  leggiRispostaSimili,
  MAX_RISULTATI,
  MAX_TERMINI,
  unisciRisultati,
  type EsitoSimili,
} from "./offertesimili";

/**
 * Client del gateway NAS Trasmec (sola lettura, dietro Cloudflare Tunnel).
 * NAS_URL e NAS_API_KEY restano lato server: mai nel browser, mai nei log.
 */

export type NasErroreTipo =
  | "non-configurato"
  | "offline"
  | "chiave"
  | "vietato"
  | "non-trovato"
  | "risposta";

export class NasErrore extends Error {
  constructor(
    public readonly tipo: NasErroreTipo,
    message: string
  ) {
    super(message);
    this.name = "NasErrore";
  }
}

const TIMEOUT_MS = 10_000;
/** Dopo gli header, il corpo di un file (DXF fino a ~8 MB) ha più tempo. */
const TIMEOUT_CORPO_MS = 60_000;

interface Config {
  url: string;
  headers: Record<string, string>;
}

function config(): Config | null {
  const url = (process.env.NAS_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.NAS_API_KEY || "").trim();
  if (!url || !key) return null;
  const headers: Record<string, string> = { "X-Api-Key": key };
  const cfId = (process.env.CF_ACCESS_CLIENT_ID || "").trim();
  const cfSecret = (process.env.CF_ACCESS_CLIENT_SECRET || "").trim();
  if (cfId && cfSecret) {
    headers["CF-Access-Client-Id"] = cfId;
    headers["CF-Access-Client-Secret"] = cfSecret;
  }
  return { url, headers };
}

export function nasConfigurato(): boolean {
  return config() !== null;
}

const OFFLINE = "Archivio NAS non raggiungibile: carica il file a mano.";

async function richiesta(percorso: string, opts: { autenticata?: boolean } = {}): Promise<Response> {
  const cfg = config();
  if (!cfg) throw new NasErrore("non-configurato", "Archivio NAS non configurato: carica il file a mano.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${cfg.url}${percorso}`, {
      headers: opts.autenticata === false ? {} : cfg.headers,
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    // Timeout, DNS del tunnel cambiato, PC spento: stesso messaggio, senza dettagli di rete.
    throw new NasErrore("offline", OFFLINE);
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return res;
  if (res.status === 401) throw new NasErrore("chiave", "Chiave del NAS non accettata.");
  if (res.status === 403) throw new NasErrore("vietato", "Percorso non consentito dal NAS.");
  if (res.status === 404) throw new NasErrore("non-trovato", "File non trovato sul NAS.");
  // 502/530 ecc. arrivano da Cloudflare quando il tunnel è giù.
  if (res.status >= 500) throw new NasErrore("offline", OFFLINE);
  throw new NasErrore("risposta", `Il NAS ha risposto ${res.status}.`);
}

/** GET /salute → true se il gateway risponde "ok". */
export async function salute(): Promise<boolean> {
  try {
    const res = await richiesta("/salute", { autenticata: false });
    return (await res.text()).trim().toLowerCase() === "ok";
  } catch {
    return false;
  }
}

/** GET /cerca: un risultato per codice (max 50). `tutti` aggiunge tutte le occorrenze. */
export async function cerca(codici: string[], opts: { tutti?: boolean } = {}): Promise<NasRisultato[]> {
  if (!codici.length) return [];
  if (codici.length > MAX_CODICI) throw new NasErrore("risposta", `Massimo ${MAX_CODICI} codici per volta`);
  const q = encodeURIComponent(codici.join(","));
  const res = await richiesta(`/cerca?q=${q}${opts.tutti ? "&tutti=1" : ""}`);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new NasErrore("risposta", "Risposta del NAS non leggibile.");
  }
  return leggiRispostaCerca(json);
}

/** GET /file: scarica un file. `percorso` deve venire da una risposta di /cerca. */
export async function scaricaFile(percorso: string): Promise<{ data: Buffer; contentType: string }> {
  if (!percorso) throw new NasErrore("non-trovato", "Percorso vuoto.");
  const res = await richiesta(`/file?p=${encodeURIComponent(percorso)}`);
  const timer = setTimeout(() => void res.body?.cancel().catch(() => {}), TIMEOUT_CORPO_MS);
  try {
    const data = Buffer.from(await res.arrayBuffer());
    return { data, contentType: res.headers.get("content-type") || "application/octet-stream" };
  } catch {
    throw new NasErrore("offline", OFFLINE);
  } finally {
    clearTimeout(timer);
  }
}

/** GET /offerte/simili: offerte già fatte più simili ai termini (indice full-text del gateway). */
export async function offerteSimili(termini: string[], n = 10): Promise<EsitoSimili> {
  const q = termini.filter(Boolean).slice(0, MAX_TERMINI);
  if (!q.length) return { risultati: [], indicizzate: 0, aggiornato: "" };
  const quante = Math.max(1, Math.min(MAX_RISULTATI, Math.floor(n)));
  const res = await richiesta(`/offerte/simili?q=${encodeURIComponent(q.join(" "))}&n=${quante}`);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new NasErrore("risposta", "Risposta del NAS non leggibile.");
  }
  return leggiRispostaSimili(json);
}

/**
 * Offerte simili con la commessa al primo posto: prima quelle che citano la stessa
 * commessa/matricola, poi le altre simili a parole (pezzi, descrizioni).
 */
export async function cercaOfferteSimili(termini: string[], n = 10): Promise<EsitoSimili> {
  const commesse = commesseDeiTermini(termini);
  const [stessa, simili] = await Promise.all([
    commesse.length ? offerteSimili(commesse, n) : Promise.resolve(null),
    offerteSimili(termini, n),
  ]);
  return { ...simili, risultati: conPunteggio(termini, unisciRisultati(stessa?.risultati ?? [], simili.risultati, n)) };
}

/** GET /offerte/file: il PDF di un'offerta vecchia. `id` viene da una risposta di /offerte/simili. */
export async function scaricaOfferta(id: string): Promise<{ data: Buffer; contentType: string }> {
  if (!idValido(id)) throw new NasErrore("non-trovato", "Offerta non valida.");
  const res = await richiesta(`/offerte/file?id=${encodeURIComponent(id)}`);
  const timer = setTimeout(() => void res.body?.cancel().catch(() => {}), TIMEOUT_CORPO_MS);
  try {
    return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") || "application/pdf" };
  } catch {
    throw new NasErrore("offline", OFFLINE);
  } finally {
    clearTimeout(timer);
  }
}
