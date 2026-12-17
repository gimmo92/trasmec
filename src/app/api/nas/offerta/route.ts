import { NextRequest, NextResponse } from "next/server";
import { NasErrore, scaricaOfferta } from "@/lib/nas";
import { idValido } from "@/lib/offertesimili";

export const runtime = "nodejs";
export const maxDuration = 60;

/** GET /api/nas/offerta?id=… → il PDF di un'offerta vecchia, da aprire nel browser. */
export async function GET(req: NextRequest) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!idValido(id)) return NextResponse.json({ error: "Offerta non valida" }, { status: 400 });
  try {
    const { data } = await scaricaOfferta(id);
    const nome = (id.split(/[\\/]/).pop() || "offerta.pdf").replace(/[^\w .()-]/g, "_");
    return new NextResponse(new Uint8Array(data), {
      headers: {
        // Sempre PDF, mai il content-type del gateway: niente HTML servito dal nostro dominio.
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${nome}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof NasErrore) {
      return NextResponse.json({ error: err.message }, { status: err.tipo === "non-trovato" ? 404 : 503 });
    }
    return NextResponse.json({ error: "Offerta non scaricata" }, { status: 500 });
  }
}
