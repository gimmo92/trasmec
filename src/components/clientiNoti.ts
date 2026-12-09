"use client";

import { useCallback, useRef, useState } from "react";

export interface ClienteNoto {
  codice: string;
  nome: string;
}

const CHIAVE = "trasmec.clienti";
const MAX_STORICO = 30;

function leggiLocali(): ClienteNoto[] {
  try {
    const raw = window.localStorage.getItem(CHIAVE);
    const list = raw ? (JSON.parse(raw) as ClienteNoto[]) : [];
    return Array.isArray(list) ? list.filter((c) => c && typeof c.codice === "string") : [];
  } catch {
    return [];
  }
}

/** Ricorda un cliente usato in un'offerta, solo in questo browser. */
export function ricordaCliente(codice: string, nome: string): void {
  const c = codice.trim();
  if (!c) return;
  try {
    const altri = leggiLocali().filter((x) => x.codice !== c);
    window.localStorage.setItem(CHIAVE, JSON.stringify([{ codice: c, nome: nome.trim() }, ...altri].slice(0, 200)));
  } catch {
    // Storage non disponibile: l'autocomplete usa solo lo storico.
  }
}

function unisci(liste: ClienteNoto[][]): ClienteNoto[] {
  const map = new Map<string, ClienteNoto>();
  for (const lista of liste) {
    for (const c of lista) {
      const prima = map.get(c.codice);
      if (!prima || (!prima.nome && c.nome)) map.set(c.codice, c);
    }
  }
  return [...map.values()].sort((a, b) => a.codice.localeCompare(b.codice));
}

/**
 * Clienti già visti: codice + nome dalle offerte impianto salvate nello storico e da quelle
 * generate in questo browser. Non esiste un'anagrafica clienti: il campo resta libero.
 */
export function useClientiNoti() {
  const [clienti, setClienti] = useState<ClienteNoto[]>([]);
  const caricato = useRef(false);

  const carica = useCallback(async () => {
    if (caricato.current) return;
    caricato.current = true;
    setClienti(unisci([leggiLocali()]));
    try {
      const res = await fetch("/api/storico");
      const data = await res.json().catch(() => ({}));
      const voci = (Array.isArray(data.items) ? data.items : []).slice(0, MAX_STORICO) as { id: string }[];
      const trovati: ClienteNoto[] = [];
      // Al massimo 4 richieste insieme: lo storico può essere lungo.
      for (let i = 0; i < voci.length; i += 4) {
        const blocco = await Promise.all(
          voci.slice(i, i + 4).map(async (voce) => {
            const r = await fetch(`/api/storico/${encodeURIComponent(voce.id)}`);
            if (!r.ok) return null;
            const d = await r.json().catch(() => ({}));
            const header = d?.item?.offer?.header ?? {};
            const codice = String(header.customerCode ?? "").trim();
            return codice ? { codice, nome: String(header.customer ?? "").trim() } : null;
          })
        );
        trovati.push(...blocco.filter((c): c is ClienteNoto => c !== null));
      }
      setClienti(unisci([leggiLocali(), trovati]));
    } catch {
      // Senza storico restano i clienti locali.
    }
  }, []);

  return { clienti, carica };
}

/** "r.ferrari@trasmec.it" → "R. Ferrari": proposta per "Emesso da", modificabile. */
export function nomeDaEmail(email: string): string {
  const locale = email.split("@")[0] ?? "";
  return locale
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => (p.length === 1 ? `${p.toUpperCase()}.` : p[0].toUpperCase() + p.slice(1)))
    .join(" ");
}
