import { describe, expect, it } from "vitest";
import { beltLengthFromText } from "@/lib/offer";

describe("beltLengthFromText", () => {
  it("legge lo sviluppo della scheda tappeto senza unità", () => {
    expect(beltLengthFromText("Sviluppo / Development: 31 m *\nAnello aperto")).toBe("31");
    expect(beltLengthFromText("Development: 42,5 m")).toBe("42,5");
  });
  it("non confonde il titolo «Sviluppo tappeto TN003377»", () => {
    expect(beltLengthFromText("Sviluppo tappeto TN003377\nBelt development TN003377")).toBeNull();
  });
});
