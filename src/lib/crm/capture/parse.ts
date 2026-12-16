import type { CaptureConfidence, CaptureDraft, CaptureField } from "./contract";
import {
  COUNTRY_BY_NAME,
  FAX_LABELS,
  FAX_LABELS_CJK,
  FREE_MAIL_DOMAINS,
  HONORIFICS,
  LEGAL_SUFFIXES,
  LEGAL_SUFFIXES_CJK,
  MOBILE_LABELS,
  MOBILE_LABELS_CJK,
  PHONE_PREFIXES,
  STREET_WORDS,
  STREET_WORDS_CJK,
  TITLE_WORDS,
  WEB_TLDS,
  countryKey,
  tokenRegex,
} from "./dictionaries";

/**
 * Heuristic business-card parser (pure, no dependencies). Takes OCR text and
 * returns a CaptureDraft: every field optional, each with a high/low confidence.
 */

export type ParseOptions = { defaultCountry?: string };

const CJK = /[一-鿿]/;
const isCjk = (w: string) => CJK.test(w);

const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/iu;
const tlds = [...WEB_TLDS].sort((a, b) => b.length - a.length).join("|");
const WEB_RE = new RegExp(
  `(?<![\\w@.-])((?:https?:\\/\\/)?(?:[a-z0-9-]+\\.)+(?:${tlds})(?:\\.[a-z]{2})?(?:\\/[^\\s,;]*)?)(?![\\w@-])`,
  "i",
);
const PHONE_RE = /(?:\(?\+\s?|\b00)?\(?\d[\d\s().-]{5,}\d/g;
const REG_FORMATTED = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b|\b\d{4}\/\d{6}\/\d{2}\b/;
const REG_LABELED =
  /(?<![\p{L}\p{N}])(?:cnpj|cipc|reg(?:istration)?\.?\s*(?:no|number|nr|num)?\.?|vat(?:\s*(?:no|number|reg))?\.?|ein|tax\s*id|nif|cif|rfc|统一社会信用代码|税号)\s*[:：#]?\s*([A-Z0-9][A-Z0-9./-]{5,}[A-Z0-9])/iu;
const LABEL_ONLY =
  /^(?:e-?mail|correo|web(?:site)?|site|url|www|tel(?:efone|éfono|ephone)?|fone|phone|cel(?:ular)?|mob(?:ile)?|fax|cnpj|cipc|vat|reg(?:istration)?|address|endere[cç]o|dire[cç][aã]o|电话|手机|邮箱|网址|地址)?[\s.:：#|/-]*$/iu;
const LABEL_TAIL =
  /(?:e-?mail|web(?:site)?|site|tel(?:efone|éfono|ephone)?|fone|phone|cel(?:ular)?|mob(?:ile)?|m[óo]vil|whats?app|fax|电话|手机|传真)[\s.:：|/-]*$/iu;

const TITLE_LATIN = tokenRegex(TITLE_WORDS.filter((w) => !isCjk(w)));
const TITLE_CJK = new RegExp(TITLE_WORDS.filter(isCjk).join("|"));
const LEGAL_LATIN = tokenRegex(LEGAL_SUFFIXES);
const LEGAL_CJK = new RegExp(LEGAL_SUFFIXES_CJK.join("|"));
const STREET_LATIN = tokenRegex(STREET_WORDS);
const STREET_CJK = new RegExp(STREET_WORDS_CJK.join("|"));
const STREET_START = /^(?:rua|r\.|av\.?|avenida|alameda|travessa|rodovia|estrada|calle|carrera|paseo|camino|plaza|carretera|road|rd\.?)(?![\p{L}])/iu;
const MOBILE_LATIN = tokenRegex(MOBILE_LABELS);
const MOBILE_CJK = new RegExp(MOBILE_LABELS_CJK.join("|"));
const FAX_LATIN = tokenRegex(FAX_LABELS);
const FAX_CJK = new RegExp(FAX_LABELS_CJK.join("|"));
const HONORIFIC_RE = new RegExp(`^(?:${HONORIFICS.join("|")})\\s+`, "iu");
const NAME_TOKEN = /^(?:\p{Lu}[\p{L}'’.-]*|de|da|do|dos|das|del|van|von|der|di|la|le|bin|al)$/u;
const CJK_SURNAMES2 = ["欧阳", "司马", "上官", "诸葛", "慕容", "东方", "夏侯", "皇甫", "尉迟", "公孙", "令狐", "长孙", "宇文", "司徒", "轩辕"];

const hasTitle = (s: string) => TITLE_LATIN.test(s) || TITLE_CJK.test(s);
const hasLegal = (s: string) => LEGAL_LATIN.test(s) || LEGAL_CJK.test(s);
const hasLetters = (s: string) => /[\p{L}\p{N}]/u.test(s);
const isAllCaps = (s: string) => /\p{L}/u.test(s) && s === s.toUpperCase() && s !== s.toLowerCase();

function isCjkName(s: string): boolean {
  return /^[一-鿿]{2,4}$/.test(s) && !hasTitle(s) && !hasLegal(s);
}

function isLatinName(s: string): boolean {
  const tokens = s.replace(HONORIFIC_RE, "").split(/\s+/).filter(Boolean);
  if (tokens.length < 2 || tokens.length > 4 || /\d|[@/]/.test(s)) return false;
  return tokens.every((t) => NAME_TOKEN.test(t)) && /^\p{Lu}/u.test(tokens[0]) && /^\p{Lu}/u.test(tokens[tokens.length - 1]);
}

function splitName(raw: string): { first?: string; last: string } {
  const name = raw.replace(HONORIFIC_RE, "").trim();
  if (isCjk(name) && !/\s/.test(name)) {
    const len = CJK_SURNAMES2.includes(name.slice(0, 2)) && name.length > 2 ? 2 : 1;
    return { first: name.slice(len) || undefined, last: name.slice(0, len) };
  }
  const tokens = name.split(/\s+/);
  return tokens.length === 1 ? { last: tokens[0] } : { first: tokens[0], last: tokens.slice(1).join(" ") };
}

function countryFromPhone(phone: string): string | undefined {
  if (!phone.startsWith("+")) return undefined;
  const digits = phone.replace(/\D/g, "");
  for (const len of [3, 2, 1]) {
    const iso = PHONE_PREFIXES[digits.slice(0, len)];
    if (iso) return iso;
  }
  return undefined;
}

function hostLabel(host: string): string | undefined {
  const parts = host.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0].split(".");
  const label = parts.length > 2 && parts[parts.length - 2].length <= 3 ? parts[parts.length - 3] : parts[parts.length - 2];
  return label && !FREE_MAIL_DOMAINS.has(label) ? label : undefined;
}

type Acc = { street?: string; city?: string; state?: string; postal?: string; country?: string; streetNumber: boolean };

function isAddressLine(line: string): boolean {
  if (hasLegal(line)) return false;
  if (COUNTRY_BY_NAME.has(countryKey(line))) return true;
  if (isCjk(line)) return STREET_CJK.test(line) || /[省市区县]/.test(line);
  if (STREET_START.test(line) || (STREET_LATIN.test(line) && /\d/.test(line))) return true;
  return /\b\d{5}-\d{3}\b|\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b|^[\p{L} .'-]{3,},\s*\d{4}$/u.test(line);
}

function parseAddress(line: string, acc: Acc) {
  if (isCjk(line)) {
    let rest = line;
    for (const [key, iso] of COUNTRY_BY_NAME) {
      if (isCjk(key) && rest.includes(key)) {
        acc.country ??= iso;
        rest = rest.replace(key, "");
      }
    }
    const postal = rest.match(/(?<!\d)\d{6}(?!\d)/);
    if (postal) {
      acc.postal ??= postal[0];
      rest = rest.replace(postal[0], "");
    }
    const state = rest.match(/^[一-鿿]{2,3}省/);
    if (state) {
      acc.state ??= state[0];
      rest = rest.slice(state[0].length);
    }
    const city = rest.match(/^[一-鿿]{1,4}市/);
    if (city) {
      acc.city ??= city[0];
      rest = rest.slice(city[0].length);
    }
    if (rest.trim() && STREET_CJK.test(rest)) acc.street = [acc.street, rest.trim()].filter(Boolean).join(", ");
    return;
  }
  let lastStreet = false;
  for (const raw of line.split(/\s*[,;|]\s*|\s+[-–]\s+|\/(?=\s*[A-Z]{2}\b)/)) {
    let part = raw.trim();
    if (!part) continue;
    const iso = COUNTRY_BY_NAME.get(countryKey(part));
    if (iso) {
      acc.country ??= iso;
      lastStreet = false;
      continue;
    }
    const isStreet = STREET_START.test(part) || (STREET_LATIN.test(part) && /\d/.test(part));
    if (!isStreet) {
      const zip = part.match(/\b\d{5}-\d{3}\b|\b\d{5}(?:-\d{4})?\b/);
      if (zip && !(lastStreet && !acc.streetNumber && part === zip[0])) {
        acc.postal ??= zip[0];
        part = part.replace(zip[0], "").trim();
        if (!part) continue;
      }
    }
    if (/^[A-Z]{2}$/.test(part)) {
      acc.state ??= part;
      lastStreet = false;
    } else if (/^\d{1,6}$/.test(part) && lastStreet && !acc.streetNumber) {
      acc.street = `${acc.street}, ${part}`;
      acc.streetNumber = true;
    } else if (/^\d{4}$/.test(part)) {
      acc.postal ??= part;
    } else if (isStreet) {
      acc.street = acc.street ? `${acc.street}, ${part}` : part;
      acc.streetNumber ||= /\d/.test(part);
      lastStreet = true;
    } else if (/^\p{L}/u.test(part)) {
      const zip4 = part.match(/^(\p{L}[\p{L} .'-]{2,}?)\s+(\d{4})$/u);
      if (zip4) {
        acc.city = zip4[1];
        acc.postal ??= zip4[2];
      } else acc.city = part;
      lastStreet = false;
    }
  }
}

export function parseCard(text: string, opts: ParseOptions = {}): CaptureDraft {
  const fields: CaptureDraft["fields"] = {};
  const confidence: CaptureDraft["confidence"] = {};
  const set = (key: CaptureField, value: string | undefined, conf: CaptureConfidence) => {
    const v = value?.trim();
    if (v && !fields[key]) {
      fields[key] = v;
      confidence[key] = conf;
    }
  };

  let lines = (text ?? "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/[\s ]+/g, " ").trim())
    .filter(Boolean);
  if (!lines.length) return { fields, confidence };

  const strip = (re: RegExp, onMatch: (m: RegExpMatchArray) => void) => {
    lines = lines
      .map((line) => {
        const m = line.match(re);
        if (!m) return line;
        onMatch(m);
        return line.replace(m[0], " ").replace(/\s+/g, " ").trim();
      })
      .filter((l) => hasLetters(l) && !LABEL_ONLY.test(l));
  };

  // Email, website, registration.
  strip(EMAIL_RE, (m) => set("email", m[0].toLowerCase(), "high"));
  strip(WEB_RE, (m) => set("website", m[1].toLowerCase().replace(/[.,;)/]+$/, ""), "high"));
  let regCountry: string | undefined;
  strip(REG_FORMATTED, (m) => {
    set("registration", m[0], "high");
    regCountry = m[0].includes(".") ? "BR" : "ZA";
  });
  strip(REG_LABELED, (m) => set("registration", m[1], "high"));

  // Address lines (an extra line after one is kept when it ends in a state code).
  const acc: Acc = { streetNumber: false };
  const rest: string[] = [];
  let afterAddress = false;
  for (const line of lines) {
    if (isAddressLine(line) || (afterAddress && /[-/,]\s*[A-Z]{2}$/.test(line) && !hasTitle(line))) {
      parseAddress(line, acc);
      afterAddress = true;
    } else {
      rest.push(line);
      afterAddress = false;
    }
  }
  const located = !!(acc.postal || acc.state);
  set("street", acc.street, "high");
  set("city", acc.city, located ? "high" : "low");
  set("state", acc.state, "high");
  set("postalCode", acc.postal, "high");

  // Phones.
  const phones: { value: string; mobile: boolean }[] = [];
  const afterPhones: string[] = [];
  for (const line of rest) {
    let cursor = 0;
    let out = "";
    for (const m of line.matchAll(PHONE_RE)) {
      const start = m.index ?? 0;
      const segment = line.slice(cursor, start);
      out += segment;
      cursor = start + m[0].length;
      const digits = m[0].replace(/\D/g, "").length;
      if (digits < 8 || digits > 15) {
        out += m[0];
        continue;
      }
      const tail = segment.slice(-16);
      if (FAX_LATIN.test(tail) || FAX_CJK.test(tail)) continue;
      const value = m[0].trim().replace(/^\(?\+\s?/, "+").replace(/^00/, "+").replace(/\s+/g, " ");
      phones.push({ value, mobile: MOBILE_LATIN.test(tail) || MOBILE_CJK.test(tail) });
    }
    const left = (out + line.slice(cursor)).replace(LABEL_TAIL, "").replace(/\s+/g, " ").trim();
    if (hasLetters(left) && !LABEL_ONLY.test(left)) afterPhones.push(left);
  }
  const phoneConf = (v: string): CaptureConfidence => (v.startsWith("+") ? "high" : "low");
  for (const p of phones) {
    if (p.mobile && !fields.mobile) set("mobile", p.value, phoneConf(p.value));
    else if (!fields.phone) set("phone", p.value, phoneConf(p.value));
    else set("mobile", p.value, phoneConf(p.value));
  }

  // Country: phone prefix, registration format, country name, else the user's default.
  const prefixed = phones.map((p) => countryFromPhone(p.value)).find(Boolean);
  if (prefixed) set("country", prefixed, "high");
  else if (acc.country) set("country", acc.country, "high");
  else if (regCountry) set("country", regCountry, "high");
  else if (opts.defaultCountry) set("country", opts.defaultCountry.toUpperCase(), "low");

  // Title, name, company from the remaining lines.
  const left = [...afterPhones];
  let nameFromTitleLine: string | undefined;
  const titleIdx = left.findIndex((l) => hasTitle(l) && !hasLegal(l) && l.length <= 80);
  if (titleIdx >= 0) {
    const line = left[titleIdx];
    const parts = line.split(/\s*[|–—/,]\s*|\s+-\s+|(?<=[一-鿿])\s+(?=[一-鿿])/).filter(Boolean);
    if (parts.length > 1) {
      const titleParts = parts.filter(hasTitle);
      const other = parts.filter((p) => !hasTitle(p));
      set("title", titleParts.join(", "), "high");
      nameFromTitleLine = other.find((p) => isCjkName(p) || isLatinName(p));
      left.splice(titleIdx, 1, ...other.filter((p) => p !== nameFromTitleLine));
    } else {
      set("title", line, "high");
      left.splice(titleIdx, 1, "\u0000");
    }
  }
  const titleAt = left.indexOf("\u0000");
  if (titleAt >= 0) left[titleAt] = "";

  const companyIdx = left.findIndex((l) => hasLegal(l));
  if (companyIdx >= 0) {
    set("company", left[companyIdx], "high");
    left[companyIdx] = "";
  }

  let nameRaw = nameFromTitleLine;
  let nameConf: CaptureConfidence = "high";
  const isName = (l: string | undefined) => !!l && (isCjkName(l) || isLatinName(l));
  if (!nameRaw) {
    if (titleAt >= 0) {
      const adj = [left[titleAt - 1], left[titleAt + 1]].find(isName);
      if (adj) nameRaw = adj;
    }
    if (!nameRaw) {
      const local = fields.email?.split("@")[0].toLowerCase().split(/[._-]/).filter((t) => t.length >= 3) ?? [];
      const candidates = left.filter(isName);
      nameRaw =
        candidates.find((c) => local.some((t) => c.toLowerCase().includes(t))) ??
        candidates.find((c) => !isAllCaps(c) || isCjk(c));
      nameConf = "low";
    }
  }
  if (nameRaw) {
    const { first, last } = splitName(nameRaw);
    set("firstName", first, nameConf);
    set("lastName", last, nameConf);
    const at = left.indexOf(nameRaw);
    if (at >= 0) left[at] = "";
  }

  if (!fields.company) {
    const domain = hostLabel(fields.email?.split("@")[1] ?? "") ?? hostLabel(fields.website ?? "");
    const remaining = left.filter((l) => l && hasLetters(l) && l.length >= 2 && l.length <= 60);
    const byDomain = domain && remaining.find((l) => countryKey(l).includes(domain));
    if (byDomain) set("company", byDomain, "high");
    else if (remaining.length) set("company", remaining[0], "low");
    else if (domain) set("company", domain.charAt(0).toUpperCase() + domain.slice(1), "low");
  }

  return { fields, confidence };
}
