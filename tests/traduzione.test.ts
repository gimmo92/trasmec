import { describe, expect, it } from "vitest";
import { traduciTesto } from "@/lib/claudeoffer";

describe("traduciTesto (glossario senza Claude)", () => {
  it("traduce i termini italiani frequenti e lascia codici e misure", () => {
    expect(traduciTesto("Cuscinetto Radiale 22220CC")).toBe("Radial bearing 22220CC");
    expect(traduciTesto("Ralla per Cuscinetto Assiale U220")).toBe("Thrust bearing washer U220");
    expect(traduciTesto("Anello Tenuta 70/100/12")).toBe("Seal ring 70/100/12");
    expect(traduciTesto("Explosion proof door PORTELL 620X820")).toBe("Explosion proof door 620X820");
  });
  it("con inglese e italiano insieme tiene l'inglese", () => {
    expect(
      traduciTesto("Fire sprinkler Minimax MXD-SDT-ELM-K40 Spruzzatore antincendio Minimax MXD-SDT-ELM-K40")
    ).toBe("Fire sprinkler Minimax MXD-SDT-ELM-K40");
  });
});

import { snlSnhVariants } from "@/lib/sparecatalog";
describe("snlSnhVariants", () => {
  it("i flangiati FNL della distinta cercano FNH nel listino", () => {
    expect(snlSnhVariants("FNL522B")).toContain("FNH522B");
  });
});
