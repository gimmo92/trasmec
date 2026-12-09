import fs from "node:fs";
import path from "node:path";
import { getJson, putJson, useCloud } from "./cloud";
import { listDocumentiClassificati } from "./documenti";
import { FILE_GENERALI, type DocumentoFile } from "./types";

const DATA_FILE = path.join(process.cwd(), "data", "archivio.json");
const CLOUD_PATH = "config/archivio.json";

interface SavedLink {
  ordini: string[];
  manual: boolean;
}

export interface ArchivioDistinta extends DocumentoFile {
  /** Nomi dei file ordine a cui la distinta è associata. */
  ordini: string[];
  manual: boolean;
}

export interface Archivio {
  ordini: DocumentoFile[];
  distinte: ArchivioDistinta[];
  /** Liste motori e sensori, collegate agli ordini come le distinte. */
  liste: ArchivioDistinta[];
  /** Spare part list, info spare parts e calcolo costo catene: non si legano a un'offerta. */
  generali: DocumentoFile[];
  /** Disegni e altri file: si collegano a un'offerta solo a mano. */
  altri: ArchivioDistinta[];
}

const LISTE: DocumentoFile["kind"][] = ["lista-motori", "lista-sensori"];

function isCollegabile(file: DocumentoFile): boolean {
  return file.kind === "distinta" || LISTE.includes(file.kind);
}

function isGenerale(file: DocumentoFile): boolean {
  return FILE_GENERALI.includes(file.kind);
}

let memory: Record<string, SavedLink> | null = null;

function orderCodesOf(order: DocumentoFile): string[] {
  if (order.codes?.length) return order.codes;
  return order.code ? [order.code] : [];
}

function alive(names: string[], orders: DocumentoFile[]): string[] {
  const known = new Set(orders.map((order) => order.name));
  return names.filter((name) => known.has(name));
}

/**
 * Ordini del file: scelta manuale, altrimenti gli ordini che citano la sua commessa
 * (per le liste motori/sensori basta una commessa in comune).
 */
export function ordiniPerDistinta(
  distinta: DocumentoFile,
  orders: DocumentoFile[],
  saved?: SavedLink
): { ordini: string[]; manual: boolean } {
  if (saved?.manual) return { ordini: alive(saved.ordini, orders), manual: true };
  const own = LISTE.includes(distinta.kind)
    ? distinta.codes ?? []
    : distinta.code
      ? [distinta.code]
      : [];
  if (own.length) {
    const auto = orders
      .filter((order) => orderCodesOf(order).some((code) => own.includes(code)))
      .map((order) => order.name);
    if (auto.length) return { ordini: auto, manual: false };
  }
  return { ordini: alive(saved?.ordini ?? [], orders), manual: false };
}

function readLocal(): Record<string, SavedLink> {
  if (!fs.existsSync(DATA_FILE)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) as Record<string, SavedLink>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function loadLinks(): Promise<Record<string, SavedLink>> {
  if (memory) return memory;
  if (useCloud()) {
    const remote = await getJson<Record<string, SavedLink>>(CLOUD_PATH);
    if (remote && typeof remote === "object" && !Array.isArray(remote)) {
      memory = remote;
      return remote;
    }
  }
  memory = readLocal();
  return memory;
}

async function saveLinks(links: Record<string, SavedLink>): Promise<void> {
  memory = links;
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(links, null, 2), "utf8");
  } catch (err) {
    if (!useCloud()) throw err;
  }
  if (useCloud()) await putJson(CLOUD_PATH, links);
}

export async function readArchivio(): Promise<Archivio> {
  const files = await listDocumentiClassificati();
  const ordini = files.filter((file) => file.kind === "ordine");
  const saved = await loadLinks();
  const links = (name: string): SavedLink | undefined => saved[name];
  const collega = (file: DocumentoFile): ArchivioDistinta => {
    const link = ordiniPerDistinta(file, ordini, saved[file.name]);
    return { ...file, ordini: link.ordini, manual: link.manual };
  };
  const distinte = files.filter((file) => file.kind === "distinta").map(collega);
  const liste = files.filter((file) => LISTE.includes(file.kind)).map(collega);
  const generali = files
    .filter(isGenerale)
    .sort((a, b) => FILE_GENERALI.indexOf(a.kind) - FILE_GENERALI.indexOf(b.kind) || a.name.localeCompare(b.name));
  const altri = files
    .filter((file) => file.kind !== "ordine" && !isCollegabile(file) && !isGenerale(file))
    .map((file): ArchivioDistinta => {
      const saved = links(file.name);
      return { ...file, ordini: alive(saved?.ordini ?? [], ordini), manual: Boolean(saved?.manual) };
    });
  return { ordini, distinte, liste, generali, altri };
}

/** Toglie l'associazione salvata di un file eliminato. */
export async function dimenticaFile(name: string): Promise<void> {
  const links = await loadLinks();
  if (!links[name]) return;
  delete links[name];
  await saveLinks(links);
}

/**
 * Associa un file a uno o più ordini. La scelta resta anche se arrivano altri file.
 * Distinte e liste devono restare su almeno un'offerta; disegni e altri file si possono anche scollegare.
 */
export async function associaDistinta(distintaName: string, orderNames: string[]): Promise<ArchivioDistinta> {
  const archivio = await readArchivio();
  const obbligatorio = [...archivio.distinte, ...archivio.liste].find((file) => file.name === distintaName);
  const distinta = obbligatorio ?? archivio.altri.find((file) => file.name === distintaName);
  if (!distinta) throw new Error("File non trovato");
  const wanted = [...new Set(orderNames.map((name) => name.trim()).filter(Boolean))];
  const known = new Set(archivio.ordini.map((order) => order.name));
  if (wanted.some((name) => !known.has(name))) throw new Error("Offerta non trovata");
  if (obbligatorio && archivio.ordini.length > 0 && wanted.length === 0) {
    throw new Error("Ogni file va associato ad almeno un'offerta");
  }
  const links = await loadLinks();
  links[distintaName] = { ordini: wanted, manual: true };
  await saveLinks(links);
  return { ...distinta, ordini: wanted, manual: true };
}
