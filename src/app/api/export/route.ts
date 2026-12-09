import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import ExcelJS from "exceljs";
import type { MachineSection, Offer, ProposalLine } from "@/lib/types";
import { COMPOUND_FILLS, SUPPORT_FILLS, compoundFillIndex, isNonSeSensorLine, supportFillIndex } from "@/lib/highlight";
import { listDocumentiClassificati, resolveDocumento } from "@/lib/documenti";
import { readWearLifetimes, wearLifetimeHours, wearLifetimeTable, type WearLifetime } from "@/lib/lifetime";
import { prepareApp } from "@/lib/prepare";
import { classifyComponent } from "@/lib/spareclass";
import { machineLabel, machineSigla, machineTitle, offerUnit, projectLabel } from "@/lib/machinelabel";
import { applyPriceToLine } from "@/lib/ypri";
import { getIstruzioni, hydrateIstruzioni } from "@/lib/istruzioni";
import { EXPORT_COLUMNS, colonneDaNascondere, type ExportColumn } from "@/lib/exportcolumns";

export const runtime = "nodejs";

const TEMPLATE = path.join(process.cwd(), "templates", "offerta.xlsx");

const SENSOR_YELLOW = "FFFFFF00";
/** Azzurrino della riga titolo macchina. */
const TITLE_BLUE = "FFDDEBF7";
/** Ultima colonna del margine verde, a destra di WEAR PART. */
const LIFETIME_COL = 29;
const LIFETIME_HEADER = "WEAR PARTS ESTIMATED LIFETIME (HRS)";
/** Sigla della macchina (TB, TK…) e codice articolo. */
const SIGLA_COL = 9;
const CODE_COL = 10;

/** Separa la sigla (I) dal codice (J), che nel template sono un'unica cella. */
function splitSiglaCode(row: ExcelJS.Row) {
  const sigla = row.getCell(SIGLA_COL);
  const code = row.getCell(CODE_COL);
  const codeFont = sigla.font;
  sigla.border = { ...sigla.border, right: { style: "thin", color: { theme: 1 } } };
  sigla.alignment = { horizontal: "center", vertical: "middle" };
  sigla.font = { ...(code.font ?? {}), bold: false };
  code.border = { ...code.border, left: { style: "thin", color: { theme: 1 } } };
  code.font = codeFont;
  code.alignment = { horizontal: "left", vertical: "middle" };
}

const solid = (argb: string): ExcelJS.Fill => ({
  type: "pattern",
  pattern: "solid",
  fgColor: { argb },
});

type RowSnapshot = {
  height?: number;
  styles: Partial<ExcelJS.Style>[];
};

function snapshotRow(row: ExcelJS.Row): RowSnapshot {
  const styles: Partial<ExcelJS.Style>[] = [];
  for (let c = 1; c <= 29; c++) {
    styles.push(JSON.parse(JSON.stringify(row.getCell(c).style ?? {})));
  }
  return { height: row.height, styles };
}

function applySnapshot(row: ExcelJS.Row, snap: RowSnapshot) {
  if (snap.height) row.height = snap.height;
  for (let c = 1; c <= 29; c++) {
    row.getCell(c).style = JSON.parse(JSON.stringify(snap.styles[c - 1] ?? {}));
  }
}

function machineDescription(m: MachineSection): string {
  return machineLabel(m);
}

function paintBlock(row: ExcelJS.Row, from: number, to: number, argb: string) {
  const fill = solid(argb);
  for (let col = from; col <= to; col++) row.getCell(col).fill = fill;
}

async function loadWearLifetimes(): Promise<WearLifetime[]> {
  try {
    await prepareApp();
    const docs = await listDocumentiClassificati();
    const infos = docs
      .filter((doc) => doc.kind === "info-spare-parts")
      .sort((a, b) => Number(/dettagli/i.test(b.name)) - Number(/dettagli/i.test(a.name)));
    for (const doc of infos) {
      const rows = readWearLifetimes(resolveDocumento(doc.path));
      if (rows.length) return rows;
    }
  } catch {
    return [];
  }
  return [];
}

