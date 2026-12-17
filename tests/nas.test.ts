import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CodiciNonValidi,
  decidi,
  leggiRispostaCerca,
  nomeEsatto,
  normalizzaCodici,
  unisciVariante,
  varianteCommessa,
  type NasFile,
} from "@/lib/nasesito";
import { cerca, NasErrore, salute, scaricaFile } from "@/lib/nas";

const R001324 = {
  codice: "R001324",
  trovati: 4,
  pdf: 2,
  migliore: {
    sorgente: "disegni-commessa",
    nome: "R001324.PDF",
    estensione: ".pdf",
    bytes: 189238,
    modificato: "2020-08-29 11:17",
    percorso:
      "\\\\nas01\\Ufficio tecnico\\01 - ARCHIVIO UFF-TECNICO\\05 - DISEGNI COSTRUTTIVI (PER COMMESSA)\\Disegni per commessa\\941-GARNICA PLYWOOD-GARNICA PLYWOOD-VALENCIA-202\\AZ0924 R006732\\DV06926\\Turned Parts\\R001324.PDF",
  },
};
const R001788 = {
  codice: "R001788",
  trovati: 1,
  pdf: 0,
  migliore: {
    sorgente: "backup-old",
    nome: "R001788.DWG",
    estensione: ".dwg",
    bytes: 50000,
    modificato: "1998-03-02 09:00",
    percorso: "\\\\nas01\\Archivio Disegni\\Backup old drawings\\R001788.DWG",
  },
};
const R999999 = { codice: "R999999", trovati: 0, pdf: 0, migliore: null };

function file(over: Partial<NasFile>): NasFile {
  return {
    sorgente: "archivio-root",
    nome: "X.pdf",
    estensione: ".pdf",
    bytes: 1000,
    modificato: "2024-01-01 10:00",
    percorso: "\\\\nas01\\Archivio Disegni\\X.pdf",
    ...over,
  };
}

describe("normalizzaCodici", () => {
  it("pulisce, mette in maiuscolo e toglie i doppioni", () => {
    expect(normalizzaCodici(["r001324", " R001324 ", "BF1510C"])).toEqual(["R001324", "BF1510C"]);
    expect(normalizzaCodici("R001324, R001323;IT00126COC00104")).toEqual([
      "R001324",
      "R001323",
      "IT00126COC00104",
    ]);
  });
  it("rifiuta codici non validi, vuoti o troppi", () => {
    expect(() => normalizzaCodici(["R00/../x"])).toThrow(CodiciNonValidi);
    expect(() => normalizzaCodici(["ab"])).toThrow(CodiciNonValidi);
    expect(() => normalizzaCodici([])).toThrow(CodiciNonValidi);
    expect(() => normalizzaCodici(Array.from({ length: 51 }, (_, i) => `R${100000 + i}`))).toThrow(/50/);
  });
});

describe("leggiRispostaCerca", () => {
  it("tratta sempre la risposta come array", () => {
    expect(leggiRispostaCerca(R001324)).toHaveLength(1);
    expect(leggiRispostaCerca([R001324, R001788, R999999]).map((r) => r.codice)).toEqual([
      "R001324",
      "R001788",
      "R999999",
    ]);
    expect(leggiRispostaCerca(null)).toEqual([]);
  });
  it("normalizza l'estensione e tiene migliore null", () => {
    const [a, , c] = leggiRispostaCerca([R001324, R001788, R999999]);
    expect(a.migliore?.estensione).toBe(".pdf");
    expect(c.migliore).toBeNull();
  });
});

describe("nomeEsatto", () => {
  it("accetta il codice e le revisioni, non le famiglie", () => {
    expect(nomeEsatto("R001324.PDF", "R001324")).toBe(true);
    expect(nomeEsatto("DV138493-V01.pdf", "DV138493")).toBe(true);
    expect(nomeEsatto("R005276-006-01.pdf", "R005276")).toBe(false);
    expect(nomeEsatto("R0013245.pdf", "R001324")).toBe(false);
  });
});

