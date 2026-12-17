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
}

/**
 * Offerte già fatte (NAS, Vendita Ricambi\Offerte) simili alla richiesta del cliente:
 * la ricerca parte da sola con i termini dell'offerta generata e si può correggere a mano.
 */
export default function OfferteSimili({ terminiIniziali }: { terminiIniziali: string }) {
  const campoId = useId();
  const [testo, setTesto] = useState(terminiIniziali);
  const [busy, setBusy] = useState(false);
  const [errore, setErrore] = useState("");
  const [risultati, setRisultati] = useState<OffertaSimile[] | null>(null);
  const [indicizzate, setIndicizzate] = useState(0);
  /** Indice dell'offerta aperta nel visore (null = chiuso). */
  const [aperta, setAperta] = useState<number | null>(null);

  async function cerca(q: string) {
    if (!q.trim()) return;
    setBusy(true);
    setErrore("");
    try {
      const res = await fetch(`/api/nas/offerte-simili?q=${encodeURIComponent(q)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(data.error || "Ricerca non riuscita"));
      setRisultati((data.risultati ?? []) as OffertaSimile[]);
      setAperta(null);
      setIndicizzate(Number(data.indicizzate) || 0);
    } catch (err) {
      setRisultati(null);
      setErrore(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // Nuova offerta generata → nuova ricerca automatica.
  useEffect(() => {
    setTesto(terminiIniziali);
    setRisultati(null);
    setAperta(null);
    if (terminiIniziali.trim()) void cerca(terminiIniziali);
  }, [terminiIniziali]);

  return (
    <section className="nas-box simili-box" aria-labelledby={`${campoId}-titolo`}>
      <h3 id={`${campoId}-titolo`}>Offerte simili sul NAS</h3>
      <label className="field-label" htmlFor={campoId}>
        Parole da cercare nelle offerte già fatte
      </label>
      <div className="nas-row">
        <input
          id={campoId}
          type="search"
          value={testo}
          onChange={(e) => setTesto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void cerca(testo);
            }
          }}
          placeholder="Es. TK35HPC upper bend"
        />
        <button type="button" disabled={busy || !testo.trim()} onClick={() => void cerca(testo)}>
          {busy ? "Cerco…" : "Cerca"}
        </button>
      </div>
      <span className="field-help">
        Macchina, commessa, codici e descrizioni dei pezzi: escono prima le offerte con più parole in comune.
      </span>
      {errore && <div className="warn small">{errore}</div>}
      {risultati && risultati.length === 0 && (
        <div className="v2-mail-meta">
          Nessuna offerta simile{indicizzate ? ` fra ${indicizzate} offerte` : ""}: prova con meno parole.
        </div>
      )}
      {risultati && risultati.length > 0 && (
        <ul className="simili-lista">
          {risultati.map((r, i) => (
            <li key={r.id}>
              <div className="nas-row">
                <button type="button" className="link" onClick={() => setAperta(i)}>
                  <strong>
                    {r.numero}
                    {r.revisione ? ` ${r.revisione}` : ""}
                  </strong>
                </button>
                <span className="nas-msg">
                  {[r.cliente, r.data || r.modificato, r.ticket && `ticket ${r.ticket}`].filter(Boolean).join(" · ")}
                </span>
              </div>
              {r.estratto && <div className="simili-estratto">{r.estratto}</div>}
            </li>
          ))}
        </ul>
      )}
      {risultati && aperta !== null && risultati[aperta] && (
        <VisoreOfferte offerte={risultati} indice={aperta} onIndice={setAperta} onChiudi={() => setAperta(null)} />
      )}
    </section>
  );
}

function urlOfferta(o: OffertaSimile): string {
  return `/api/nas/offerta?id=${encodeURIComponent(o.id)}`;
}

/** Visore a schermo intero: un PDF alla volta, frecce ← → (anche da tastiera) per scorrere, Esc chiude. */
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
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      precedente?.focus?.();
    };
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
            <span className="nas-msg">
              {[o.cliente, o.data || o.modificato, o.ticket && `ticket ${o.ticket}`].filter(Boolean).join(" · ")}
            </span>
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
