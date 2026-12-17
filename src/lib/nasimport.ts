import "server-only";
import fs from "node:fs";
import path from "node:path";
import { getJson, putJson, useCloud } from "./cloud";
import { listDocumenti, readDocumento, saveDocumento } from "./documenti";
import { cerca, NasErrore, nasConfigurato, scaricaFile } from "./nas";
import {
  chiaveCache,
  decidi,
  unisciVariante,
  varianteCommessa,
  vuoleTutti,
  type NasDecisione,
  type NasFile,
  type NasRisultato,
  type NasStato,
} from "./nasesito";

/**
 * Recupero dal NAS: cerca i codici, scarica i file scelti e li salva come un caricamento
 * manuale (cartella documenti + Supabase Storage), così il resto dell'app li usa com'è.
 */

const DATA_FILE = path.join(process.cwd(), "data", "nas-import.json");
const CLOUD_PATH = "config/nas-import.json";
/** Il gateway è single-thread: non più di 4 download insieme. */
const PARALLELO = 4;

export interface EsitoImport {
  nome: string;
  giaPresente: boolean;
}

export interface EsitoCodice {
  codice: string;
  stato: NasStato;
  messaggio: string;
  file: NasFile | null;
  copie: number;
  importati: EsitoImport[];
}

export interface EsitoRecupero {
  online: boolean;
  esiti: EsitoCodice[];
}

/** percorso NAS → "modificato|bytes" + nome salvato. */
type Manifest = Record<string, { chiave: string; nome: string }>;

async function leggiManifest(): Promise<Manifest> {
  if (useCloud()) return (await getJson<Manifest>(CLOUD_PATH)) ?? {};
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) as Manifest;
  } catch {
    return {};
  }
}

async function scriviManifest(manifest: Manifest): Promise<void> {
  if (useCloud()) {
    await putJson(CLOUD_PATH, manifest);
    return;
  }
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(manifest, null, 2), "utf8");
}

/** Esegue i lavori con al massimo `limite` in corso. */
async function conLimite<T>(lavori: (() => Promise<T>)[], limite: number): Promise<T[]> {
  const out: T[] = new Array(lavori.length);
  let prossimo = 0;
  async function worker() {
    while (prossimo < lavori.length) {
      const i = prossimo++;
      out[i] = await lavori[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, lavori.length) }, worker));
  return out;
}

function offline(codici: string[], messaggio: string): EsitoRecupero {
  return {
    online: false,
    esiti: codici.map((codice) => ({
      codice,
      stato: "nas-offline" as const,
      messaggio,
      file: null,
      copie: 0,
      importati: [],
    })),
  };
}

/** Cerca sul NAS: ordini, commesse e i codici con una copia scelta vogliono tutte le occorrenze. */
async function cercaTutti(codici: string[], scelte: Record<string, string>): Promise<Map<string, NasRisultato>> {
  const completi = codici.filter((c) => vuoleTutti(c) || scelte[c]);
  const semplici = codici.filter((c) => !completi.includes(c));
  const varianti = codici.flatMap((c) => varianteCommessa(c) ?? []).filter((v) => !codici.includes(v));
  const [a, b, c] = await Promise.all([
    semplici.length ? cerca(semplici) : Promise.resolve([]),
    completi.length ? cerca(completi, { tutti: true }) : Promise.resolve([]),
    varianti.length ? cerca(varianti, { tutti: true }) : Promise.resolve([]),
  ]);
  const mappa = new Map([...a, ...b].map((r) => [r.codice, r]));
  const perVariante = new Map(c.map((r) => [r.codice, r]));
  for (const codice of codici) {
    const v = varianteCommessa(codice);
    if (v && perVariante.has(v)) mappa.set(codice, unisciVariante(mappa.get(codice), perVariante.get(v), codice));
  }
  return mappa;
}

/**
 * Cerca i codici e importa i file trovati. `scelte`: codice → percorso di una copia scelta
 * dall'utente; vale solo se il NAS la restituisce davvero per quel codice.
 */
