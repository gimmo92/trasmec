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

  async function cerca(q: string) {
    if (!q.trim()) return;
    setBusy(true);
    setErrore("");
    try {
      const res = await fetch(`/api/nas/offerte-simili?q=${encodeURIComponent(q)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(data.error || "Ricerca non riuscita"));
      setRisultati((data.risultati ?? []) as OffertaSimile[]);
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
          {risultati.map((r) => (
            <li key={r.id}>
              <div className="nas-row">
                <a href={`/api/nas/offerta?id=${encodeURIComponent(r.id)}`} target="_blank" rel="noopener noreferrer">
                  <strong>
                    {r.numero}
                    {r.revisione ? ` ${r.revisione}` : ""}
                  </strong>
                </a>
                <span className="nas-msg">
                  {[r.cliente, r.data || r.modificato, r.ticket && `ticket ${r.ticket}`].filter(Boolean).join(" · ")}
                </span>
              </div>
              {r.estratto && <div className="simili-estratto">{r.estratto}</div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