async function buildOfferWorkbook(offer: Offer): Promise<ExcelJS.Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(TEMPLATE);
  const foglio = wb.getWorksheet("Foglio1");
  if (foglio) wb.removeWorksheet(foglio.id);
  const ws = wb.getWorksheet("SP OFFER");
  if (!ws) throw new Error("Il template non contiene il foglio SP OFFER");
  const lifetimes = wearLifetimeTable(await loadWearLifetimes());

  const lifetimeHeader = ws.getCell(11, LIFETIME_COL);
  const headerSample = ws.getCell(11, 25);
  lifetimeHeader.value = LIFETIME_HEADER;
  lifetimeHeader.font = { ...(headerSample.font ?? {}), bold: true };
  lifetimeHeader.alignment = { wrapText: true, horizontal: "center", vertical: "middle" };
  ws.getColumn(LIFETIME_COL).width = 18;

  // La colonna Project del template è stretta; con la POS del COC serve più spazio.
  ws.getColumn("G").width = 24;

  // I e J nel template sono un'unica cella COD.: I diventa la colonna della sigla macchina (TB, TK…).
  ws.getColumn(SIGLA_COL).width = 7;
  const siglaHeader = ws.getCell(11, SIGLA_COL);
  siglaHeader.value = "TYPE";
  siglaHeader.font = { ...(ws.getCell(11, CODE_COL).font ?? {}), bold: true };
  siglaHeader.alignment = { horizontal: "center", vertical: "middle" };
  siglaHeader.border = { ...siglaHeader.border, right: { style: "thin" } };
  const codeHeader = ws.getCell(11, CODE_COL);
  codeHeader.border = { ...codeHeader.border, left: { style: "thin" } };

  const setValue = (addr: string, value: string) => {
    ws.getCell(addr).value = value;
  };
  setValue("O3", offer.meta?.facSimile ? "FAC SIMILE" : "");
  setValue("O4", offer.header.orderNumber || "");
  setValue("H7", offer.header.customer || "");
  setValue("N7", offer.header.orderNumber || "");
  setValue("H8", offer.header.projectName || "");

  const proto = snapshotRow(ws.getRow(13));
  const internal = ws as ExcelJS.Worksheet & { _rows: unknown[] };
  internal._rows.length = 12;

  let r = 13;

  const writeLine = (m: MachineSection, l: ProposalLine, lineNo: number) => {
    const row = ws.getRow(r);
    applySnapshot(row, proto);

    // F non ha intestazione ITEM: è la colonna stretta del progressivo, prima di PROJECT.
    row.getCell(6).value = lineNo;
    row.getCell(7).value = projectLabel(m);
    row.getCell(8).value = machineDescription(m);
    splitSiglaCode(row);
    row.getCell(SIGLA_COL).value = machineSigla(m);
    row.getCell(CODE_COL).value = l.code;
    row.getCell(11).value = l.descriptionEN || l.descriptionIT || "";
    const um = offerUnit(l.um);
    row.getCell(16).value = um;
    row.getCell(17).value = l.installedQty;
    const sug = row.getCell(19);
    sug.value =
      l.recommendedQty === null || l.recommendedQty === undefined
        ? null
        : l.recommendedQty;
    row.getCell(17).numFmt = "General";
    sug.numFmt = "General";

    const priced =
      l.salePrice != null && l.unitPrice != null
        ? l
        : applyPriceToLine(l, offer.header.customerCode);
    const unit = priced.unitPrice ?? 0;
    const discount = (priced.discountPct ?? 0) / 100;
    const priceCell = row.getCell(20);
    priceCell.value = unit;
    priceCell.numFmt = "#,##0.00";
    const discCell = row.getCell(21);
    discCell.value = discount;
    discCell.numFmt = "0%";
    row.getCell(22).value = { formula: `(T${r}-(T${r}*U${r}))*S${r}` };

    const info = classifyComponent(l);
    if (info.deliveryDays != null) row.getCell(23).value = info.deliveryDays;
    if (info.priority) row.getCell(24).value = info.priority;
    if (info.kind) row.getCell(25).value = info.kind;
    const hours = wearLifetimeHours(l, lifetimes);
    if (hours != null) {
      const life = row.getCell(LIFETIME_COL);
      life.value = hours;
      life.alignment = { horizontal: "center", vertical: "middle" };
    }

    const hue = compoundFillIndex(l.compoundHue);
    const supportHue = l.highlightGroup === "cuscinetti" ? supportFillIndex(l.compoundHue) : undefined;
    if (isNonSeSensorLine(l)) {
      paintBlock(row, 5, 25, SENSOR_YELLOW);
    } else if (supportHue !== undefined) {
      paintBlock(row, 9, 15, SUPPORT_FILLS[supportHue].argb);
    } else if (hue !== undefined) {
      paintBlock(row, 9, 15, COMPOUND_FILLS[hue].argb);
    }
    r++;
  };

  const markMachineEnd = () => {
    const last = ws.getRow(r - 1);
    for (let col = 5; col <= 25; col++) {
      const c = last.getCell(col);
      c.border = {
        ...c.border,
        bottom: { style: "medium", color: { argb: "FFE00000" } },
      };
    }
  };

  /** Prima riga di ogni commessa: titolo macchina con posizione e lunghezza. */
  const writeTitle = (m: MachineSection, lineNo: number) => {
    const row = ws.getRow(r);
    applySnapshot(row, proto);
    row.getCell(6).value = lineNo;
    row.getCell(7).value = projectLabel(m);
    row.getCell(8).value = machineDescription(m);
    splitSiglaCode(row);
    row.getCell(SIGLA_COL).value = machineSigla(m);
    const title = row.getCell(CODE_COL);
    title.value = machineTitle(m);
    title.font = { ...(title.font ?? {}), bold: true };
    title.alignment = { horizontal: "left", vertical: "middle", wrapText: false };
    paintBlock(row, 6, 25, TITLE_BLUE);
    row.getCell(17).numFmt = "General";
    row.getCell(19).numFmt = "General";
    r++;
  };

  let lineNo = 1;
  for (const m of offer.machines ?? []) {
    const lines: ProposalLine[] = [...m.spares, ...m.motors, ...m.sensors];
    writeTitle(m, lineNo++);
    if (!lines.length) {
      const row = ws.getRow(r);
      applySnapshot(row, proto);
      row.getCell(6).value = null;
      row.getCell(7).value = projectLabel(m);
      row.getCell(8).value = machineDescription(m);
      splitSiglaCode(row);
      row.getCell(SIGLA_COL).value = machineSigla(m);
      row.getCell(11).value = "\u2014 nessun componente \u2014";
      row.getCell(11).font = { ...row.getCell(11).font, italic: true, color: { argb: "FF999999" } };
      row.getCell(17).numFmt = "General";
      row.getCell(19).numFmt = "General";
      r++;
    } else {
      for (const l of lines) writeLine(m, l, lineNo++);
    }
    markMachineEnd();
  }

  const lastDataRow = r - 1;
  ws.getCell("V9").value =
    lastDataRow >= 13 ? { formula: `SUM(V13:V${lastDataRow})` } : 0;

  await nascondiColonne(ws, offer);

  return wb.xlsx.writeBuffer();
}