export async function recuperaDalNas(
  codici: string[],
  scelte: Record<string, string> = {}
): Promise<EsitoRecupero> {
  if (!nasConfigurato()) return offline(codici, "Archivio NAS non configurato: carica il file a mano.");

  let risultati: Map<string, NasRisultato>;
  try {
    risultati = await cercaTutti(codici, scelte);
  } catch (err) {
    const messaggio = err instanceof NasErrore ? err.message : "Archivio NAS non raggiungibile: carica il file a mano.";
    return offline(codici, messaggio);
  }

  const decisioni: NasDecisione[] = codici.map((codice) => {
    const r = risultati.get(codice) ?? { codice, trovati: 0, pdf: 0, migliore: null };
    return decidi(r, scelte[codice]);
  });

  const manifest = await leggiManifest();
  const presenti = new Set(listDocumenti().map((doc) => doc.name));
  let manifestCambiato = false;
  let online = true;

  const esiti = await conLimite(
    decisioni.map((d) => async (): Promise<EsitoCodice> => {
      const esito: EsitoCodice = {
        codice: d.codice,
        stato: d.stato,
        messaggio: d.messaggio,
        file: d.file,
        copie: d.copie,
        importati: [],
      };
      for (const file of d.daImportare) {
        const memo = manifest[file.percorso];
        if (memo && memo.chiave === chiaveCache(file) && presenti.has(memo.nome)) {
          esito.importati.push({ nome: memo.nome, giaPresente: true });
          continue;
        }
        try {
          const { data } = await scaricaFile(file.percorso);
          const salvato = await saveDocumento(file.nome, data);
          manifest[file.percorso] = { chiave: chiaveCache(file), nome: salvato.name };
          presenti.add(salvato.name);
          manifestCambiato = true;
          esito.importati.push({ nome: salvato.name, giaPresente: false });
        } catch (err) {
          if (err instanceof NasErrore && err.tipo === "offline") online = false;
          esito.stato = err instanceof NasErrore && err.tipo === "offline" ? "nas-offline" : "errore";
          esito.messaggio = `${file.nome}: ${err instanceof Error ? err.message : "download non riuscito"}`;
        }
      }
      return esito;
    }),
    PARALLELO
  );

  if (manifestCambiato) {
    try {
      await scriviManifest(manifest);
    } catch {
      // Senza cache la prossima volta riscarica: non è un errore per l'utente.
    }
  }
  return { online, esiti };
}

/** Tutte le copie di un codice, per scegliere a mano. */
export async function copieDiCodice(codice: string): Promise<NasFile[]> {
  const variante = varianteCommessa(codice);
  const [[trovato], [perVariante]] = await Promise.all([
    cerca([codice], { tutti: true }),
    variante ? cerca([variante], { tutti: true }) : Promise.resolve([]),
  ]);
  const r = variante ? unisciVariante(trovato, perVariante, codice) : trovato;
  if (!r) return [];
  const tutte = r.occorrenze?.length ? r.occorrenze : r.migliore ? [r.migliore] : [];
  return tutte;
}

export interface SorgentiDalNas {
  /** File importati e letti: le distinte Excel e i PDF con i dati, gli altri solo col nome. */
  sorgenti: { name: string; data?: Buffer }[];
  /** Messaggi per l'operatore (trovato, non trovato, NAS offline). */
  avvisi: string[];
}

/** Oltre questa dimensione un PDF dal NAS entra solo col nome (Claude legge al massimo ~4 MB). */
const MAX_PDF_SORGENTE = 3 * 1024 * 1024;

/**
 * Richiesta cliente: recupera dal NAS la distinta delle commesse citate, come se l'operatore
 * l'avesse caricata. Non lancia mai: se il NAS non c'è restano il caricamento manuale e gli avvisi.
 */
export async function sorgentiDalNas(commesse: string[]): Promise<SorgentiDalNas> {
  if (!commesse.length || !nasConfigurato()) return { sorgenti: [], avvisi: [] };
  let esito: EsitoRecupero;
  try {
    esito = await recuperaDalNas(commesse);
  } catch {
    return { sorgenti: [], avvisi: ["Archivio NAS non raggiungibile: carica i file sorgente a mano."] };
  }
  if (!esito.online && esito.esiti.every((e) => !e.importati.length)) {
    return { sorgenti: [], avvisi: ["Archivio NAS non raggiungibile: carica i file sorgente a mano."] };
  }
  const sorgenti: SorgentiDalNas["sorgenti"] = [];
  const avvisi: string[] = [];
  for (const e of esito.esiti) {
    if (!e.importati.length) {
      avvisi.push(`Commessa ${e.codice}: ${e.messaggio}`);
      continue;
    }
    for (const { nome } of e.importati) {
      if (sorgenti.some((s) => s.name === nome)) continue;
      try {
        const data = await readDocumento(nome);
        const leggibile = /\.(xlsx|xlsm|xls)$/i.test(nome) || (/\.pdf$/i.test(nome) && data.length <= MAX_PDF_SORGENTE);
        sorgenti.push(leggibile ? { name: nome, data } : { name: nome });
      } catch {
        sorgenti.push({ name: nome });
      }
    }
    avvisi.push(`Dal NAS per la commessa ${e.codice}: ${e.importati.map((i) => i.nome).join(", ")}.`);
  }
  return { sorgenti, avvisi };
}
