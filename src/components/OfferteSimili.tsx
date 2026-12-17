"use client";

import { useEffect, useId, useState } from "react";

interface OffertaSimile {
  id: string;
  nome: string;
  numero: string;
  revisione: string;
  cliente: string;
  data: string;
  ticket: string;
  modificato: string;
  punteggio: number;
  estratto: string;
}

/** Cosa cercare: termini già pronti (offerta generata) oppure la richiesta del cliente. */
export interface RichiestaSimili {
  /** Cambia a ogni pressione di «Trova offerte simili»: fa ripartire la ricerca. */
  nonce: number;
  termini?: string;
  subject?: string;
  body?: string;
  eml?: string;
  commessa?: string;
  righe?: string[];
}

function urlOfferta(o: OffertaSimile): string {
  return `/api/nas/offerta?id=${encodeURIComponent(o.id)}`;
}

function dettagli(o: OffertaSimile): string {
  return [o.cliente, o.data || o.modificato, o.ticket && `ticket ${o.ticket}`].filter(Boolean).join(" · ");
}

function inCampoDiTesto(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/**
 * Colonna accanto al form: offerte già fatte (NAS, Vendita Ricambi\Offerte) simili alla
 * richiesta, una alla volta, con frecce ‹ › (e ← → da tastiera) per scorrerle.
 */
export default function OfferteSimili({ richiesta }: { richiesta: RichiestaSimili | null }) {
  const campoId = useId();
  const [testo, setTesto] = useState("");
  const [busy, setBusy] = useState(false);
  const [errore, setErrore] = useState("");
  const [risultati, setRisultati] = useState<OffertaSimile[] | null>(null);
  const [indicizzate, setIndicizzate] = useState(0);
  const [indice, setIndice] = useState(0);

  async function cerca(init: RequestInit & { url: string }) {
    setBusy(true);
    setErrore("");
    try {
      const res = await fetch(init.url, init);
      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data.termini)) setTesto(data.termini.join(" "));
      if (!res.ok) throw new Error(String(data.error || "Ricerca non riuscita"));
      setRisultati((data.risultati ?? []) as OffertaSimile[]);
      setIndicizzate(Number(data.indicizzate) || 0);
      setIndice(0);
    } catch (err) {
      setRisultati(null);
      setErrore(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const cercaParole = (q: string) => {
    if (q.trim()) void cerca({ url: `/api/nas/offerte-simili?q=${encodeURIComponent(q)}` });
  };

  // Ogni «Trova offerte simili» fa una ricerca nuova.
  useEffect(() => {
    if (!richiesta) return;
    if (richiesta.termini) {
      setTesto(richiesta.termini);
      cercaParole(richiesta.termini);
      return;
    }
    const { nonce: _nonce, termini: _termini, ...dati } = richiesta;
    void cerca({
      url: "/api/nas/offerte-simili",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dati),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [richiesta?.nonce]);

  const totale = risultati?.length ?? 0;
  const o = risultati?.[indice];
  const prima = indice > 0;
  const dopo = indice < totale - 1;

  useEffect(() => {
    if (!totale) return;
    const tasto = (e: KeyboardEvent) => {
      if (inCampoDiTesto(e.target)) return;
      if (e.key === "ArrowLeft" && prima) setIndice((i) => i - 1);
      else if (e.key === "ArrowRight" && dopo) setIndice((i) => i + 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", tasto);
    return () => window.removeEventListener("keydown", tasto);
  }, [totale, prima, dopo]);

  return (
    <aside className="simili-col" aria-labelledby={`${campoId}-titolo`}>
      <h3 id={`${campoId}-titolo`}>Offerte simili</h3>

      {richiesta || testo ? (
        <div className="nas-row">
          <label className="sr-only" htmlFor={campoId}>
            Parole da cercare nelle offerte già fatte
          </label>
          <input
            id={campoId}
            type="search"
            value={testo}
            onChange={(e) => setTesto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                cercaParole(testo);
              }
            }}
            placeholder="Es. TK35HPC upper bend"
          />
          <button type="button" disabled={busy || !testo.trim()} onClick={() => cercaParole(testo)}>
            Cerca
          </button>
        </div>
      ) : (
        <p className="field-help simili-vuoto">
          Carica la mail e premi «Trova offerte simili»: qui scorri le offerte già fatte per richieste simili.
        </p>
      )}

      {busy && <p className="field-help">Cerco sul NAS…</p>}
      {errore && <div className="warn small">{errore}</div>}
      {!busy && risultati && totale === 0 && (
        <p className="field-help">
          Nessuna offerta simile{indicizzate ? ` fra ${indicizzate} offerte` : ""}: togli qualche parola e cerca di nuovo.
        </p>
      )}

      {o && (
        <div className="simili-slide">
          <div className="simili-slide-testa">
            <button
              type="button"
              className="simili-freccia"
              disabled={!prima}
              onClick={() => setIndice(indice - 1)}
              aria-label="Offerta precedente"
            >
              ‹
            </button>
            <div className="simili-slide-titolo">
              <strong>
                {o.numero}
                {o.revisione ? ` ${o.revisione}` : ""}
              </strong>
              <span className="nas-msg">{dettagli(o)}</span>
            </div>
            <span className="simili-conta" aria-live="polite">
              {indice + 1} / {totale}
            </span>
            <button
              type="button"
              className="simili-freccia"
              disabled={!dopo}
              onClick={() => setIndice(indice + 1)}
              aria-label="Offerta successiva"
            >
              ›
            </button>
          </div>
          <iframe key={o.id} className="simili-pdf" src={urlOfferta(o)} title={`Offerta ${o.numero}`} />
          <a className="simili-apri" href={urlOfferta(o)} target="_blank" rel="noopener noreferrer">
            Apri in una nuova scheda
          </a>
        </div>
      )}
    </aside>
  );
}
