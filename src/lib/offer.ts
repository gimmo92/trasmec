import type { BomRow, DocumentoFile, MachineSection, Offer, ProposalLine, SpareIndexRow } from "./types";
import { listDocumentiClassificati, resolveDocumento } from "./documenti";
import { parseBomForOffer, parseNum, recommendedFromInstalled, isSparePartCode } from "./excel";
import { parseMotorList, parseSensorList, groupByJobBase } from "./motorsensor";
import { extractPdfText, parseOrderPdf } from "./orderpdf";
import { getSpareCodeMap, type SpareCodeMap } from "./spareindex";
import { listIndici } from "./indici";
import {
  getSpareCatalog,
  catalogLookup,
  normKey,
  transmissionChainKey,
  type CatalogBearing,
  type SpareCatalog,
} from "./sparecatalog";
import { refineOfferWithClaude } from "./claudeoffer";
import { getIstruzioni, wantsFacSimile } from "./istruzioni";
import { prezzoKit } from "./kitsettori";
import { prepareApp } from "./prepare";
import { isJobCode, jobCode } from "./jobcode";
import { readArchivio } from "./archivio";
import { readDrawings, type DrawingInfo } from "./disegni";
import {
  chainAssemblyKind,
  readChainCostRows,
  tkCodeForDrawing,
  type ChainCostRow,
} from "./chaincost";
import { applyPriceToLine } from "./ypri";

export interface BuildOfferOptions {
  /** File dell'ordine da cui generare. Obbligatorio. */
  orderPath?: string;
  restrictPaths?: string[];
  /** Codice anagrafica cliente YPRI; sovrascrive quello letto dal PDF. */
  customerCode?: string;
}

function mapBomFiles(docs: DocumentoFile[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const d of docs) {
    if (d.kind !== "distinta") continue;
    if (!/\.(xlsx|xlsm|xls)$/i.test(d.name)) continue;
    const base = (d.code || jobCode(d.name) || "").toUpperCase();
    if (!isJobCode(base)) continue;
    if (!map.has(base)) map.set(base, d.name);
  }
  return map;
}

function isComposto(gestione: string): boolean {
  return /^composto/i.test(gestione.trim());
}

function hasCuscinetti(gestione: string): boolean {
  return /cuscinett/i.test(gestione);
}

function useSpareList(row: SpareIndexRow): boolean {
  return row.sparePartsList === "SI";
}

