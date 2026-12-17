import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  idValido,
  leggiRispostaSimili,
  MAX_TERMINI,
  terminiPerSimili,
  terminiRicerca,
  unisciRisultati,
  calcolaMatch,
  type OffertaSimile,
} from "@/lib/offertesimili";
import { cercaOfferteSimili, NasErrore, offerteSimili, scaricaOfferta } from "@/lib/nas";

describe("terminiRicerca", () => {
  it("mette prima i codici e toglie le parole vuote", () => {
    const t = terminiRicerca([
      "TK35HPC",
      "BE1134C-R007622",
      "Fwd: {103886885} Request for quotation - upper bend",
      "UPPER BEND 45° FOR TK35HPC STD E05",
    ]);
    expect(t.slice(0, 2)).toEqual(["TK35HPC", "BE1134C-R007622"]);
    expect(t).toContain("upper");
    expect(t).toContain("bend");
    expect(t).not.toContain("request");
    expect(t).not.toContain("for");
    expect(t).not.toContain("fwd");
    // Il numero ticket (solo cifre) non serve: le offerte vecchie hanno altri ticket.
    expect(t).not.toContain("103886885");
  });

  it("niente doppioni, senza accenti, al massimo MAX_TERMINI", () => {
    const t = terminiRicerca(["Albero coclea Ø950 sinistro", "ALBERO COCLEA", "più"]);
    expect(t.filter((x) => x === "albero")).toHaveLength(1);
    expect(t).not.toContain("piu");
    const tanti = terminiRicerca([Array.from({ length: 80 }, (_, i) => `parola${"x".repeat(i % 5)}abc${i}`).join(" ")]);
    expect(tanti.length).toBeLessThanOrEqual(MAX_TERMINI);
  });

  it("parole col trattino che non sono codici si spezzano", () => {
    expect(terminiRicerca(["left-hand spirals"])).toEqual(["left", "hand", "spirals"]);
  });
});

describe("terminiPerSimili", () => {
  it("commessa (con la variante C) prima, poi i pezzi, mai il cliente", () => {
    const t = terminiPerSimili({
      commesse: ["BF0779"],
      componenti: ["Kronospan drive sprocket", "conveyor chain"],
      escludi: ["KRONOSPAN UA LLC"],
    });
    expect(t.slice(0, 2)).toEqual(["BF0779", "BF0779C"]);
    expect(t).toEqual(expect.arrayContaining(["drive", "sprocket", "conveyor", "chain"]));
    expect(t).not.toContain("kronospan");
  });
});

describe("unisciRisultati", () => {
  const o = (id: string): OffertaSimile => ({
    id: `${id}.pdf`, nome: `${id}.pdf`, numero: id, revisione: "", cliente: "", data: "", ticket: "", modificato: "", punteggio: 1, estratto: "", trovati: [], macchine: [],
  });
  it("prima la stessa commessa, senza doppioni", () => {
    const r = unisciRisultati([o("A")], [o("B"), o("A"), o("C")], 10);
    expect(r.map((x) => x.numero)).toEqual(["A", "B", "C"]);
    expect(r[0].stessaCommessa).toBe(true);
    expect(r[1].stessaCommessa).toBeUndefined();
  });
});

describe("calcolaMatch e conPunteggio", () => {
  const termini = ["BF0779", "BF0779C", "C008156", "drive", "sprocket", "chain"];

  it("commessa metà, pezzi l'altra metà; i codici pesano il doppio", () => {
    // pezzi: C008156 (2) + drive, sprocket, chain (1+1+1) = 5; trovati sprocket+chain = 2/5
    const m = calcolaMatch(termini, ["BF0779C", "sprocket", "chain"]);
    expect(m.percentuale).toBe(70);
    expect(m.commesse).toEqual(["BF0779C"]);
    expect(m.parole).toEqual(["sprocket", "chain"]);
    expect(calcolaMatch(termini, termini).percentuale).toBe(100);
    expect(calcolaMatch(termini, ["C008156"]).percentuale).toBe(20);
  });

  it("senza commessa nella ricerca contano solo i pezzi", () => {
    expect(calcolaMatch(["screw", "shaft", "C008516"], ["screw", "shaft"]).percentuale).toBe(50);
  });

  it("senza trovati dal gateway li ricava dall'estratto, e ordina per percentuale", async () => {
    const { conPunteggio } = await import("@/lib/offertesimili");
    const base = { revisione: "", cliente: "", data: "", ticket: "", modificato: "", punteggio: 1, trovati: [] as string[], macchine: [] };
    const r = conPunteggio(["screw", "shaft", "bearing"], [
      { ...base, id: "A.pdf", nome: "A.pdf", numero: "A", estratto: "BEARING UCF 212" },
      { ...base, id: "B.pdf", nome: "B.pdf", numero: "B", estratto: "SCREW SHAFT Ø950 WITH LEFT SPIRALS" },
    ]);
    expect(r.map((x) => [x.numero, x.percentuale])).toEqual([
      ["B", 67],
      ["A", 33],
    ]);
    expect(r[0].trovati).toEqual(["screw", "shaft"]);
  });
});

