import { NextRequest, NextResponse } from "next/server";
import { buildSparePartsOffer } from "@/lib/offer";

export const runtime = "nodejs";
// Offerte grandi: la rifinitura Claude va a blocchi in parallelo e può superare i 2 minuti.
export const maxDuration = 300;

/**
 * POST /api/generate
 * body: { orderPath: string, paths?: string[], customerCode?: string }
 * Legge il documento d'ordine, individua gli item dopo AFTER SALES, estrae i
 * ricambi delle relative distinte e aggiunge motori/sensori.
 */
export async function POST(req: NextRequest) {
  try {
    let paths: string[] = [];
    let orderPath = "";
    let customerCode = "";
    try {
      const body = await req.json();
      if (Array.isArray(body?.paths)) paths = body.paths;
      if (typeof body?.orderPath === "string") orderPath = body.orderPath;
      if (typeof body?.customerCode === "string") customerCode = body.customerCode.trim();
    } catch {
      /* body letto sotto */
    }

    const offer = await buildSparePartsOffer({
      orderPath,
      restrictPaths: paths,
      customerCode: customerCode || undefined,
    });
    return NextResponse.json({ offer });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Errore di generazione" },
      { status: 500 }
    );
  }
}