function indexTokens(indice: string): string[] {
  return indice
    .split(/[\s,;/]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tokenInDescription(desc: string, token: string): boolean {
  if (!desc || !token) return false;
  if (/\s/.test(token)) return desc.toUpperCase().includes(token.toUpperCase());
  const re = new RegExp(
    `(^|[^A-Za-z0-9])(${escapeRe(token)}[A-Za-z0-9\\-]*)`,
    "gi"
  );
  for (const m of desc.matchAll(re)) {
    const word = m[2] || "";
    if (tokenAccepted(token, word)) return true;
  }
  return false;
}

/** Token corti (SN, TM, TP): evita falsi positivi tipo SNODO. Token lunghi: prefisso (SPAZ→SPAZZOLA). */
function tokenAccepted(token: string, word: string): boolean {
  const t = token.toUpperCase();
  const w = word.toUpperCase();
  if (!w.startsWith(t)) return false;
  if (w === t) return true;
  if (t.length >= 4) return true;
  if (/\d/.test(w)) return true;
  const extra = w.slice(t.length).replace(/-/g, "");
  return extra.length > 0 && extra.length <= 2 && /^[A-Z]+$/.test(extra);
}

const TM_EXECUTION = ["2RP", "CLC", "CLS", "LOC", "SP", "V", "P"];

/** LOC, V LOC, CLC, 2RP, P CLC. Si ferma al primo pezzo che non è un'esecuzione. */
function tmExecution(raw: string): string {
  let rest = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  let out = "";
  while (rest) {
    const hit = TM_EXECUTION.find((word) => rest.startsWith(word));
    if (!hit) break;
    out += hit;
    rest = rest.slice(hit.length);
  }
  return out;
}

function tmSheetKey(desc: string): string | null {
  const m = desc.match(/\bTM\s*(\d+)\s*([A-Z0-9]*(?:\s+[A-Z0-9]+){0,3})/i);
  if (!m) return null;
  const exec = tmExecution(m[2] || "");
  return `TM${m[1]}${exec}`;
}

function familyToken(desc: string, token: string): string {
  if (/^SECTOR$/i.test(token)) {
    // Z = testa motrice, R = testa di rinvio (vedi addToothedSectors).
    const spec = desc.match(/\b([ZR])\s*=\s*(\d+)(?:\D+P\s*=\s*(\d+))?/i);
    if (spec) {
      const side = spec[1].toUpperCase();
      return spec[3] ? `${side}${spec[2]} P${spec[3]}` : `${side}${spec[2]}`;
    }
  }
  const chainType = desc.match(/(\d{4,})\s*(MN|CN)/i);
  if (chainType && /chain|trasport|convey/i.test(`${token} ${desc}`)) {
    return `${chainType[1]}${chainType[2]}`.toUpperCase();
  }
  // "TM 65 LOC", "TM 65 V LOC", "TM 75 2RP", "TM140PCLC" → scheda omonima.
  // Senza l'esecuzione, TM65 è troppo corto e non aggancia né LOC né V LOC.
  if (/^TM$/i.test(token)) {
    const model = tmSheetKey(desc);
    if (model) return model;
  }
  // "SNL 520" / "Block SNL 520" → SNL520 (il numero è staccato in distinta)
  const re = new RegExp(
    `(?:^|[^A-Za-z0-9])(${escapeRe(token)}[A-Za-z0-9\\-]*)(?:\\s+(\\d+))?`,
    "gi"
  );
  for (const m of desc.matchAll(re)) {
    const word = m[1] || "";
    if (!tokenAccepted(token, word)) continue;
    const size = m[2] || "";
    return `${word}${size}`.toUpperCase();
  }
  return token.toUpperCase();
}

/** «Sviluppo tappeto TN003377» ripete «Belt development TN003377». */
function dropRepeatedBeltItalian(text: string): string {
  return text
    .replace(/\s*(?:\/\s*)?Sviluppo tappeto(?:\s+[A-Z0-9][A-Z0-9-]*)?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function bomDescription(row: BomRow): string {
  const en = (row.descriptionEN ?? "").replace(/\s+/g, " ").trim();
  const it = (row.descriptionIT ?? "").replace(/\s+/g, " ").trim();
  if (/\b(belt|tappeto)\b/i.test(`${en} ${it}`)) return dropRepeatedBeltItalian(en || it);
  return [en, it].filter(Boolean).join(" ");
}

/** UCF/UCFL nel testo di un carter/protezione non è il pezzo UCF. */
function isUcfAccessoryMention(desc: string, token: string): boolean {
  if (!/^UCF/i.test(token)) return false;
  return /carter|safety\s*guard|guardia|protezione|coperchio|cover\b/i.test(desc);
}

function matchIndex(
  desc: string,
  indices: SpareIndexRow[],
  partNumber = ""
): { row: SpareIndexRow; token: string; family: string } | null {
  let best: {
    row: SpareIndexRow;
    token: string;
    family: string;
    len: number;
    specificity: number;
  } | null = null;
  const pn = partNumber.trim().toUpperCase();
  for (const row of indices) {
    const tokens = indexTokens(row.indice);
    for (const token of tokens) {
      const onCode = pn.length > 0 && pn === token.toUpperCase();
      // Indice-sigla (es. RN): vale per i codici RN0010, RN0006… anche se la descrizione non lo nomina.
      const onPrefix = !onCode && /^[A-Z]{2,4}$/i.test(token) && new RegExp(`^${token}\\d`, "i").test(pn);
      const inDesc = tokenInDescription(desc, token);
      if (!onCode && !onPrefix && !inDesc) continue;
      if (!onCode && isUcfAccessoryMention(desc, token)) continue;
      if (
        /chain\s*coupling|giunto/i.test(desc) &&
        /^(CHAIN|TRASPORT|CONVEYING)$/i.test(token)
      ) {
        continue;
      }
      const specificity = (onCode ? 10000 : onPrefix ? 5000 : 0) + token.length * 100 - tokens.length;
      if (!best || specificity > best.specificity) {
        best = {
          row,
          token,
          family: inDesc ? familyToken(desc, token) : "",
          len: token.length,
          specificity,
        };
      }
    }
  }
  return best
    ? { row: best.row, token: best.token, family: best.family }
    : null;
}

function buildOfferDescription(
  indexRow: SpareIndexRow,
  family: string,
  fallback: string
): string {
  const tpl = indexRow.strutturaDescrizione.trim();
  const model = family || "";
  if (tpl) {
    if (/\{(modello|resto|model)\}/i.test(tpl)) {
      // "Chain CHAIN" non dice nulla: tieni il testo della scheda, per esempio Chain 2-1/2"D L=3,4925.
      if (!model || /^(CHAIN|TRASPORT|CONVEYING|CATENA)$/i.test(model)) return fallback;
      return tpl
        .replace(/\{(modello|resto|model)\}/gi, model)
        .replace(/\s+/g, " ")
        .trim();
    }
    // Istruzione tipo "UCFL più numero" / `"Support" più nome … ad es "Support TM140CLC"`
    if (/più\s+(numero|nome)/i.test(tpl)) {
      const quoted = [...tpl.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      const example = quoted.find((q) => /\d/.test(q));
      if (example && model) {
        const prefix = example.replace(/[A-Z0-9]+$/i, "").trim();
        return prefix && !model.toUpperCase().startsWith(prefix.toUpperCase())
          ? `${prefix} ${model}`.replace(/\s+/g, " ").trim()
          : model;
      }
      const prefix = tpl
        .replace(/più\s+(numero|nome).*$/i, "")
        .replace(/["']/g, "")
        .trim();
      if (model && prefix && model.toUpperCase().startsWith(prefix.toUpperCase())) {
        return model;
      }
      if (model && prefix) return `${prefix} ${model}`.replace(/\s+/g, " ").trim();
      return model || prefix || fallback;
    }
    if (model && !tpl.toUpperCase().includes(model.toUpperCase())) {
      return `${tpl} ${model}`.trim();
    }
    return tpl;
  }
  if (isComposto(indexRow.gestione)) {
    return [indexRow.descrizioneOfferta, model].filter(Boolean).join(" ");
  }
  return fallback;
}

function parentBomCode(code: string): string | undefined {
  const m = code.match(/^(.*)[-.][A-Z]$/i);
  return m ? m[1] : undefined;
}

function preferAssemblyCode(candidates: string[]): string | undefined {
  if (!candidates.length) return undefined;
  const tmKit = candidates.find((c) => /^C\d+-S$/i.test(c));
  if (tmKit) return tmKit;
  const tkBolts = candidates.find(
    (c) => /^(TKK-SUP-|TK-SUP-)/i.test(c) && /[-.]S$/i.test(c)
  );
  if (tkBolts) return tkBolts;
  const sup = candidates.find((c) =>
    /^(SUP-|KIT-|TKK-SUP-|TK-SUP-)/i.test(c)
  );
  if (sup) return sup;
  const notSuffix = candidates.find((c) => !/[-.][A-Z]$/i.test(c));
  return notSuffix || candidates[0];
}

function resolveSellable(
  pns: string[],
  family: string,
  map: SpareCodeMap,
  catalog: SpareCatalog,
  composto: boolean
): { code: string; bomCode?: string; mapped: boolean } {
  const bomCodes = pns.map((p) => p.trim()).filter(Boolean);
  const primary = bomCodes[0] || "";

  if (!composto) {
    const e = catalogLookup(map, primary.toUpperCase());
    if (e?.sellableCode && e.sellableCode.toUpperCase() !== primary.toUpperCase()) {
      return { code: e.sellableCode, bomCode: primary, mapped: true };
    }
    if (e?.sellableCode) return { code: e.sellableCode, mapped: true };
    const byFamily = catalogLookup(catalog.assemblyByKey, normKey(family));
    if (byFamily?.code) {
      return { code: byFamily.code, bomCode: primary, mapped: true };
    }
    return { code: primary, mapped: false };
  }

  const fromBom = bomCodes
    .map((c) => catalogLookup(catalog.assemblyByBom, c.toUpperCase())?.code)
    .filter((c): c is string => Boolean(c));
  const fromKey = catalogLookup(catalog.assemblyByKey, normKey(family))?.code;
  const fromMap: string[] = [];
  for (const c of bomCodes) {
    const e = catalogLookup(map, c.toUpperCase());
    if (e?.sellableCode) fromMap.push(e.sellableCode);
    const parent = parentBomCode(c);
    if (parent) {
      const pe = catalogLookup(map, parent.toUpperCase());
      if (pe?.sellableCode) fromMap.push(pe.sellableCode);
      const pa = catalogLookup(catalog.assemblyByBom, parent.toUpperCase())?.code;
      if (pa) fromBom.push(pa);
    }
  }

  const picked = preferAssemblyCode(
    [...fromBom, ...(fromKey ? [fromKey] : []), ...fromMap]
  );
  if (picked && picked.toUpperCase() !== primary.toUpperCase()) {
    return { code: picked, bomCode: primary, mapped: true };
  }
  if (picked) return { code: picked, mapped: true };
  return { code: primary, mapped: false };
}

/** Kit settori a prezzo 0 nel listino YPRI: il prezzo è la somma dei componenti del kit. */
function prezzoKitSeZero(line: ProposalLine, customerCode?: string): ProposalLine {
  if (!/^KIT-SET-/i.test(line.code) || (line.unitPrice ?? 0) > 0) return line;
  const unitPrice = prezzoKit(line.code, customerCode);
  if (unitPrice === null) return line;
  const sconto = line.discountPct ?? 0;
  return {
    ...line,
    unitPrice,
    salePrice: Math.round(unitPrice * (1 - sconto / 100) * 100) / 100,
    notes: [line.notes, "prezzo = somma componenti del kit"].filter(Boolean).join(" · "),
  };
}

/** CU1047: confronto senza maiuscole né spazi/punteggiatura. */
function isCu1047(code: string): boolean {
  return normKey(code) === "CU1047";
}

function splitBearingCodes(bearing: CatalogBearing): CatalogBearing[] {
  const codes = bearing.code
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (codes.length <= 1) return [bearing];
  const descs = bearing.description
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return codes.map((code, i) => ({
    code,
    description: descs.length === codes.length ? descs[i] || code : descs[0] || code,
    qty: bearing.qty,
  }));
}

/** CUS-22217K → 22217, così si riconosce "22217 EK" in distinta. */
function bearingModel(code: string): string {
  const nums = code.toUpperCase().match(/\d{4,}/g) ?? [];
  return nums.sort((a, b) => b.length - a.length)[0] ?? "";
}

function bomRowBlob(row: BomRow): string {
  return [row.partNumber, row.descriptionEN, row.descriptionIT, row.detail]
    .filter((v) => v !== undefined && v !== null && String(v).trim())
    .join(" ");
}

/**
 * CU1047 in listino ha due cuscinetti CUS nella stessa cella.
 * Tiene solo quello il cui modello (o codice) compare nella distinta della commessa.
 */
function pickCu1047Bearing(bearings: CatalogBearing[], bom: BomRow[]): CatalogBearing | null {
  const options: CatalogBearing[] = [];
  const seen = new Set<string>();
  for (const bearing of bearings) {
    for (const part of splitBearingCodes(bearing)) {
      if (!/^CUS-/i.test(part.code)) continue;
      const key = normKey(part.code);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      options.push(part);
    }
  }
  if (!options.length) return null;
  if (options.length === 1) return options[0];

  let best: { bearing: CatalogBearing; score: number } | null = null;
  let tie = false;
  for (const bearing of options) {
    const code = normKey(bearing.code);
    const model = bearingModel(bearing.code);
    const modelRe = model ? new RegExp(`(^|[^0-9])${model}([^0-9]|$)`) : null;
    let score = 0;
    for (const row of bom) {
      const text = bomRowBlob(row);
      if (!text) continue;
      const hint = row.source === "hint";
      const blob = normKey(text);
      if (code && blob.includes(code)) {
        score = Math.max(score, hint ? 50 : 100);
        continue;
      }
      if (!modelRe || !modelRe.test(text)) continue;
      const bearingRow = /cuscinett|\bbearing\b/i.test(text);
      score = Math.max(score, hint ? 40 : bearingRow ? 80 : 60);
    }
    if (score <= 0) continue;
    if (!best || score > best.score) {
      best = { bearing, score };
      tie = false;
    } else if (score === best.score && normKey(bearing.code) !== normKey(best.bearing.code)) {
      tie = true;
    }
  }
  if (!best || tie) return null;
  return best.bearing;
}

function cu1047Options(bearings: CatalogBearing[]): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  for (const bearing of bearings) {
    for (const part of splitBearingCodes(bearing)) {
      if (!/^CUS-/i.test(part.code)) continue;
      const key = normKey(part.code);
      if (seen.has(key)) continue;
      seen.add(key);
      codes.push(part.code.replace(/\s+/g, " ").trim());
    }
  }
  return codes;
}

function bearingsFor(
  pns: string[],
  family: string,
  sellable: string,
  catalog: SpareCatalog
): CatalogBearing[] {
  for (const c of pns) {
    const b = catalogLookup(catalog.bearingsByBom, c.toUpperCase());
    if (b?.length) return b;
    const parent = parentBomCode(c);
    if (parent) {
      const pb = catalogLookup(catalog.bearingsByBom, parent.toUpperCase());
      if (pb?.length) return pb;
    }
  }
  const bySell = catalogLookup(catalog.bearingsBySellable, sellable.toUpperCase());
  if (bySell?.length) return bySell;
  const byKey = catalogLookup(catalog.bearingsByKey, normKey(family));
  if (byKey?.length) return byKey;
  return [];
}

function toLine(opts: {
  code: string;
  bomCode?: string;
  mapped?: boolean;
  description: string;
  installed: number;
  notes?: string;
  um?: string;
  highlightGroup?: ProposalLine["highlightGroup"];
  noStorage?: boolean;
}): ProposalLine {
  return {
    code: opts.code,
    bomCode: opts.bomCode,
    mapped: opts.mapped,
    descriptionEN: opts.description,
    installedQty: opts.installed,
    recommendedQty: opts.noStorage ? null : recommendedFromInstalled(opts.installed),
    um: opts.um || "NR",
    category: "spare",
    notes: opts.notes,
    highlightGroup: opts.highlightGroup,
  };
}

interface Hit {
  pn: string;
  qty: number;
  desc: string;
  indexRow: SpareIndexRow;
  family: string;
  um?: string;
}

function uniqueHits(
  rows: BomRow[],
  indices: SpareIndexRow[],
  opts: { skipSigla?: boolean } = {}
): Hit[] {
  const acc = new Map<string, Hit>();
  for (const row of rows) {
    const pn = (row.partNumber ?? "").trim();
    if (!pn) continue;
    const skipSigla =
      opts.skipSigla || row.source === "config" || row.source === "scheda";
    if (!skipSigla && !isSparePartCode(pn)) continue;
    const desc = bomDescription(row);
    const m = matchIndex(desc, indices, pn);
    if (!m) continue;
    const qty = parseNum(row.qty) ?? 0;
    const prev = acc.get(pn);
    if (prev) {
      prev.qty += qty;
      continue;
    }
    acc.set(pn, {
      pn,
      qty,
      desc,
      indexRow: m.row,
      family: m.family,
      um: row.um,
    });
  }
  return [...acc.values()];
}

function compostoGroupKey(h: Hit): string {
  // TM100CLC resta distinto da TM140PCLC; SPAZZOLA/SPAZOZZA si accorpano tutti
  if (!/\d/.test(h.family)) return h.indexRow.id;
  return h.family;
}

function groupHits(hits: Hit[]): Hit[][] {
  const groups = new Map<string, Hit[]>();
  for (const h of hits) {
    const key = isComposto(h.indexRow.gestione)
      ? `${h.indexRow.id}::${compostoGroupKey(h)}`
      : `${h.indexRow.id}::u::${h.pn}`;
    const g = groups.get(key);
    if (g) g.push(h);
    else groups.set(key, [h]);
  }
  return [...groups.values()];
}

function linesFromGroup(
  group: Hit[],
  map: SpareCodeMap,
  catalog: SpareCatalog,
  bom: BomRow[]
): { lines: ProposalLine[]; warnings: string[] } {
  const warnings: string[] = [];
  const indexRow = group[0].indexRow;
  const family = group[0].family;
  const pns = group.map((h) => h.pn);
  const parent = group.find((h) => !/[-.][A-Z]$/i.test(h.pn));
  const installed = parent
    ? parent.qty
    : Math.max(...group.map((h) => h.qty), 0);
  const fallbackDesc = isComposto(indexRow.gestione)
    ? group.map((h) => h.desc).join(" / ")
    : group[0].desc;
  const description = buildOfferDescription(indexRow, family, fallbackDesc);

  const useList = useSpareList(indexRow);
  let code = group[0].pn;
  let bomCode: string | undefined;
  let mapped: boolean | undefined;

  // Ugello e portella hanno già il codice vendita: il listino non li contiene.
  if (/^(UGELLO-|PEX-EXGO-)/i.test(code)) {
    mapped = true;
  } else if (useList) {
    const resolved = resolveSellable(
      pns,
      family,
      map,
      catalog,
      isComposto(indexRow.gestione)
    );
    code = resolved.code;
    bomCode = resolved.bomCode;
    mapped = resolved.mapped;
    if (!mapped) {
      warnings.push(
        `Codice listino non trovato per ${pns.join(", ")} (${indexRow.indice}): tenuto il codice distinta.`
      );
    }
  }

  // Kit settori: la distinta conta i settori singoli, il kit ne contiene perKit (es. 16 → 4 kit).
  let qtyInstalled = installed;
  if (/^KIT-/i.test(code)) {
    const perKit = pns
      .map((pn) => catalogLookup(catalog.assemblyByBom, pn.toUpperCase())?.perKit)
      .find((n): n is number => typeof n === "number" && n > 0);
    if (perKit && installed > 0) {
      qtyInstalled = Math.ceil(installed / perKit);
      if (installed % perKit !== 0) {
        warnings.push(
          `${code}: in distinta ${installed} settori, non multiplo dei ${perKit} del kit: ${qtyInstalled} kit.`
        );
      }
    }
  }

  const lines: ProposalLine[] = [
    toLine({
      code,
      bomCode,
      mapped,
      description,
      installed: qtyInstalled,
      notes: indexRow.indice,
      um: group.find((h) => h.um)?.um,
    }),
  ];

  if (hasCuscinetti(indexRow.gestione) && useList) {
    const fromList = bearingsFor(pns, family, code, catalog);
    const cu1047 = group.some((h) => isCu1047(h.pn) || isCu1047(h.desc)) || isCu1047(code);
    const chosen = cu1047 ? pickCu1047Bearing(fromList, bom) : null;
    const brgs = cu1047 ? (chosen ? [chosen] : []) : fromList;
    if (!fromList.length) {
      warnings.push(
        `Gruppo cuscinetti non trovato nel listino per ${code} (${family}).`
      );
    } else if (cu1047 && !chosen) {
      const options = cu1047Options(fromList);
      warnings.push(
        options.length
          ? `CU1047: in distinta non risulta quale cuscinetto tenere tra ${options.join(", ")}.`
          : `CU1047: in distinta non risulta il cuscinetto da mettere sotto il supporto.`
      );
    } else if (brgs.length) {
      lines[0].highlightGroup = "cuscinetti";
    }
    for (const b of brgs) {
      if (normKey(b.code) === normKey(lines[0].code)) continue;
      const bQty = (b.qty || 1) * (installed || 1);
      lines.push(
        toLine({
          code: b.code,
          mapped: true,
          description: b.description,
          installed: bQty,
          notes: `cuscinetti ${code}`,
          highlightGroup: "cuscinetti",
        })
      );
    }
  }

  return { lines, warnings };
}

/**
 * Offerta ricambi:
 *  - item ordine dopo AFTER SALES → distinta
 *  - filtro 1: part number che inizia con una sigla (tab Sigle spare parts)
 *  - filtro 2: descrizione che contiene un indice, oppure part number uguale all'indice
 *  - codici univoci; listino se Spare Parts List = SI, altrimenti codice distinta
 *  - Composto: accorpa le istanze (es. body/ringer TM100CLC → descrizione da struttura)
 *  - + gruppo cuscinetti: sotto l'assieme, cuscinetti gialli della scheda listino
 *  - poi motori (ML, solo codice MR…) e sensori (SL)
 */
/** Lunghezza di sviluppo del tappeto per disegno TP: chiave = nome file in maiuscolo senza estensione. */
interface BeltLength {
  name: string;
  code: string;
  length: string;
}

/** «Sviluppo / Development: 31 m» nella scheda tappeto TP-…; il numero resta com'è scritto (31, 31,5). */
export function beltLengthFromText(text: string): string | null {
  const m = text.match(/(?:sviluppo|development)[^:\n]*:\s*(\d+(?:[.,]\d+)?)\s*m(?![a-z])/i);
  return m ? m[1] : null;
}

async function readBeltLengths(tpDocs: DocumentoFile[]): Promise<BeltLength[]> {
  const out: BeltLength[] = [];
  for (const doc of tpDocs) {
    if (!/\.pdf$/i.test(doc.name)) continue;
    try {
      const length = beltLengthFromText(await extractPdfText(resolveDocumento(doc.path)));
      if (length) {
        out.push({ name: doc.name.replace(/\.[^.]+$/, "").toUpperCase(), code: (doc.code ?? "").toUpperCase(), length });
      }
    } catch {
      // Disegno illeggibile: la riga tappeto resta senza lunghezza (avviso sotto).
    }
  }
  return out;
}

/**
 * Tappeti: in fondo alla descrizione la lunghezza di sviluppo del disegno TP- della stessa commessa,
 * "L=31" senza unità. La riga tappeto ha come codice il numero del disegno (TP-VR-0006-TN003377).
 */
function applyBeltLengths(machine: MachineSection, lengths: BeltLength[]): void {
  const base = machine.itemCode.toUpperCase();
  const ofMachine = lengths.filter((l) => l.code === base);
  for (const line of machine.spares) {
    // Solo la riga del tappeto (codice TP-… o «Belt development»), non i rulli guida tappeto.
    const isBelt =
      /^TP-/i.test(line.code) ||
      /belt\s+development|sviluppo\s+tappeto/i.test(`${line.descriptionEN ?? ""} ${line.descriptionIT ?? ""}`);
    if (!isBelt) continue;
    const code = line.code.toUpperCase();
    const match =
      ofMachine.find((l) => l.name === code) ??
      ofMachine.find((l) => code.startsWith("TP-") && l.name.startsWith(code)) ??
      (ofMachine.length === 1 ? ofMachine[0] : undefined);
    if (!match) {
      if (/^TP-/i.test(line.code)) {
        machine.warnings.push(`Tappeto ${line.code}: disegno TP- non trovato in archivio, lunghezza non indicata.`);
      }
      continue;
    }
    const suffix = `L=${match.length}`;
    for (const key of ["descriptionEN", "descriptionIT"] as const) {
      const text = line[key];
      if (text && !/\bL\s*=\s*\d/i.test(text)) line[key] = `${text} ${suffix}`;
    }
    if (!line.descriptionEN && !line.descriptionIT) line.descriptionEN = suffix;
  }
}

function fmt(value: number): string {
  return value.toLocaleString("it-IT", { maximumFractionDigits: 3 });
}

function setInstalled(line: ProposalLine, qty: number): void {
  line.installedQty = qty;
  if (line.recommendedQty !== null) line.recommendedQty = recommendedFromInstalled(qty);
}

/** 10% della metratura, arrotondato per eccesso a un numero intero di maglie. */
function chainStorage(installed: number, um: string, pitchMm: number): { qty: number; links: number } {
  const mm = /^mm$/i.test(um) ? installed : installed * 1000;
  const links = Math.max(1, Math.ceil((mm * 0.1) / pitchMm - 1e-9));
  const stock = links * pitchMm;
  return { qty: /^mm$/i.test(um) ? stock : Math.round(stock) / 1000, links };
}

/**
 * Catene in metri/millimetri: metratura dal "chain ring" del disegno della commessa,
 * scorta al passo maglia. Pale e scraper del disegno entrano con la quantità del disegno.
 */
function isScraperItem(code: string, description: string): boolean {
  return /^CT0003$/i.test(code) || /\b(scraper|scrap|pal[ae]|paddle)\b/i.test(`${code} ${description}`);
}

function lineBlob(line: ProposalLine): string {
  return `${line.code} ${line.descriptionEN ?? ""} ${line.descriptionIT ?? ""} ${line.notes ?? ""}`;
}

function isScraperLine(line: ProposalLine): boolean {
  return isScraperItem(line.code, lineBlob(line));
}

function appendAssembly(description: string, assembly: string): string {
  const desc = description.replace(/\s+/g, " ").trim();
  const escaped = assembly.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`[-–]\\s*${escaped}\\s*$`, "i").test(desc)) return desc;
  return `${desc} - ${assembly}`;
}

/** Chain assembly code della riga: disegno TK oppure CT della TKK. */
function chainAssembly(line: ProposalLine): { kind: "tk" | "tkk"; code: string } | null {
  const candidates = [line.bomCode, line.code].map((code) => (code ?? "").trim()).filter(Boolean);
  for (const code of candidates) {
    if (chainAssemblyKind(code) === "tk") return { kind: "tk", code };
  }
  for (const code of candidates) {
    if (chainAssemblyKind(code) === "tkk") return { kind: "tkk", code: code.toUpperCase() };
  }
  return null;
}

/**
 * Codice e descrizione della catena di trasporto. La quantità non si tocca.
 * TKK: codice = chain assembly code (CT2013). TK: codice TK del calcolo costo catene.
 * Descrizione: modello già calcolato, trattino, chain assembly code.
 */
function applyChainCodes(
  spares: ProposalLine[],
  rows: ChainCostRow[],
  warnings: string[],
  hasCostFile: boolean
): void {
  for (const line of spares) {
    if (!isChainLine(line)) continue;
    const assembly = chainAssembly(line);
    if (!assembly) continue;
    const description = line.descriptionEN || line.descriptionIT || "";
    if (assembly.kind === "tkk") {
      line.code = assembly.code;
      line.bomCode = assembly.code;
      line.mapped = true;
      line.descriptionEN = appendAssembly(description, assembly.code);
      continue;
    }
    line.bomCode = assembly.code;
    const tkCode = tkCodeForDrawing(rows, assembly.code);
    if (tkCode) {
      line.code = tkCode;
      line.mapped = true;
    } else {
      line.code = assembly.code;
      line.mapped = false;
      warnings.push(
        hasCostFile
          ? `Catena TK ${assembly.code}: nel calcolo costo catene non c'è un codice che inizia con TK.`
          : `Catena TK ${assembly.code}: manca il file calcolo costo catene.`
      );
    }
    line.descriptionEN = appendAssembly(description, assembly.code);
  }
}

/** Dopo la riscrittura delle descrizioni, il trattino col chain assembly code resta. */
function keepChainAssemblySuffix(spares: ProposalLine[]): void {
  for (const line of spares) {
    if (!isChainLine(line)) continue;
    const assembly = chainAssembly(line);
    if (!assembly) continue;
    const description = line.descriptionEN || line.descriptionIT || "";
    line.descriptionEN = appendAssembly(description, assembly.code);
  }
}

/** Catena di trasporto della commessa, non il giunto a catena. */
function isChainLine(line: ProposalLine): boolean {
  if (isScraperLine(line)) return false;
  const text = lineBlob(line);
  if (/coupling|giunto/i.test(text)) return false;
  return /\b(chain|catena)\b/i.test(text);
}

/** 2-1/2D → 2-1/2"D. La lunghezza in metri non entra in descrizione. */
function transmissionInches(key: string): string {
  const m = key.match(/^(.*?)([SD])$/);
  return m ? `${m[1]}"${m[2]}` : key;
}

/**
 * Catena di trasmissione: codice della pagina Catena di Trasmissione.
 * Descrizione: Transmission Chain più il passo, senza il codice.
 * Sotto, la maglia di giunzione dello stesso passo.
 */
function applyTransmissionChains(
  spares: ProposalLine[],
  catalog: SpareCatalog,
  warnings: string[]
): void {
  const source = spares.filter((line) => line.notes !== "maglia di giunzione");
  const out: ProposalLine[] = [];
  for (const line of source) {
    const blob = lineBlob(line);
    const coupling = /coupling|giunto/i.test(blob) && !/maglia\s+giunzione/i.test(blob);
    const key = coupling ? null : transmissionChainKey(line.code) || transmissionChainKey(blob);
    const part = key ? catalog.transmissionChains.get(key) : undefined;
    const chain = /\b(chain|catena)\b/i.test(blob) || /^CATENA-/i.test(line.code);
    if (!key || !chain || !part?.code) {
      out.push(line);
      if (key && chain && !part?.code) {
        const msg = `Catena di trasmissione ${transmissionInches(key)}: nella pagina Catena di Trasmissione non c'è questo passo.`;
        if (!warnings.includes(msg)) warnings.push(msg);
      }
      continue;
    }
    line.code = part.code;
    line.bomCode = part.code;
    line.mapped = true;
    line.descriptionEN = `Transmission Chain ${transmissionInches(key)}`;
    out.push(line);
    if (!part.linkCode) continue;
    const count = /^(m|mt|mm)$/i.test((line.um ?? "").trim())
      ? 1
      : Math.max(1, line.installedQty || 1);
    out.push(
      toLine({
        code: part.linkCode,
        mapped: true,
        description: part.linkDescription || part.linkCode,
        installed: count,
        um: "NR",
        notes: "maglia di giunzione",
      })
    );
  }
  spares.splice(0, spares.length, ...out);
}

/**
 * Lo scraper della commessa finisce subito sotto la sua catena.
 * Stesso compound, oppure il codice catena nelle note; altrimenti la catena
 * di trasporto di questa distinta. Non duplica la riga.
 */
function placeScrapersUnderChain(spares: ProposalLine[]): ProposalLine[] {
  if (!spares.some(isScraperLine) || !spares.some(isChainLine)) return spares;
  const scrapers: ProposalLine[] = [];
  const rest: ProposalLine[] = [];
  for (const line of spares) {
    if (isScraperLine(line)) scrapers.push(line);
    else rest.push(line);
  }
  const chainIndexes = rest.map((line, i) => (isChainLine(line) ? i : -1)).filter((i) => i >= 0);
  const targetFor = (scraper: ProposalLine): number => {
    if (scraper.compoundHue !== undefined) {
      const byHue = chainIndexes.find((i) => rest[i].compoundHue === scraper.compoundHue);
      if (byHue !== undefined) return byHue;
    }
    const note = lineBlob(scraper).toUpperCase();
    const byCode = chainIndexes.find((i) => {
      const code = rest[i].code.toUpperCase();
      return code.length >= 3 && note.includes(code);
    });
    if (byCode !== undefined) return byCode;
    const transport = chainIndexes.filter((i) => /^(m|mt|mm)$/i.test((rest[i].um ?? "").trim()));
    return (transport.length ? transport : chainIndexes)[0];
  };
  const grouped = new Map<number, ProposalLine[]>();
  for (const scraper of scrapers) {
    const idx = targetFor(scraper);
    const list = grouped.get(idx) ?? [];
    list.push(scraper);
    grouped.set(idx, list);
  }
  const out: ProposalLine[] = [];
  rest.forEach((line, i) => {
    out.push(line);
    const extra = grouped.get(i);
    if (extra) out.push(...extra);
  });
  return out;
}

function applyDrawings(
  spares: ProposalLine[],
  warnings: string[],
  infos: DrawingInfo[],
  allowScrapers = true
): void {
  for (const info of infos) if (info.warning) warnings.push(`${info.file}: ${info.warning}`);

  const chainLines = spares.filter(
    (l) =>
      /chain|catena/i.test(`${l.descriptionEN ?? ""} ${l.descriptionIT ?? ""} ${l.notes ?? ""}`) &&
      /^(m|mt|mm)$/i.test((l.um ?? "").trim())
  );
  const ring = infos.find((i) => i.chainRing);
  if (chainLines.length && ring?.chainRing) {
    for (const line of chainLines) {
      const before = line.installedQty;
      const qty = /^mm$/i.test(line.um ?? "") ? ring.chainRing.meters * 1000 : ring.chainRing.meters;
      setInstalled(line, qty);
      warnings.push(
        `Catena ${line.code}: quantità installata dal disegno ${ring.file} (${ring.chainRing.text} = ${fmt(ring.chainRing.meters)} m), in distinta ${fmt(before)} ${line.um}.`
      );
    }
  } else if (chainLines.length && infos.length) {
    warnings.push(
      `Voce "chain ring" non trovata nel disegno (${infos.map((i) => i.file).join(", ")}): tenuta la metratura della distinta.`
    );
  }

  const drawingPitch = infos.find((i) => i.pitchMm);
  for (const line of chainLines) {
    const typePitch = Number(
      `${line.descriptionEN ?? ""} ${line.descriptionIT ?? ""}`.match(/\b(\d{3})\d{2}\s*MN\b/i)?.[1] ?? 0
    );
    const pitch = drawingPitch?.pitchMm ?? typePitch;
    if (!pitch) {
      warnings.push(`Catena ${line.code}: passo maglia non trovato, scorta al 10% arrotondata al metro.`);
      continue;
    }
    const stock = chainStorage(line.installedQty, line.um ?? "MT", pitch);
    line.recommendedQty = stock.qty;
    const from = drawingPitch ? `dal disegno ${drawingPitch.file}` : "dal tipo catena, non quotato nel disegno";
    warnings.push(
      `Catena ${line.code}: scorta ${fmt(stock.qty)} ${line.um} = 10% arrotondato a ${stock.links} maglie da ${fmt(pitch)} mm (passo ${from}).`
    );
  }

  const seen = new Set<string>();
  for (const info of infos) {
    for (const extra of info.extras) {
      const key = (extra.code || extra.description).toUpperCase();
      if (seen.has(key)) continue;
      if (!allowScrapers && isScraperItem(extra.code ?? "", extra.description)) continue;
      seen.add(key);
      const code = extra.code?.toUpperCase();
      const existing = code
        ? spares.find((l) => l.code.toUpperCase() === code || l.bomCode?.toUpperCase() === code)
        : undefined;
      if (existing) {
        if (existing.installedQty !== extra.qty) {
          warnings.push(
            `${existing.code}: quantità installata dal disegno ${info.file} (${fmt(extra.qty)}), in distinta ${fmt(existing.installedQty)}.`
          );
        }
        setInstalled(existing, extra.qty);
        continue;
      }
      spares.push(
        toLine({
          code: extra.code || "-",
          description: extra.description,
          installed: extra.qty,
          notes: "DISEGNO",
        })
      );
    }
  }
}

export async function buildSparePartsOffer(
  opts: BuildOfferOptions = {}
): Promise<Offer> {
  await prepareApp();
  const docs = await listDocumentiClassificati();
  if (!opts.orderPath) {
    throw new Error("Seleziona un'offerta prima di generarla.");
  }
  const pdfDoc = docs.find((d) => d.kind === "ordine" && (d.path === opts.orderPath || d.name === opts.orderPath));
  const splDoc =
    docs.find((d) => d.kind === "spare-part-list") ??
    docs.find((d) => d.kind === "listino" && /spare\s*parts?\s*list/i.test(d.name)) ??
    docs.find((d) => /spare\s*parts?\s*list/i.test(d.name)) ??
    docs.find((d) => d.kind === "listino");
  const chainDoc = docs.find((d) => d.kind === "calcolo-catena");
  let chainRows: ChainCostRow[] = [];
  if (chainDoc) {
    try {
      chainRows = readChainCostRows(resolveDocumento(chainDoc.path));
    } catch {
      chainRows = [];
    }
  }

  if (!pdfDoc) {
    throw new Error("Offerta non trovata. Selezionala di nuovo dall'elenco.");
  }

  const { liste } = await readArchivio();
  const listeOrdine = liste.filter((file) => file.ordini.includes(pdfDoc.name));
  const mlDocs = listeOrdine.filter((file) => file.kind === "lista-motori");
  const slDocs = listeOrdine.filter((file) => file.kind === "lista-sensori");
  const offerWarnings: string[] = [];
  if (!mlDocs.length) offerWarnings.push("Nessuna lista motori associata a questa offerta: carica il file ML nell'Archivio.");
  if (!slDocs.length) offerWarnings.push("Nessuna lista sensori associata a questa offerta: carica il file SL nell'Archivio.");

  const order = await parseOrderPdf(resolveDocumento(pdfDoc.path));
  const bomFiles = mapBomFiles(docs);
  const orderCodes = order.includedItems.map((item) => item.code.toUpperCase());
  if (!orderCodes.length) {
    throw new Error(`Nell'offerta ${pdfDoc.name} non ho trovato item dopo AFTER SALES.`);
  }
  const found = orderCodes.filter((code) => bomFiles.has(code));
  if (!found.length) {
    throw new Error(
      `Nessuna distinta caricata per gli item dell'offerta (${orderCodes.join(", ")}). Caricale nell'Archivio.`
    );
  }

  let allowed = new Set(found);
  if (opts.restrictPaths && opts.restrictPaths.length > 0) {
    const byName = new Map(docs.map((d) => [d.name, d]));
    const picked = opts.restrictPaths
      .map((name) => (byName.get(name)?.code || jobCode(name) || "").toUpperCase())
      .filter((code) => allowed.has(code));
    if (picked.length) allowed = new Set(picked);
  }

  const indices = listIndici().filter((r) => r.indice.trim());
  if (!indices.length) {
    throw new Error("Tabella Regole vuota: aggiungi almeno un indice.");
  }

  const spareMap: SpareCodeMap = splDoc
    ? getSpareCodeMap(resolveDocumento(splDoc.path))
    : new Map();
  const catalog: SpareCatalog = splDoc
    ? await getSpareCatalog(resolveDocumento(splDoc.path))
    : {
        assemblyByKey: new Map(),
        assemblyByBom: new Map(),
        bearingsByKey: new Map(),
        bearingsByBom: new Map(),
        bearingsBySellable: new Map(),
        transmissionChains: new Map(),
      };

  const motorsByBase: Map<string, ProposalLine[]> = groupByJobBase(
    (
      await Promise.all(mlDocs.map((file) => parseMotorList(resolveDocumento(file.path))))
    ).flat()
  );
  const sensorsByBase: Map<string, ProposalLine[]> = groupByJobBase(
    (
      await Promise.all(slDocs.map((file) => parseSensorList(resolveDocumento(file.path))))
    ).flat()
  );

  // "TP" nel nome = scheda tappeto, non una catena
  const drawingDocs = docs.filter(
    (d) =>
      d.kind === "disegno" &&
      d.code &&
      allowed.has(d.code.toUpperCase()) &&
      !/(^|[^a-z])tp([^a-z]|$)/i.test(d.name)
  );
  const drawings = await readDrawings(
    drawingDocs.map((d) => ({ name: d.name, full: resolveDocumento(d.path) }))
  );

  const beltLengths = await readBeltLengths(
    docs.filter(
      (d) => d.kind === "disegno" && /^TP-/i.test(d.name) && d.code && allowed.has(d.code.toUpperCase())
    )
  );

  const machines: MachineSection[] = [];

  for (const item of order.includedItems) {
    const base = item.code.toUpperCase();
    if (!allowed.has(base)) continue;
    const bomFile = bomFiles.get(base);
    if (!bomFile) continue;

    const parsed = parseBomForOffer(resolveDocumento(bomFile), bomFile);
    const hits = uniqueHits(parsed.bom, indices, {
      skipSigla: parsed.format === "config",
    });
    const groups = groupHits(hits);
    const spares: ProposalLine[] = [];
    const warnings = [...parsed.warnings];
    let compoundHue = 0;
    let supportHue = 0;

    for (const g of groups) {
      const res = linesFromGroup(g, spareMap, catalog, parsed.bom);
      const isSupport = res.lines.some((l) => l.highlightGroup === "cuscinetti");
      const grouped = isComposto(g[0].indexRow.gestione) || isSupport;
      if (grouped) {
        const hue = isSupport ? supportHue : compoundHue;
        for (const l of res.lines) l.compoundHue = hue;
        if (isSupport) supportHue += 1;
        else compoundHue += 1;
      }
      spares.push(...res.lines);
      warnings.push(...res.warnings);
    }

    const doubleChain = parsed.bom.some((row) => /^CT\d+/i.test(String(row.partNumber ?? "")));
    applyDrawings(
      spares,
      warnings,
      drawingDocs
        .filter((d) => d.code?.toUpperCase() === base)
        .map((d) => drawings.get(d.name))
        .filter((info): info is DrawingInfo => Boolean(info)),
      parsed.format !== "config" || doubleChain
    );
    const orderedSpares = placeScrapersUnderChain(spares);
    applyChainCodes(orderedSpares, chainRows, warnings, Boolean(chainDoc));
    applyTransmissionChains(orderedSpares, catalog, warnings);

    const section: MachineSection = {
      itemCode: base,
      jobNr: parsed.header.jobNr,
      layoutPosition: item.position || parsed.header.layoutPosition,
      machineType:
        parsed.header.plateType ||
        parsed.header.sizeType ||
        parsed.header.machineCode ||
        undefined,
      description: item.description || parsed.header.description,
      atexConfig:
        parsed.header.atexConfig && /^[A-Za-z]/.test(parsed.header.atexConfig)
          ? parsed.header.atexConfig
          : undefined,
      bomFile,
      spares: orderedSpares,
      motors: motorsByBase.get(base) ?? [],
      sensors: sensorsByBase.get(base) ?? [],
      warnings,
    };

    if (section.spares.length === 0) {
      section.warnings.push(
        "Nessun pezzo in distinta con un indice della tabella nella descrizione."
      );
    }

    machines.push(section);
  }

  const istruzioni = getIstruzioni().trim();
  const draft: Offer = {
    header: order.header,
    machines,
    meta: {
      orderFile: pdfDoc.name,
      motorListFiles: mlDocs.map((file) => file.name),
      sensorListFiles: slDocs.map((file) => file.name),
      warnings: offerWarnings,
      spareListFile: splDoc?.name,
      spareCodesIndexed: spareMap.size,
      afterSalesCode: order.afterSalesCode,
      includedFromOrder: order.includedItems.map((i) => i.code),
      machinesWithBom: machines.map((m) => m.itemCode),
      indiciUsed: indices.map((i) => i.indice),
      istruzioni: istruzioni || undefined,
      facSimile: wantsFacSimile(istruzioni) || undefined,
    },
  };

  const refined = await refineOfferWithClaude(draft, indices);
  for (const machine of refined.machines) {
    keepChainAssemblySuffix(machine.spares);
    applyTransmissionChains(machine.spares, catalog, machine.warnings);
    applyBeltLengths(machine, beltLengths);
  }

  const customerCode =
    (opts.customerCode || refined.header.customerCode || "").trim() || undefined;
  if (customerCode) refined.header.customerCode = customerCode;
  for (const machine of refined.machines) {
    machine.spares = machine.spares.map((line) => prezzoKitSeZero(applyPriceToLine(line, customerCode), customerCode));
    machine.motors = machine.motors.map((line) => applyPriceToLine(line, customerCode));
    machine.sensors = machine.sensors.map((line) => applyPriceToLine(line, customerCode));
  }
  if (!refined.meta) refined.meta = {};
  refined.meta.istruzioni = istruzioni || undefined;
  refined.meta.facSimile = wantsFacSimile(istruzioni) || undefined;
  return refined;
}