describe("decidi", () => {
  it("PDF esatto → trovato e importato", () => {
    const d = decidi(leggiRispostaCerca([R001324])[0]);
    expect(d.stato).toBe("trovato");
    expect(d.daImportare.map((f) => f.nome)).toEqual(["R001324.PDF"]);
    expect(d.messaggio).toMatch(/4 copie/);
  });
  it("solo DWG → non importa", () => {
    const d = decidi(leggiRispostaCerca([R001788])[0]);
    expect(d.stato).toBe("solo-dwg");
    expect(d.daImportare).toEqual([]);
    expect(d.messaggio).toMatch(/solo DWG/);
  });
  it("non trovato", () => {
    const d = decidi(leggiRispostaCerca([R999999])[0]);
    expect(d.stato).toBe("non-trovato");
    expect(d.daImportare).toEqual([]);
  });
  it("famiglia senza file esatto → da scegliere", () => {
    const d = decidi({
      codice: "R005276",
      trovati: 1442,
      pdf: 1400,
      migliore: file({ nome: "R005276-006-01.pdf" }),
    });
    expect(d.stato).toBe("da-scegliere");
    expect(d.daImportare).toEqual([]);
  });
  it("distinta per commessa: il prefisso basta", () => {
    const d = decidi({
      codice: "BF1510C",
      trovati: 1,
      pdf: 0,
      migliore: file({ sorgente: "distinte", nome: "BF1510C-R007887.xlsx", estensione: ".xlsx" }),
    });
    expect(d.stato).toBe("trovato");
    expect(d.daImportare[0].nome).toBe("BF1510C-R007887.xlsx");
  });
  it("commessa: prende la distinta, non il PDF dello schema", () => {
    const d = decidi({
      codice: "BB2669C",
      trovati: 3,
      pdf: 2,
      migliore: file({ sorgente: "disegni-commessa", nome: "BB2669C-TN003118.pdf", modificato: "2025-01-21 13:24" }),
      occorrenze: [
        file({ sorgente: "disegni-commessa", nome: "BB2669C-TN003118.pdf", modificato: "2025-01-21 13:24", percorso: "pdf" }),
        file({ sorgente: "distinte", nome: "BB2669C-TN003118.xlsx", estensione: ".xlsx", modificato: "2025-01-21 13:22", percorso: "xlsx" }),
        file({ sorgente: "disegni-commessa", nome: "SCHEME BB2669C TN003118.pdf", percorso: "schema" }),
      ],
    });
    expect(d.stato).toBe("trovato");
    expect(d.daImportare.map((f) => f.percorso)).toEqual(["xlsx"]);
  });
  it("commessa senza C: usa la distinta trovata con la variante BF0779C", () => {
    expect(varianteCommessa("BF0779")).toBe("BF0779C");
    expect(varianteCommessa("BF0779C")).toBeNull();
    expect(varianteCommessa("R001324")).toBeNull();
    const distinta = file({
      sorgente: "distinte",
      nome: "BF0779C-R007860 - Rev.1.xlsx",
      estensione: ".xlsx",
      percorso: "distinta",
    });
    const r = unisciVariante(
      { codice: "BF0779", trovati: 0, pdf: 0, migliore: null, occorrenze: [] },
      { codice: "BF0779C", trovati: 1, pdf: 0, migliore: distinta, occorrenze: [distinta] },
      "BF0779"
    );
    const d = decidi(r);
    expect(d.stato).toBe("trovato");
    expect(d.codice).toBe("BF0779");
    expect(d.daImportare.map((f) => f.percorso)).toEqual(["distinta"]);
  });
  it("ordine: importa motor list e sensor list più recenti", () => {
    const d = decidi({
      codice: "IT00126COC00104",
      trovati: 3,
      pdf: 0,
      migliore: null,
      occorrenze: [
        file({ sorgente: "motor-list", nome: "1086-IT00126COC00104-ML.xlsx", estensione: ".xlsx", modificato: "2024-01-01 10:00", percorso: "a" }),
        file({ sorgente: "motor-list", nome: "1086-IT00126COC00104-ML.xlsx", estensione: ".xlsx", modificato: "2025-01-01 10:00", percorso: "b" }),
        file({ sorgente: "sensor-list", nome: "1086-IT00126COC00104-SL.xlsx", estensione: ".xlsx", percorso: "c" }),
      ],
    });
    expect(d.stato).toBe("trovato");
    expect(d.daImportare.map((f) => f.percorso)).toEqual(["b", "c"]);
  });
  it("copia scelta: solo se il NAS la restituisce per quel codice", () => {
    const occorrenze = [
      file({ nome: "R001330.pdf", percorso: "uno", modificato: "2023-01-01 10:00" }),
      file({ nome: "R001330.pdf", percorso: "due", modificato: "2021-01-01 10:00" }),
    ];
    const r = { codice: "R001330", trovati: 2, pdf: 2, migliore: occorrenze[0], occorrenze };
    expect(decidi(r, "due").daImportare[0].percorso).toBe("due");
    const falso = decidi(r, "\\\\nas01\\altro\\segreto.pdf");
    expect(falso.stato).toBe("errore");
    expect(falso.daImportare).toEqual([]);
  });
});

