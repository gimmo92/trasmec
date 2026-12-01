"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import CaricaDocumenti from "@/components/CaricaDocumenti";
import RecuperaNas from "@/components/RecuperaNas";
import { DOC_KIND_LABEL, FILE_GENERALI, type DocumentoFile } from "@/lib/types";

interface ArchivioDistinta extends DocumentoFile {
  ordini: string[];
  manual: boolean;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatCaricato(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const when = date.toLocaleString("it-IT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `caricato il ${when}`;
}

function orderTitle(order: DocumentoFile): string {
  return order.name;
}

function downloadHref(name: string): string {
  return `/api/documenti/download?name=${encodeURIComponent(name)}`;
}

function Scarica({ name }: { name: string }) {
  return (
    <a className="scarica" href={downloadHref(name)} download={name}>
      Scarica
    </a>
  );
}

function Elimina({
  name,
  busy,
  onDelete,
}: {
  name: string;
  busy: boolean;
  onDelete: (name: string) => void;
}) {
  return (
    <button type="button" className="danger" disabled={busy} onClick={() => onDelete(name)}>
      Elimina
    </button>
  );
}

/** Codici da cercare sul NAS per un ordine: numero d'ordine (motor/sensor list) e commesse (distinte). */
function codiciNas(order: DocumentoFile): string[] {
  const numero = order.name.match(/IT\d{5,}[A-Z]{2,4}\d{3,}/i)?.[0];
  const commesse = order.codes?.length ? order.codes : order.code ? [order.code] : [];
  return [...new Set([...(numero ? [numero] : []), ...commesse].map((c) => c.toUpperCase()))].slice(0, 50);
}

function orderCodesLabel(order: DocumentoFile): string {
  const codes = order.codes ?? [];
  if (!codes.length) return order.code ?? "";
  const shown = codes.slice(0, 6).join(", ");
  return codes.length > 6 ? `${shown}… (${codes.length})` : shown;
}

export default function Archivio() {
  const [ordini, setOrdini] = useState<DocumentoFile[]>([]);
  const [distinte, setDistinte] = useState<ArchivioDistinta[]>([]);
  const [generali, setGenerali] = useState<DocumentoFile[]>([]);
  const [altri, setAltri] = useState<DocumentoFile[]>([]);
  const [cloud, setCloud] = useState(false);
  const [filter, setFilter] = useState("");
  const [section, setSection] = useState<"offerte" | "generali">("offerte");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState("");

  const reload = useCallback(async () => {
    const res = await fetch("/api/archivio");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(String(data.error || "Errore archivio"));
    setOrdini(data.ordini ?? []);
    setDistinte([...(data.distinte ?? []), ...(data.liste ?? [])]);
    setGenerali(data.generali ?? []);
    setAltri(data.altri ?? []);
    setCloud(Boolean(data.supabase));
  }, []);

  useEffect(() => {
    reload()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const visibleOrders = useMemo(
    () => (filter ? ordini.filter((order) => order.name === filter) : ordini),
    [filter, ordini]
  );
  const loose = useMemo(
    () => (filter ? [] : distinte.filter((file) => file.ordini.length === 0)),
    [distinte, filter]
  );

  async function toggleOrder(file: ArchivioDistinta, orderName: string) {
    const has = file.ordini.includes(orderName);
    const next = has ? file.ordini.filter((name) => name !== orderName) : [...file.ordini, orderName];
    if (ordini.length > 0 && next.length === 0) {
      setError("Ogni file va associato ad almeno un'offerta");
      return;
    }
    setError("");
    const previous = distinte;
    setDistinte((rows) =>
      rows.map((row) => (row.name === file.name ? { ...row, ordini: next, manual: true } : row))
    );
    const res = await fetch("/api/archivio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ distinta: file.name, ordini: next }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setDistinte(previous);
      setError(String(data.error || "Associazione non salvata"));
    }
  }

  async function deleteFile(name: string) {
    if (!window.confirm(`Eliminare «${name}»? Il file viene tolto dall'archivio.`)) return;
    setError("");
    setDeleting(name);
    try {
      const res = await fetch(`/api/documenti?name=${encodeURIComponent(name)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(data.error || "Errore di eliminazione"));
      if (filter === name) setFilter("");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting("");
    }
  }

  function distinteDi(orderName: string): ArchivioDistinta[] {
    return distinte.filter((file) => file.ordini.includes(orderName));
  }

  return (
    <div className="archivio">
      <div className="archivio-head">
        <div>
          <h2>Archivio</h2>
          <p className="hint">
            {section === "generali"
              ? "Spare part list, info spare parts, calcolo costo catene e i listini YPRI valgono per tutte le offerte. Un nuovo spare part list o info spare parts sostituisce quello già caricato."
              : "Carica offerte, distinte e liste motori/sensori. Ogni file resta collegato alle offerte che citano le sue commesse."}
          </p>
        </div>
      </div>

      <CaricaDocumenti
        cloud={cloud}
        onUploaded={async () => {
          try {
            await reload();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      />

      <div className="archivio-subtabs" role="tablist" aria-label="Sezioni archivio">
        <button
          type="button"
          role="tab"
          aria-selected={section === "offerte"}
          className={section === "offerte" ? "tab on" : "tab"}
          onClick={() => setSection("offerte")}
        >
          Offerte
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "generali"}
          className={section === "generali" ? "tab on" : "tab"}
          onClick={() => setSection("generali")}
        >
          File generali
        </button>
      </div>

      {error && <div className="login-error">{error}</div>}
      {loading && <div className="status">Caricamento…</div>}

      {section === "generali" ? (
        <FileGenerali files={generali} deleting={deleting} onDelete={deleteFile} />
      ) : (
        <>
          <div className="order-filters" role="group" aria-label="Filtra per offerta">
            <button type="button" className={filter ? "" : "on"} onClick={() => setFilter("")}>
              Tutte le offerte
            </button>
            {ordini.map((order) => (
              <button
                key={order.name}
                type="button"
                className={filter === order.name ? "on" : ""}
                onClick={() => setFilter(order.name)}
              >
                {orderTitle(order)}
              </button>
            ))}
          </div>

          {!loading && ordini.length === 0 && (
            <p className="hint">Nessuna offerta. Carica il PDF dell&apos;offerta per raggruppare le distinte.</p>
          )}

          {visibleOrders.map((order) => {
            const rows = distinteDi(order.name);
            return (
              <section key={order.name} className="order-group">
                <div className="order-title">
                  <h3>{orderTitle(order)}</h3>
                  <div className="file-actions">
                    <Scarica name={order.name} />
                    <Elimina name={order.name} busy={deleting === order.name} onDelete={deleteFile} />
                  </div>
                </div>
                <p className="hint">
                  {formatCaricato(order.modified)} · {formatSize(order.sizeBytes)}
                  {orderCodesLabel(order) ? ` · ${orderCodesLabel(order)}` : ""}
                </p>
                <RecuperaNas
                  codiciIniziali={codiciNas(order)}
                  onImportati={async () => {
                    try {
                      await reload();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : String(err));
                    }
                  }}
                />
                {rows.length === 0 && <p className="hint">Nessun file associato a questa offerta.</p>}
                {rows.map((file) => (
                  <DistintaCard
                    key={`${order.name}:${file.name}`}
                    file={file}
                    ordini={ordini}
                    deleting={deleting === file.name}
                    onToggle={(orderName) => toggleOrder(file, orderName)}
                    onDelete={deleteFile}
                  />
                ))}
              </section>
            );
          })}

          {loose.length > 0 && (
            <section className="order-group">
              <h3>Senza offerta</h3>
              <p className="hint">Associane almeno uno con le caselle qui sotto.</p>
              {loose.map((file) => (
                <DistintaCard
                  key={file.name}
                  file={file}
                  ordini={ordini}
                  deleting={deleting === file.name}
                  onToggle={(orderName) => toggleOrder(file, orderName)}
                  onDelete={deleteFile}
                />
              ))}
            </section>
          )}

          {altri.length > 0 && !filter && (
            <section className="order-group">
              <h3>Altri documenti</h3>
              {altri.map((file) => (
                <div key={file.name} className="distinta-card static">
                  <div>
                    <div className="name">{file.name}</div>
                    <div className="sub">
                      {formatSize(file.sizeBytes)} · {formatCaricato(file.modified)}
                    </div>
                  </div>
                  <div className="file-actions">
                    <Scarica name={file.name} />
                    <Elimina name={file.name} busy={deleting === file.name} onDelete={deleteFile} />
                    <span className={`badge ${file.kind}`}>{DOC_KIND_LABEL[file.kind]}</span>
                  </div>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function FileGenerali({
  files,
  deleting,
  onDelete,
}: {
  files: DocumentoFile[];
  deleting: string;
  onDelete: (name: string) => void;
}) {
  return (
    <section className="order-group">
      {FILE_GENERALI.map((kind) => {
        const rows = files.filter((file) => file.kind === kind);
        if (!rows.length) {
          return (
            <div key={kind} className="distinta-card static missing">
              <div>
                <div className="name">{DOC_KIND_LABEL[kind]}</div>
                <div className="sub">Non caricato</div>
              </div>
              <span className={`badge ${kind}`}>{DOC_KIND_LABEL[kind]}</span>
            </div>
          );
        }
        return rows.map((file) => (
          <div key={file.name} className="distinta-card static">
            <div>
              <div className="name">{file.name}</div>
              <div className="sub">
                {DOC_KIND_LABEL[kind]} · {formatSize(file.sizeBytes)} · {formatCaricato(file.modified)}
              </div>
            </div>
            <div className="file-actions">
              <Scarica name={file.name} />
              <Elimina name={file.name} busy={deleting === file.name} onDelete={onDelete} />
              <span className={`badge ${file.kind}`}>{DOC_KIND_LABEL[file.kind]}</span>
            </div>
          </div>
        ));
      })}
    </section>
  );
}

function DistintaCard({
  file,
  ordini,
  deleting,
  onToggle,
  onDelete,
}: {
  file: ArchivioDistinta;
  ordini: DocumentoFile[];
  deleting: boolean;
  onToggle: (orderName: string) => void;
  onDelete: (name: string) => void;
}) {
  return (
    <article className="distinta-card">
      <div>
        <div className="name">{file.name}</div>
        <div className="sub">
          {file.kind === "distinta" && file.code ? `${file.code} · ` : ""}
          {file.kind !== "distinta" && file.codes?.length ? `${file.codes.length} commesse · ` : ""}
          {formatSize(file.sizeBytes)} · {formatCaricato(file.modified)}
          {file.manual ? " · associazione manuale" : ""}
        </div>
        {ordini.length > 0 && (
          <div className="link-orders">
            {ordini.map((order) => (
              <label key={order.name}>
                <input
                  type="checkbox"
                  checked={file.ordini.includes(order.name)}
                  onChange={() => onToggle(order.name)}
                />
                {orderTitle(order)}
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="file-actions">
        <Scarica name={file.name} />
        <Elimina name={file.name} busy={deleting} onDelete={onDelete} />
        <span className={`badge ${file.kind}`}>{DOC_KIND_LABEL[file.kind]}</span>
      </div>
    </article>
  );
}