/** Toglie dall'Excel le colonne che le istruzioni personalizzate chiedono di non esportare. */
async function nascondiColonne(ws: ExcelJS.Worksheet, offer: Offer) {
  let istruzioni = typeof offer.meta?.istruzioni === "string" ? offer.meta.istruzioni : "";
  try {
    await hydrateIstruzioni();
    istruzioni = getIstruzioni();
  } catch {
    // restano quelle salvate nell'offerta
  }
  const togli = await colonneDaNascondere(istruzioni).catch((): ExportColumn[] => []);
  const cols = new Set<number>(togli.flatMap((key) => [...EXPORT_COLUMNS[key].cols]));
  for (const col of cols) ws.getColumn(col).hidden = true;
  // CUSTUMER: e NOTE: stanno in G: se G sparisce, le etichette passano nella prima colonna visibile a sinistra.
  if (cols.has(7)) {
    let target = 6;
    while (target > 5 && cols.has(target)) target--;
    for (const r of [7, 8]) {
      const from = ws.getCell(r, 7);
      const to = ws.getCell(r, target);
      to.value = from.value;
      to.style = JSON.parse(JSON.stringify(from.style ?? {}));
      to.alignment = { ...(to.alignment ?? {}), horizontal: "right" };
      from.value = null;
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const offer: Offer | undefined = body?.offer;
    if (!offer) {
      return NextResponse.json({ error: "Offerta mancante" }, { status: 400 });
    }

    const buffer = await buildOfferWorkbook(offer);
    const filename = `Offerta_Ricambi_${offer.header.orderNumber || "draft"}.xlsx`;

    return new NextResponse(buffer as ArrayBuffer, {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Errore di export" },
      { status: 500 }
    );
  }
}