describe("client nas", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    process.env.NAS_URL = "https://gateway.example/";
    process.env.NAS_API_KEY = "segreta";
    delete process.env.CF_ACCESS_CLIENT_ID;
    delete process.env.CF_ACCESS_CLIENT_SECRET;
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it("cerca: URL, header e risposta come array", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(R001324), { status: 200 }));
    const out = await cerca(["R001324", "R001323"], { tutti: true });
    expect(out).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://gateway.example/cerca?q=R001324%2CR001323&tutti=1");
    expect(init.headers["X-Api-Key"]).toBe("segreta");
    expect(init.headers["CF-Access-Client-Id"]).toBeUndefined();
  });

  it("aggiunge gli header Cloudflare Access se configurati", async () => {
    process.env.CF_ACCESS_CLIENT_ID = "id";
    process.env.CF_ACCESS_CLIENT_SECRET = "sec";
    fetchMock.mockResolvedValue(new Response("[]", { status: 200 }));
    await cerca(["R001324"]);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers["CF-Access-Client-Id"]).toBe("id");
    expect(init.headers["CF-Access-Client-Secret"]).toBe("sec");
  });

  it("errori tipizzati: 401, 403, 404, offline", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(cerca(["R001324"])).rejects.toMatchObject({ tipo: "chiave" });
    fetchMock.mockResolvedValueOnce(new Response("", { status: 403 }));
    await expect(scaricaFile("x")).rejects.toMatchObject({ tipo: "vietato" });
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(scaricaFile("x")).rejects.toMatchObject({ tipo: "non-trovato" });
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    const err = await cerca(["R001324"]).catch((e) => e);
    expect(err).toBeInstanceOf(NasErrore);
    expect(err.tipo).toBe("offline");
    expect(err.message).not.toContain("segreta");
  });

  it("scaricaFile passa il percorso codificato e restituisce i byte", async () => {
    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "application/pdf" } })
    );
    const out = await scaricaFile("\\\\nas01\\a b\\R001324.PDF");
    expect(out.data).toEqual(Buffer.from([1, 2, 3]));
    expect(out.contentType).toBe("application/pdf");
    expect(fetchMock.mock.calls[0][0]).toBe("https://gateway.example/file?p=%5C%5Cnas01%5Ca%20b%5CR001324.PDF");
  });

  it("non configurato → errore senza chiamare la rete", async () => {
    delete process.env.NAS_URL;
    await expect(cerca(["R001324"])).rejects.toMatchObject({ tipo: "non-configurato" });
    expect(await salute()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("commesseNelTesto", () => {
  it("trova le commesse citate, anche dentro commessa-disegno, senza doppioni", async () => {
    const { commesseNelTesto } = await import("@/lib/nasesito");
    expect(
      commesseNelTesto([
        "",
        "Fwd: {105897340} Screw conveyor CR400S - Request for quotation",
        "machine AU0570C, drawing C008156; old job BF0779 and BF0779C, see BE1134C-R007622",
      ])
    ).toEqual(["AU0570C", "BF0779", "BE1134C"]);
  });

  it("un disegno di due lettere e quattro cifre non è una commessa", async () => {
    const { commesseNelTesto, COMMESSA_RE } = await import("@/lib/nasesito");
    expect(commesseNelTesto(["CR1548 e DV126707 e R001324"])).toEqual([]);
    expect(COMMESSA_RE.test("AA1107C")).toBe(true);
    expect(COMMESSA_RE.test("BE2698")).toBe(true);
    expect(COMMESSA_RE.test("CR1548")).toBe(false);
  });

  it("matricole staccate o senza C, ma non frasi qualunque", async () => {
    const { commesseNelTesto } = await import("@/lib/nasesito");
    expect(commesseNelTesto(["our machine serial BA 0985 C and AB-1234"])).toEqual(["BA0985C", "AB1234"]);
    expect(commesseNelTesto(["delivered at 2000 rpm, see as 1234"])).toEqual([]);
    expect(commesseNelTesto(["Matr. aa1107c"])).toEqual(["AA1107C"]);
  });

  it("al massimo 4 commesse", async () => {
    const { commesseNelTesto } = await import("@/lib/nasesito");
    expect(commesseNelTesto(["BA0001C BA0002C BA0003C BA0004C BA0005C"])).toHaveLength(4);
  });
});
