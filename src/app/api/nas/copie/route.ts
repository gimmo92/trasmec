import { NextRequest, NextResponse } from "next/server";
import { NasErrore } from "@/lib/nas";
import { CodiciNonValidi, normalizzaCodici } from "@/lib/nasesito";
import { copieDiCodice } from "@/lib/nasimport";

export const runtime = "nodejs";

/** GET /api/nas/copie?codice=R001330 → tutte le copie del codice sul NAS, per sceglierne una. */
export async function GET(req: NextRequest) {
  try {
    const [codice] = normalizzaCodici([new URL(req.url).searchParams.get("codice") ?? ""]);
    const copie = await copieDiCodice(codice);
    return NextResponse.json({ codice, copie });
  } catch (err) {
    if (err instanceof CodiciNonValidi) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof NasErrore) return NextResponse.json({ error: err.message, tipo: err.tipo }, { status: 503 });
    return NextResponse.json({ error: "Ricerca sul NAS non riuscita" }, { status: 500 });
  }
}
