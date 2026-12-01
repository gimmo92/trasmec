import { NextRequest, NextResponse } from "next/server";
import { CODICE_RE, CodiciNonValidi, normalizzaCodici } from "@/lib/nasesito";
import { recuperaDalNas } from "@/lib/nasimport";
import { prepareApp } from "@/lib/prepare";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST /api/nas/recupera
 * body: { codici: string[], scelte?: { [codice]: percorso } }
 * Cerca i codici sul NAS, importa i file trovati nell'archivio e restituisce l'esito per codice.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const codici = normalizzaCodici(body?.codici);
    const scelte: Record<string, string> = {};
    if (body?.scelte && typeof body.scelte === "object") {
      for (const [codice, percorso] of Object.entries(body.scelte as Record<string, unknown>)) {
        const key = codice.trim().toUpperCase();
        // La copia scelta vale solo per un codice richiesto; il percorso viene poi verificato contro /cerca.
        if (CODICE_RE.test(key) && codici.includes(key) && typeof percorso === "string" && percorso.length < 1000) {
          scelte[key] = percorso;
        }
      }
    }
    await prepareApp();
    const esito = await recuperaDalNas(codici, scelte);
    return NextResponse.json(esito);
  } catch (err) {
    if (err instanceof CodiciNonValidi) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Recupero dal NAS non riuscito" }, { status: 500 });
  }
}