describe("macchine dell'offerta", () => {
  it("legge modello e matricola dalla riga blu dell'estratto", async () => {
    const { leggiMacchine } = await import("@/lib/offertesimili");
    expect(leggiMacchine(undefined, "SPARE PARTS FOR TKK24 BRZ STD-V\nBA0985C-R006769\nOPTION A: KIT OF SECTORS")).toEqual([
      { matricola: "BA0985C", modello: "TKK24 BRZ STD-V" },
    ]);
    expect(leggiMacchine([{ matricola: "bf1510c", modello: "TK35HPC" }], "")).toEqual([
      { matricola: "BF1510C", modello: "TK35HPC" },
    ]);
    expect(leggiMacchine(undefined, "KIT-SET-R10-P142 A004023")).toEqual([]);
  });
});

describe("idValido", () => {
  it("accetta solo PDF relativi alla cartella offerte", () => {
    expect(idValido("2026\\IT00126SPO00929R00.pdf")).toBe(true);
    expect(idValido("IT00126SPO00929R00.pdf")).toBe(true);
    expect(idValido("..\\..\\segreto.pdf")).toBe(false);
    expect(idValido("\\\\nas01\\x\\a.pdf")).toBe(false);
    expect(idValido("C:\\a.pdf")).toBe(false);
    expect(idValido("a.exe")).toBe(false);
    expect(idValido(42)).toBe(false);
  });
});

describe("leggiRispostaSimili", () => {
  it("legge i risultati e scarta id non validi", () => {
    const esito = leggiRispostaSimili({
      indicizzate: 5400,
      aggiornato: "2026-12-17T02:00:00Z",
      risultati: [
        { id: "2026\\IT00126SPO00929R00.pdf", nome: "IT00126SPO00929R00.pdf", cliente: "KRONOSPAN S.L.", punteggio: "7.5" },
        { id: "../fuori.pdf", nome: "x" },
        null,
      ],
    });
    expect(esito.indicizzate).toBe(5400);
    expect(esito.risultati).toHaveLength(1);
    expect(esito.risultati[0]).toMatchObject({ numero: "IT00126SPO00929", cliente: "KRONOSPAN S.L.", punteggio: 7.5 });
  });
});

describe("gateway /offerte", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubEnv("NAS_URL", "https://nas.example/");
    vi.stubEnv("NAS_API_KEY", "k");
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("manda i termini separati da spazio e il numero di risultati", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ risultati: [] }), { status: 200 }));
    await offerteSimili(["TK35HPC", "upper", "bend"], 99);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toBe("https://nas.example/offerte/simili?q=TK35HPC%20upper%20bend&n=20");
    expect(fetchMock.mock.calls[0][1].headers["X-Api-Key"]).toBe("k");
  });

  it("senza termini non chiama il gateway", async () => {
    expect((await offerteSimili([])).risultati).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("endpoint assente sul gateway → non-trovato", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 404 }));
    await expect(offerteSimili(["x123"])).rejects.toMatchObject({ tipo: "non-trovato" });
  });

  it("cercaOfferteSimili: prima la ricerca per commessa, poi quella completa", async () => {
    const risposta = (ids: string[]) =>
      new Response(JSON.stringify({ risultati: ids.map((id) => ({ id: `${id}.pdf`, nome: `${id}.pdf` })) }), { status: 200 });
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("chain") ? risposta(["ALTRA", "STESSA"]) : risposta(["STESSA"])
    );
    const esito = await cercaOfferteSimili(["BF0779", "BF0779C", "chain"]);
    expect(String(fetchMock.mock.calls.find((c) => !String(c[0]).includes("chain"))?.[0])).toContain("q=BF0779%20BF0779C&");
    expect(esito.risultati.map((r) => [r.numero, Boolean(r.stessaCommessa)])).toEqual([
      ["STESSA", true],
      ["ALTRA", false],
    ]);
  });

  it("scaricaOfferta rifiuta id fuori cartella senza chiamare il gateway", async () => {
    await expect(scaricaOfferta("../../a.pdf")).rejects.toBeInstanceOf(NasErrore);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
