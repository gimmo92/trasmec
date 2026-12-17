import { NextRequest, NextResponse } from "next/server";
import { NasErrore, offerteSimili } from "@/lib/nas";
import { terminiDaTesto } from "@/lib/offertesimili";

export const runtime = "nodejs";

/**
 * GET /api/nas/offerte-simili?q=TK35HPC upper bend
 * Offerte già fatte (cartella Offerte di Vendita Ricambi sul NAS) simili alla richiesta.
 */
export async function GET(req: NextRequest) {
  const termini = terminiDaTesto((new URL(req.url).searchParams.get("q") ?? "").slice(0, 2000));
  if (!termini.length) return NextResponse.json({ error: "Scrivi cosa cercare" }, { status: 400 });
  try {
    const esito = await offerteSimili(termini, 10);
    return NextResponse.json({ termini, ...esito });
  } catch (err) {
    if (err instanceof NasErrore) {
      // Gateway senza l'endpoint offerte (non ancora aggiornato): 404 su /offerte/simili.
      const message =
        err.tipo === "non-trovato" ? "Ricerca offerte non ancora attiva sul server NAS." : err.message;
      return NextResponse.json({ error: message, tipo: err.tipo }, { status: 503 });
    }
    return NextResponse.json({ error: "Ricerca delle offerte simili non riuscita" }, { status: 500 });
  }
}
