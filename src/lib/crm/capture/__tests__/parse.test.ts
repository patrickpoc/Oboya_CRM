import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCard } from "../parse";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");

describe("parseCard", () => {
  it("parses a Brazilian card", () => {
    const { fields, confidence } = parseCard(fixture("br.txt"), { defaultCountry: "US" });
    expect(fields).toMatchObject({
      firstName: "Maria",
      lastName: "Souza",
      title: "Diretora Comercial",
      company: "Flores Agro Ltda.",
      email: "maria.souza@floresagro.com.br",
      phone: "+55 11 3333-4444",
      mobile: "+55 11 99999-8888",
      website: "www.floresagro.com.br",
      registration: "12.345.678/0001-90",
      postalCode: "01310-100",
      city: "São Paulo",
      state: "SP",
      country: "BR",
    });
    expect(fields.street).toContain("Paulista");
    expect(confidence.country).toBe("high");
    expect(confidence.company).toBe("high");
  });

  it("parses a South African card", () => {
    const { fields } = parseCard(fixture("za.txt"));
    expect(fields).toMatchObject({
      firstName: "John",
      lastName: "Dlamini",
      title: "Sales Manager",
      company: "Highveld Seeds (Pty) Ltd",
      email: "john@highveldseeds.co.za",
      phone: "+27 12 345 6789",
      website: "www.highveldseeds.co.za",
      city: "Centurion",
      postalCode: "0157",
      country: "ZA",
    });
  });

  it("parses a US card", () => {
    const { fields } = parseCard(fixture("us.txt"));
    expect(fields).toMatchObject({
      firstName: "Sarah",
      lastName: "Johnson",
      title: "Regional Director",
      company: "Lone Star Farms Inc.",
      email: "sarah.johnson@lonestarfarms.com",
      phone: "+1 (512) 555-0100",
      website: "lonestarfarms.com",
      city: "Austin",
      state: "TX",
      postalCode: "78701",
      country: "US",
    });
    expect(fields.street).toContain("Main Street");
  });

  it("parses a Chinese card", () => {
    const { fields } = parseCard(fixture("cn.txt"));
    expect(fields).toMatchObject({
      lastName: "张",
      firstName: "伟",
      title: "总经理",
      company: "上海奥博亚农业科技有限公司",
      email: "zhang.wei@oboya.cn",
      mobile: "+86 138 0013 8000",
      phone: "+86 21 5888 1234",
      city: "上海市",
      country: "CN",
    });
  });

  it("yields only company/website for a logo", () => {
    const { fields, confidence } = parseCard(fixture("logo.txt"), { defaultCountry: "br" });
    expect(fields.company).toBe("FLORES AGRO");
    expect(confidence.company).toBe("high");
    expect(fields.website).toBe("www.floresagro.com");
    expect(fields.lastName).toBeUndefined();
    expect(fields.email).toBeUndefined();
    expect(fields.country).toBe("BR");
    expect(confidence.country).toBe("low");
  });

  it("returns an empty draft for empty text", () => {
    expect(parseCard("")).toEqual({ fields: {}, confidence: {} });
    expect(parseCard("  \n \n")).toEqual({ fields: {}, confidence: {} });
  });
});
