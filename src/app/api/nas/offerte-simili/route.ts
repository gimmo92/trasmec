import { NextRequest, NextResponse } from "next/server";
import { cercaOfferteSimili, NasErrore } from "@/lib/nas";
import { terminiDaTesto } from "@/lib/offertesimili";
import { terminiSimiliDaMail, textFromEml, textFromMailParts } from "@/lib/offertacliente";

export const runtime = "nodejs";
export const maxDuration = 30;

async function rispondi(termini: string[]) {
  if (!termini.length) return NextResponse.json({ error: "Carica la mail o scrivi cosa cercare" }, { status: 400 });
  try {
    const esito = await cercaOfferteSimili(termini, 10);
    return NextResponse.json({ termini, ...esito });
  } catch (err) {
    if (err instanceof NasErrore) {
      // Gateway senza l'endpoint offerte (non ancora aggiornato): 404 su /offerte/simili.
      const message =
        err.tipo === "non-trovato" ? "Ricerca offerte non ancora attiva sul server NAS." : err.message;
      return NextResponse.json({ error: message, tipo: err.tipo, termini }, { status: 503 });
    }
    return NextResponse.json({ error: "Ricerca delle offerte simili non riuscita", termini }, { status: 500 });
  }
}

/**
 * GET /api/nas/offerte-simili?q=TK35HPC upper bend
 * Offerte già fatte (cartella Offerte di Vendita Ricambi sul NAS) con queste parole.
 */
export async function GET(req: NextRequest) {
  return rispondi(terminiDaTesto((new URL(req.url).searchParams.get("q") ?? "").slice(0, 2000)));
}

/**
 * POST /api/nas/offerte-simili
 * body: { subject?, body? } (.msg letto nel browser) oppure { eml? }, più { commessa?, righe?: string[] }.
 * Sceglie i termini dalla richiesta del cliente, senza generare l'offerta.
 */
export async function POST(req: NextRequest) {
  const dati = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const testo = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const email =
    typeof dati.eml === "string" && dati.eml
      ? textFromEml(testo(dati.eml, 8 * 1024 * 1024))
      : textFromMailParts(testo(dati.subject, 1000), testo(dati.body, 200_000));
  const righe = Array.isArray(dati.righe) ? dati.righe.map((r) => testo(r, 300)).filter(Boolean).slice(0, 50) : [];
  return rispondi(await terminiSimiliDaMail({ email, commessa: testo(dati.commessa, 40), righe }));
}
