"use client";

import { useEffect, useId, useState } from "react";

interface NasFile {
  sorgente: string;
  nome: string;
  estensione: string;
  bytes: number;
  modificato: string;
  percorso: string;
}

interface EsitoCodice {
  codice: string;
  stato: "trovato" | "solo-dwg" | "da-scegliere" | "non-trovato" | "nas-offline" | "errore";
  messaggio: string;
  file: NasFile | null;
  copie: number;
  importati: { nome: string; giaPresente: boolean }[];
}

const ETICHETTA: Record<EsitoCodice["stato"], string> = {
  trovato: "Importato",
  "solo-dwg": "Solo DWG",
  "da-scegliere": "Da scegliere",
  "non-trovato": "Non trovato",
  "nas-offline": "NAS offline",
  errore: "Errore",
};

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Recupera dal NAS Trasmec i file dei codici indicati (disegni, distinte per commessa,
 * motor/sensor list per ordine) e li mette in archivio. Il caricamento manuale resta.
 */
export default function RecuperaNas({
  codiciIniziali,
  onImportati,
  titolo = "Recupera dal NAS",
}: {
  codiciIniziali: string[];
  onImportati: (nomi: string[]) => Promise<void> | void;
  titolo?: string;
}) {
  const campoId = useId();
  const iniziali = codiciIniziali.join(", ");
  const [testo, setTesto] = useState(iniziali);
  const [busy, setBusy] = useState(false);
  const [errore, setErrore] = useState("");
  const [esiti, setEsiti] = useState<EsitoCodice[]>([]);
  const [copie, setCopie] = useState<{ codice: string; lista: NasFile[] } | null>(null);

  useEffect(() => setTesto(iniziali), [iniziali]);

  function aggiornaEsiti(nuovi: EsitoCodice[]) {
    setEsiti((prev) => {
      const map = new Map(prev.map((e) => [e.codice, e]));
      for (const e of nuovi) map.set(e.codice, e);
      return [...map.values()];
    });
  }

  async function recupera(codici: string[], scelte?: Record<string, string>) {
    setBusy(true);
    setErrore("");
    try {
      const res = await fetch("/api/nas/recupera", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codici, scelte }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(data.error || "Recupero non riuscito"));
      const lista = (data.esiti ?? []) as EsitoCodice[];
      aggiornaEsiti(lista);
      const nomi = lista.flatMap((e) => e.importati.map((i) => i.nome));
      if (nomi.length) await onImportati(nomi);
    } catch (err) {
      setErrore(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function mostraCopie(codice: string) {
    setErrore("");
    try {
      const res = await fetch(`/api/nas/copie?codice=${encodeURIComponent(codice)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(data.error || "Ricerca non riuscita"));
      setCopie({ codice, lista: data.copie ?? [] });
    } catch (err) {
      setErrore(err instanceof Error ? err.message : String(err));
    }
  }

  const codici = testo
    .split(/[\s,;]+/)
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);

  return (
    <div className="nas-box">
      <label className="field-label" htmlFor={campoId}>
        Codici da cercare sul NAS
      </label>
      <div className="nas-row">
        <input
          id={campoId}
          type="text"
          value={testo}
          onChange={(e) => setTesto(e.target.value)}
          placeholder="Es. R001324, BF1510C, IT00126COC00104"
        />
        <span title={codici.length ? undefined : "Scrivi almeno un codice da cercare"}>
          <button type="button" disabled={busy || !codici.length} onClick={() => void recupera(codici)}>
            {busy ? "Cerco sul NAS…" : titolo}
          </button>
        </span>
      </div>
      <span className="field-help">Disegni, commesse o numeri d&apos;ordine, separati da virgola.</span>
      {errore && <div className="warn small">{errore}</div>}
      {esiti.length > 0 && (
        <ul className="nas-esiti">
          {esiti.map((e) => (
            <li key={e.codice}>
              <span className={`nas-stato ${e.stato}`}>{ETICHETTA[e.stato]}</span>
              <strong>{e.codice}</strong>
              <span className="nas-msg">
                {e.messaggio}
                {e.importati.some((i) => i.giaPresente) ? " · già in archivio" : ""}
              </span>
              {e.copie > 1 || e.stato === "da-scegliere" || e.stato === "solo-dwg" ? (
                <button type="button" className="link" disabled={busy} onClick={() => void mostraCopie(e.codice)}>
                  Scegli copia
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {esiti.some((e) => e.stato !== "trovato") && (
        <div className="v2-mail-meta">Per i codici non importati carica il file a mano.</div>
      )}
      {copie && (
        <div className="nas-copie">
          <div className="nas-row">
            <strong>
              {copie.lista.length} copie di {copie.codice}
            </strong>
            <button type="button" className="link" onClick={() => setCopie(null)}>
              Chiudi
            </button>
          </div>
          <ul>
            {copie.lista.map((f) => (
              <li key={f.percorso}>
                <button
                  type="button"
                  disabled={busy || ![".pdf", ".xlsx", ".xlsm", ".xls"].includes(f.estensione)}
                  onClick={() => {
                    setCopie(null);
                    void recupera([copie.codice], { [copie.codice]: f.percorso });
                  }}
                >
                  Usa
                </button>
                <span>
                  {f.nome} · {f.sorgente} · {f.modificato} · {formatSize(f.bytes)}
                </span>
                <span className="nas-percorso" title={f.percorso}>
                  {f.percorso.split("\\").slice(-3, -1).join(" › ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
