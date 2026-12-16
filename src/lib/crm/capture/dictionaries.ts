/** Multilingual (en, pt, es, zh) dictionaries used by the card parser. Pure data, client-safe. */

const WORD = "\\p{L}\\p{N}";

/** Whole-token regex from alternatives (regex source strings); unicode + case-insensitive. */
export function tokenRegex(alternatives: string[], flags = "iu"): RegExp {
  return new RegExp(`(?<![${WORD}])(?:${alternatives.join("|")})(?![${WORD}])`, flags);
}

export const TITLE_WORDS = [
  "ceo", "cfo", "coo", "cto", "cmo", "founder", "co-?founder", "president", "vice[- ]president", "vp",
  "director", "manager", "head of", "supervisor", "coordinator", "consultant", "engineer", "agronomist", "sales",
  "representative", "executive", "owner", "partner", "specialist", "technician", "advisor",
  "diretor(?:a)?", "gerente", "presidente", "s[óo]cio(?:-?diretor)?", "propriet[áa]ri[oa]", "coordenador(?:a)?",
  "consultor(?:a)?", "engenheir[oa]", "agr[ôo]nom[oa]", "vendedor(?:a)?", "representante", "analista", "t[ée]cnic[oa]",
  "comercial", "fundador(?:a)?", "executiv[oa]", "director(?:a)?", "jefe", "ingenier[oa]", "agr[óo]nom[oa]", "ventas",
  "propietari[oa]",
  "总经理", "经理", "总监", "董事长", "董事", "主任", "工程师", "销售", "总裁", "创始人", "负责人", "代表", "顾问",
];

export const LEGAL_SUFFIXES = [
  "ltda\\.?", "s\\.?\\s?/\\s?a\\.?", "s\\.a\\.?", "eireli", "epp", "pty\\.?", "\\(pty\\)", "ltd\\.?", "limited",
  "inc\\.?", "incorporated", "llc", "l\\.l\\.c\\.?", "corp\\.?", "corporation", "gmbh", "s\\.l\\.?", "s\\.r\\.l\\.?",
  "srl", "sarl", "b\\.v\\.?", "plc", "co\\.", "company", "cia\\.?", "companhia", "sociedad", "sociedade", "cooperativa",
];
/** CJK has no word boundaries, so these are matched anywhere. */
export const LEGAL_SUFFIXES_CJK = ["有限公司", "股份有限公司", "有限责任公司", "公司", "集团"];

export const STREET_WORDS = [
  "rua", "r\\.", "avenida", "av\\.?", "alameda", "travessa", "rodovia", "estrada", "praça", "praca", "largo",
  "street", "st\\.?", "road", "rd\\.?", "avenue", "ave\\.?", "boulevard", "blvd\\.?", "drive", "lane", "ln\\.?",
  "highway", "hwy\\.?", "way", "crescent", "suite", "floor", "plot", "farm", "calle", "carrera", "paseo", "camino",
  "plaza", "carretera", "km",
];
export const STREET_WORDS_CJK = ["路", "街", "大道", "号", "室", "楼"];

export const MOBILE_LABELS = ["cel(?:ular)?\\.?", "cell(?:phone)?", "mob(?:ile|il)?\\.?", "m[óo]vil", "whats?app", "zap"];
export const MOBILE_LABELS_CJK = ["手机", "手機", "移动"];
export const FAX_LABELS = ["fax"];
export const FAX_LABELS_CJK = ["传真"];
export const HONORIFICS = ["dr\\.?", "dra\\.?", "mr\\.?", "mrs\\.?", "ms\\.?", "sr\\.?", "sra\\.?", "eng\\.?", "prof\\.?", "ing\\.?", "arq\\.?"];

export const FREE_MAIL_DOMAINS = new Set([
  "gmail", "hotmail", "outlook", "yahoo", "icloud", "live", "msn", "uol", "bol", "terra", "ig", "protonmail", "aol",
  "qq", "163", "126", "sina", "foxmail", "me", "mac",
]);

export const WEB_TLDS = [
  "com", "net", "org", "edu", "gov", "biz", "info", "io", "co", "app", "agr", "eu", "br", "za", "us", "cn", "es", "pt",
  "mx", "ar", "cl", "uk", "de", "fr", "it", "nl", "ao", "mz", "au", "in", "jp", "kr",
];

/** Calling code (digits, no +) to ISO 3166 alpha-2. Longest prefix wins. */
export const PHONE_PREFIXES: Record<string, string> = {
  "1": "US", "7": "RU", "27": "ZA", "31": "NL", "33": "FR", "34": "ES", "39": "IT", "44": "GB", "49": "DE", "51": "PE",
  "52": "MX", "54": "AR", "55": "BR", "56": "CL", "57": "CO", "61": "AU", "81": "JP", "82": "KR", "86": "CN", "91": "IN",
  "244": "AO", "258": "MZ", "260": "ZM", "263": "ZW", "264": "NA", "267": "BW", "351": "PT", "595": "PY", "598": "UY",
};

/** Country names (any accent, case or spacing; see countryKey) to ISO alpha-2. */
const COUNTRY_NAME_LIST: Record<string, string> = {
  brasil: "BR", brazil: "BR", brasilien: "BR", 巴西: "BR",
  "south africa": "ZA", "áfrica do sul": "ZA", sudáfrica: "ZA", rsa: "ZA", 南非: "ZA",
  usa: "US", "united states": "US", "united states of america": "US", "estados unidos": "US", eua: "US", 美国: "US",
  china: "CN", 中国: "CN", portugal: "PT", 葡萄牙: "PT", spain: "ES", españa: "ES", espanha: "ES", 西班牙: "ES",
  argentina: "AR", mexico: "MX", méxico: "MX", chile: "CL", colombia: "CO", uruguay: "UY", uruguai: "UY",
  paraguay: "PY", paraguai: "PY", peru: "PE", perú: "PE", angola: "AO", moçambique: "MZ", mozambique: "MZ",
  namibia: "NA", namíbia: "NA", botswana: "BW", zimbabwe: "ZW", zambia: "ZM", germany: "DE", alemania: "DE",
  alemanha: "DE", deutschland: "DE", 德国: "DE", "united kingdom": "GB", uk: "GB", "reino unido": "GB", 英国: "GB",
  france: "FR", frança: "FR", francia: "FR", italy: "IT", italia: "IT", itália: "IT", netherlands: "NL", holanda: "NL",
  india: "IN", índia: "IN", 印度: "IN", australia: "AU", japan: "JP", japão: "JP", 日本: "JP",
};

export function countryKey(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[\s.]/g, "");
}

export const COUNTRY_BY_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries(COUNTRY_NAME_LIST).map(([name, iso]) => [countryKey(name), iso]),
);
