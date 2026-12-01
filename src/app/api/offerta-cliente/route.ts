import { NextRequest, NextResponse } from "next/server";
import {
  buildOffertaCliente,
  textFromMailParts,
  textFromMsg,
  type AllegatoMail,
  type ImmagineMail,
} from "@/lib/offertacliente";
import { readDocumento } from "@/lib/documenti";
import { prepareApp } from "@/lib/prepare";
import type { SorgenteCaricato } from "@/lib/sorgente";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    // Listino YPRI e Spare Parts List: online vanno scaricati dallo storage prima dell'uso.
    await prepareApp();
    const form = await req.formData();
    const email = form.get("email");
    let emailRaw = "";
    let mailLetta: { subject: string; text: string } | undefined;
    const emailSubject = form.get("emailSubject");
    const emailBody = form.get("emailBody");
    if (typeof emailSubject === "string" || typeof emailBody === "string") {
      // .msg letto nel browser: arrivano solo oggetto e testo, senza allegati.
      mailLetta = textFromMailParts(String(emailSubject ?? ""), String(emailBody ?? ""));
    } else if (email instanceof File) {
      if (email.name.toLowerCase().endsWith(".msg")) {
        mailLetta = textFromMsg(await email.arrayBuffer());
      } else {
        emailRaw = await email.text();
      }
    }
    const commessa = String(form.get("commessa") ?? "");
    let righe: { componente?: string; quantita?: string }[] = [];
    try {
      const parsed = JSON.parse(String(form.get("righe") ?? "[]"));
      if (Array.isArray(parsed)) righe = parsed;
    } catch {
      righe = [];
    }

    // File sorgente scelti dall'utente: le distinte Excel arrivano intere, gli altri solo col nome.
    const sorgenti: SorgenteCaricato[] = [];
    for (const item of form.getAll("sorgente")) {
      if (item instanceof File) {
        sorgenti.push({ name: item.name, data: Buffer.from(await item.arrayBuffer()) });
      }
    }
    // File recuperati dal NAS: già in archivio, si leggono da lì (distinte Excel e PDF interi).
    for (const item of form.getAll("sorgenteArchivio")) {
      if (typeof item !== "string" || !item.trim()) continue;
      const name = item.trim();
      if (sorgenti.some((s) => s.name === name)) continue;
      try {
        const leggibile = /\.(xlsx|xlsm|xls|pdf)$/i.test(name);
        sorgenti.push(leggibile ? { name, data: await readDocumento(name) } : { name });
      } catch {
        sorgenti.push({ name });
      }
    }
    for (const item of form.getAll("sorgenteNome")) {
      if (typeof item === "string" && item.trim()) sorgenti.push({ name: item.trim() });
    }

    // PDF allegati alle .msg, estratti nel browser (quelli delle .eml li legge il server).
    const allegati: AllegatoMail[] = [];
    for (const item of form.getAll("allegato")) {
      if (item instanceof File) allegati.push({ name: item.name, data: new Uint8Array(await item.arrayBuffer()) });
    }

    // Foto allegate alle .msg (es. targhetta della macchina), già ridotte nel browser.
    const immagini: ImmagineMail[] = [];
    for (const item of form.getAll("immagine")) {
      if (item instanceof File) {
        immagini.push({ name: item.name, type: item.type || "image/jpeg", data: new Uint8Array(await item.arrayBuffer()) });
      }
    }

    const offer = await buildOffertaCliente({
      immagini,
      emailRaw,
      email: mailLetta,
      commessa,
      righe,
      sorgenti,
      codiceCliente: String(form.get("codiceCliente") ?? ""),
      redattore: String(form.get("redattore") ?? ""),
      allegati,
    });
    return NextResponse.json({ offer });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Errore di generazione" },
      { status: 500 }
    );
  }
}
