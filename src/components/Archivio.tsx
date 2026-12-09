"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import CaricaDocumenti from "@/components/CaricaDocumenti";
import MenuAltro from "@/components/MenuAltro";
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

function formatData(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("it-IT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCaricato(iso: string): string {
  const when = formatData(iso);
  return when ? `caricato il ${when}` : "";
}

function downloadHref(name: string): string {
  return `/api/documenti/download?name=${encodeURIComponent(name)}`;
}

function Scarica({ name }: { name: string }) {
  return (
    <a className="scarica" href={downloadHref(name)} download={name} onClick={(event) => event.stopPropagation()}>
      Scarica
    </a>
  );
}

function AltreAzioni({
  name,
  busy,
  onDelete,
}: {
  name: string;
  busy: boolean;
  onDelete: (name: string) => void;
}) {
  return (
    <MenuAltro
      etichetta={`Altre azioni per ${name}`}
      voci={[{ label: busy ? "Elimino…" : "Elimina…", pericolosa: true, disabled: busy, onSelect: () => onDelete(name) }]}
    />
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

function cerca(testo: string, ...campi: (string | undefined)[]): boolean {
  const q = testo.trim().toLowerCase();
  if (!q) return true;
  return campi.some((campo) => campo?.toLowerCase().includes(q));
}

export default function Archivio() {
  const [ordini, setOrdini] = useState<DocumentoFile[]>([]);
  const [distinte, setDistinte] = useState<ArchivioDistinta[]>([]);
  const [generali, setGenerali] = useState<DocumentoFile[]>([]);
  const [altri, setAltri] = useState<DocumentoFile[]>([]);
  const [cloud, setCloud] = useState(false);
  const [query, setQuery] = useState("");
  const [selezionata, setSelezionata] = useState("");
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

  const reloadSafe = useCallback(async () => {
    try {
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [reload]);

  useEffect(() => {
    reload()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [reload]);

  const contaCollegate = useMemo(() => {
    const conta = new Map<string, number>();
    for (const file of distinte) for (const name of file.ordini) conta.set(name, (conta.get(name) ?? 0) + 1);
    return conta;
  }, [distinte]);

  const ordiniVisibili = useMemo(
    () =>
      ordini.filter((order) => cerca(query, order.name, order.code, ...(order.codes ?? []))),
    [ordini, query]
  );
  const ordineScelto = ordini.find((order) => order.name === selezionata) ?? null;
  const loose = useMemo(() => distinte.filter((file) => file.ordini.length === 0), [distinte]);

  async function salvaCollegamenti(file: ArchivioDistinta, next: string[]): Promise<boolean> {
    if (ordini.length > 0 && next.length === 0) {
      setError("Ogni file va collegato ad almeno un'offerta");
      return false;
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
      setError(String(data.error || "Collegamenti non salvati"));
      return false;
    }
    return true;
  }

  async function deleteFile(name: string) {
    if (!window.confirm(`Eliminare «${name}»? Il file viene tolto dall'archivio e non si può recuperare.`)) return;
    setError("");
    setDeleting(name);
    try {
      const res = await fetch(`/api/documenti?name=${encodeURIComponent(name)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(data.error || "Errore di eliminazione"));
      if (selezionata === name) setSelezionata("");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting("");
    }
  }

  const card = (file: ArchivioDistinta, key: string) => (
    <DistintaCard
      key={key}
      file={file}
      ordini={ordini}
      deleting={deleting === file.name}
      onSave={(next) => salvaCollegamenti(file, next)}
      onDelete={deleteFile}
    />
  );

  return (
    <div className="archivio">
      <div className="archivio-head">
        <div>
          <h2>Archivio</h2>
          <p className="hint">
            {section === "generali"
              ? "Spare part list, info spare parts, calcolo costo catene e listini YPRI valgono per tutte le offerte. Se carichi una nuova spare part list o info spare parts, sostituisce quella già presente."
              : "Carica offerte, distinte e liste motori/sensori. Ogni file si collega da solo alle offerte che citano le sue commesse; puoi cambiare i collegamenti a mano."}
          </p>
        </div>
      </div>

      <CaricaDocumenti cloud={cloud} onUploaded={reloadSafe} />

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
          {!loading && ordini.length === 0 ? (
            <p className="hint">Nessuna offerta. Carica il PDF dell&apos;offerta per raggruppare le distinte.</p>
          ) : (
            <>
              <div className="offerte-tools">
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Cerca per file o commessa"
                  aria-label="Cerca offerte"
                />
                <span className="field-help">
                  {ordiniVisibili.length} di {ordini.length}
                </span>
              </div>
              <table className="offerte-table">
                <thead>
                  <tr>
                    <th>File</th>
                    <th>Caricato il</th>
                    <th className="num">Distinte collegate</th>
                    <th className="azioni">
                      <span className="sr-only">Azioni</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ordiniVisibili.map((order) => (
                    <tr
                      key={order.name}
                      className={selezionata === order.name ? "on" : undefined}
                      onClick={() => setSelezionata((cur) => (cur === order.name ? "" : order.name))}
                      aria-selected={selezionata === order.name}
                    >
                      <td className="file">
                        {order.name}
                        {orderCodesLabel(order) ? <div className="field-help">{orderCodesLabel(order)}</div> : null}
                      </td>
                      <td className="when">{formatData(order.modified)}</td>
                      <td className="num">{contaCollegate.get(order.name) ?? 0}</td>
                      <td className="azioni">
                        <div>
                          <Scarica name={order.name} />
                          <AltreAzioni name={order.name} busy={deleting === order.name} onDelete={deleteFile} />
                        </div>
                      </td>
                    </tr>
                  ))}
                  {ordiniVisibili.length === 0 && (
                    <tr>
                      <td colSpan={4} className="field-help">
                        Nessuna offerta corrisponde alla ricerca.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </>
          )}

          {ordineScelto ? (
            <section className="order-group">
              <div className="order-title">
                <h3>{ordineScelto.name}</h3>
                <button type="button" className="link" onClick={() => setSelezionata("")}>
                  Chiudi
                </button>
              </div>
              <p className="hint">
                {formatCaricato(ordineScelto.modified)} · {formatSize(ordineScelto.sizeBytes)}
                {orderCodesLabel(ordineScelto) ? ` · ${orderCodesLabel(ordineScelto)}` : ""}
              </p>
              <RecuperaNas
                key={ordineScelto.name}
                codiciIniziali={codiciNas(ordineScelto)}
                onImportati={reloadSafe}
              />
              {distinte.filter((file) => file.ordini.includes(ordineScelto.name)).length === 0 && (
                <p className="hint">Nessun file collegato a questa offerta.</p>
              )}
              {distinte
                .filter((file) => file.ordini.includes(ordineScelto.name))
                .map((file) => card(file, `${ordineScelto.name}:${file.name}`))}
            </section>
          ) : (
            ordini.length > 0 && (
              <p className="hint">
                Clicca un&apos;offerta nella tabella per vedere i file collegati e recuperare dal NAS quelli
                mancanti.
              </p>
            )
          )}

          {loose.length > 0 && (
            <section className="order-group">
              <h3>Senza offerta ({loose.length})</h3>
              <p className="hint">Collegali a un&apos;offerta con «Modifica collegamenti».</p>
              {loose.map((file) => card(file, file.name))}
            </section>
          )}

          {altri.length > 0 && (
            <section className="order-group">
              <h3>Altri documenti ({altri.length})</h3>
              {altri.map((file) => (
                <div key={file.name} className="distinta-card static">
                  <div>
                    <div className="name">{file.name}</div>
                    <div className="sub">
                      {formatSize(file.sizeBytes)} · {formatCaricato(file.modified)}
                    </div>
                  </div>
                  <div className="file-actions">
                    <span className={`badge ${file.kind}`}>{DOC_KIND_LABEL[file.kind]}</span>
                    <Scarica name={file.name} />
                    <AltreAzioni name={file.name} busy={deleting === file.name} onDelete={deleteFile} />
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
              <span className={`badge ${file.kind}`}>{DOC_KIND_LABEL[file.kind]}</span>
              <Scarica name={file.name} />
              <AltreAzioni name={file.name} busy={deleting === file.name} onDelete={onDelete} />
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
  onSave,
  onDelete,
}: {
  file: ArchivioDistinta;
  ordini: DocumentoFile[];
  deleting: boolean;
  onSave: (next: string[]) => Promise<boolean>;
  onDelete: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);

  return (
    <article className="distinta-card">
      <div>
        <div className="name">{file.name}</div>
        <div className="sub">
          {file.kind === "distinta" && file.code ? `${file.code} · ` : ""}
          {file.kind !== "distinta" && file.codes?.length ? `${file.codes.length} commesse · ` : ""}
          {formatSize(file.sizeBytes)} · {formatCaricato(file.modified)}
          {file.manual ? " · collegamenti modificati a mano" : ""}
        </div>
        {ordini.length > 0 && (
          <div className="collegata">
            {file.ordini.length ? (
              <span>
                Collegata a: <strong>{file.ordini.join(", ")}</strong> ({file.ordini.length})
              </span>
            ) : (
              <span>Non collegata a nessuna offerta</span>
            )}
            {!editing && (
              <button type="button" className="link" onClick={() => setEditing(true)}>
                Modifica collegamenti
              </button>
            )}
          </div>
        )}
        {editing && (
          <ModificaCollegamenti
            ordini={ordini}
            iniziali={file.ordini}
            onCancel={() => setEditing(false)}
            onSave={async (next) => {
              if (await onSave(next)) setEditing(false);
            }}
          />
        )}
      </div>
      <div className="file-actions">
        <span className={`badge ${file.kind}`}>{DOC_KIND_LABEL[file.kind]}</span>
        <Scarica name={file.name} />
        <AltreAzioni name={file.name} busy={deleting} onDelete={onDelete} />
      </div>
    </article>
  );
}

function ModificaCollegamenti({
  ordini,
  iniziali,
  onCancel,
  onSave,
}: {
  ordini: DocumentoFile[];
  iniziali: string[];
  onCancel: () => void;
  onSave: (next: string[]) => Promise<void>;
}) {
  const [scelti, setScelti] = useState<Set<string>>(() => new Set(iniziali));
  const [filtro, setFiltro] = useState("");
  const [saving, setSaving] = useState(false);
  const visibili = ordini.filter((order) => cerca(filtro, order.name, ...(order.codes ?? [])));
  const vuoto = scelti.size === 0;

  return (
    <div className="collega-pop">
      <input
        type="search"
        value={filtro}
        onChange={(e) => setFiltro(e.target.value)}
        placeholder="Cerca offerta"
        aria-label="Cerca offerta da collegare"
        autoFocus
      />
      <div className="collega-list">
        {visibili.map((order) => (
          <label key={order.name}>
            <input
              type="checkbox"
              checked={scelti.has(order.name)}
              onChange={() =>
                setScelti((prev) => {
                  const next = new Set(prev);
                  if (next.has(order.name)) next.delete(order.name);
                  else next.add(order.name);
                  return next;
                })
              }
            />
            {order.name}
          </label>
        ))}
        {visibili.length === 0 && <span className="field-help">Nessuna offerta trovata.</span>}
      </div>
      <div className="collega-actions">
        <span className="field-help" style={{ marginRight: "auto" }}>
          {vuoto ? "Scegli almeno un'offerta" : `${scelti.size} selezionate`}
        </span>
        <button type="button" onClick={onCancel} disabled={saving}>
          Annulla
        </button>
        <button
          type="button"
          className="primary"
          disabled={saving || vuoto}
          onClick={async () => {
            setSaving(true);
            try {
              // Ordine dell'elenco offerte, per non cambiare i collegamenti solo per l'ordine dei clic.
              await onSave(ordini.map((o) => o.name).filter((name) => scelti.has(name)));
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "Salvo…" : "Salva"}
        </button>
      </div>
    </div>
  );
}
