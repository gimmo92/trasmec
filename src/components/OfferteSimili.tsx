"use client";

import { useEffect, useId, useRef, useState } from "react";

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
  stessaCommessa?: boolean;
  percentuale?: number;
  macchine?: { matricola: string; modello: string }[];
  perche?: { commesse: string[]; codici: string[]; parole: string[] };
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

/** "Stessa commessa BF0779C · codici C008156 · pezzi: sprocket, chain" */
function motivo(o: OffertaSimile): string {
  const p = o.perche;
  if (!p) return "";
  const parti = [
    p.commesse.length ? `stessa macchina ${p.commesse.join(", ")}` : "",
    p.codici.length ? `codici ${p.codici.join(", ")}` : "",
    p.parole.length ? `pezzi: ${p.parole.join(", ")}` : "",
  ].filter(Boolean);
  return parti.length ? `Combacia per ${parti.join(" · ")}` : "Nessuna parola della richiesta ritrovata nel testo";
}

function classePercentuale(p: number): string {
  return p >= 70 ? "alta" : p >= 40 ? "media" : "bassa";
}

/** "TKK24 BRZ STD-V · BA0985C" per ogni macchina dell'offerta. */
function macchine(o: OffertaSimile): string {
  return (o.macchine ?? []).map((m) => [m.modello, m.matricola].filter(Boolean).join(" · ")).join("  |  ");
}

function dettagli(o: OffertaSimile): string {
  return [o.cliente, o.data || o.modificato, o.ticket && `ticket ${o.ticket}`].filter(Boolean).join(" · ");
}

/**
 * Colonna accanto al form: offerte già fatte (NAS, Vendita Ricambi\Offerte) simili alla
 * richiesta, in lista; al click si aprono grandi nel visore, con frecce per scorrerle.
 */
export default function OfferteSimili({ richiesta }: { richiesta: RichiestaSimili | null }) {
  const campoId = useId();
  const [testo, setTesto] = useState("");
  const [busy, setBusy] = useState(false);
  const [errore, setErrore] = useState("");
  const [risultati, setRisultati] = useState<OffertaSimile[] | null>(null);
  const [indicizzate, setIndicizzate] = useState(0);
  /** Offerta aperta nel visore grande (null = chiuso). */
  const [aperta, setAperta] = useState<number | null>(null);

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
      setAperta(null);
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
      {!busy && risultati && risultati.length === 0 && (
        <p className="field-help">
          Nessuna offerta simile{indicizzate ? ` fra ${indicizzate} offerte` : ""}: togli qualche parola e cerca di nuovo.
        </p>
      )}

      {risultati && risultati.length > 0 && (
        <ul className="simili-lista">
          {risultati.map((r, i) => (
            <li key={r.id}>
              <button type="button" className="simili-voce" onClick={() => setAperta(i)}>
                <span className="simili-voce-testa">
                  <strong>
                    {r.numero}
                    {r.revisione ? ` ${r.revisione}` : ""}
                  </strong>
                  {typeof r.percentuale === "number" && (
                    <span className={`simili-perc ${classePercentuale(r.percentuale)}`}>{r.percentuale}%</span>
                  )}
                  {r.stessaCommessa && <span className="simili-badge">stessa macchina</span>}
                  <span className="nas-msg">{dettagli(r)}</span>
                </span>
                {macchine(r) && <span className="simili-macchina">{macchine(r)}</span>}
                {r.perche && <span className="simili-motivo">{motivo(r)}</span>}
                {r.estratto && <span className="simili-estratto">{r.estratto}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}

      {risultati && aperta !== null && risultati[aperta] && (
        <VisoreOfferte offerte={risultati} indice={aperta} onIndice={setAperta} onChiudi={() => setAperta(null)} />
      )}
    </aside>
  );
}

/** Visore grande: un PDF alla volta, frecce ‹ › (anche ← → da tastiera) per scorrere, Esc chiude. */
function VisoreOfferte({
  offerte,
  indice,
  onIndice,
  onChiudi,
}: {
  offerte: OffertaSimile[];
  indice: number;
  onIndice: (i: number) => void;
  onChiudi: () => void;
}) {
  const titoloId = useId();
  const chiudiRef = useRef<HTMLButtonElement>(null);
  const o = offerte[indice];
  const prima = indice > 0;
  const dopo = indice < offerte.length - 1;

  useEffect(() => {
    const precedente = document.activeElement as HTMLElement | null;
    chiudiRef.current?.focus();
    return () => precedente?.focus?.();
  }, []);

  useEffect(() => {
    const tasto = (e: KeyboardEvent) => {
      if (e.key === "Escape") onChiudi();
      else if (e.key === "ArrowLeft" && prima) onIndice(indice - 1);
      else if (e.key === "ArrowRight" && dopo) onIndice(indice + 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", tasto);
    return () => window.removeEventListener("keydown", tasto);
  }, [indice, prima, dopo, onIndice, onChiudi]);

  return (
    <div className="visore-sfondo" onClick={onChiudi}>
      <div
        className="visore"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titoloId}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="visore-testa">
          <div className="visore-titolo">
            <strong id={titoloId}>
              {o.numero}
              {o.revisione ? ` ${o.revisione}` : ""}
            </strong>
            {typeof o.percentuale === "number" && (
              <span className={`simili-perc ${classePercentuale(o.percentuale)}`}>{o.percentuale}%</span>
            )}
            <span className="nas-msg">{dettagli(o)}</span>
            {macchine(o) && <span className="simili-macchina visore-motivo">{macchine(o)}</span>}
            {o.perche && <span className="simili-motivo visore-motivo">{motivo(o)}</span>}
          </div>
          <span className="visore-conta" aria-live="polite">
            {indice + 1} / {offerte.length}
          </span>
          <a href={urlOfferta(o)} target="_blank" rel="noopener noreferrer">
            Nuova scheda
          </a>
          <button type="button" ref={chiudiRef} onClick={onChiudi} aria-label="Chiudi">
            ✕
          </button>
        </header>
        <div className="visore-corpo">
          <button
            type="button"
            className="visore-freccia"
            disabled={!prima}
            onClick={() => onIndice(indice - 1)}
            aria-label="Offerta precedente"
          >
            ‹
          </button>
          <iframe key={o.id} className="visore-pdf" src={urlOfferta(o)} title={`Offerta ${o.numero}`} />
          <button
            type="button"
            className="visore-freccia"
            disabled={!dopo}
            onClick={() => onIndice(indice + 1)}
            aria-label="Offerta successiva"
          >
            ›
          </button>
        </div>
      </div>
    </div>
  );
}
