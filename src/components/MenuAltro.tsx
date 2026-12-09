"use client";

import { useEffect, useRef, useState } from "react";

export interface VoceMenu {
  label: string;
  onSelect: () => void;
  pericolosa?: boolean;
  disabled?: boolean;
}

/** Menu "⋯" per le azioni secondarie (es. Elimina), così non stanno accanto a quelle frequenti. */
export default function MenuAltro({ voci, etichetta }: { voci: VoceMenu[]; etichetta: string }) {
  const [aperto, setAperto] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!aperto) return;
    const chiudi = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") setAperto(false);
        return;
      }
      if (!ref.current?.contains(event.target as Node)) setAperto(false);
    };
    document.addEventListener("mousedown", chiudi);
    document.addEventListener("keydown", chiudi);
    return () => {
      document.removeEventListener("mousedown", chiudi);
      document.removeEventListener("keydown", chiudi);
    };
  }, [aperto]);

  return (
    <div className="menu-altro" ref={ref} onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        aria-label={etichetta}
        title={etichetta}
        aria-haspopup="menu"
        aria-expanded={aperto}
        onClick={() => setAperto((v) => !v)}
      >
        ⋯
      </button>
      {aperto && (
        <div className="menu-pop" role="menu">
          {voci.map((voce) => (
            <button
              key={voce.label}
              type="button"
              role="menuitem"
              className={voce.pericolosa ? "danger-item" : undefined}
              disabled={voce.disabled}
              onClick={() => {
                setAperto(false);
                voce.onSelect();
              }}
            >
              {voce.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
