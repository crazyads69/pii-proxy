// Regular expressions used by the detectors. All are global ("g") and are
// only ever consumed through String#matchAll, which clones the regex, so the
// shared instances never carry lastIndex state between calls.

/**
 * A maximal run of digits joined by single spaces or dashes. Card numbers are
 * searched inside each run (see findCards), because a greedy 13–19 digit
 * regex would swallow a following number ("4111 1111 1111 1111 028 3930")
 * and then miss the card when the 19-digit candidate fails validation.
 */
export const DIGIT_RUN = /(?<![\d.])\d(?:[ -]?\d)*(?!\d)/g;

/** Exactly 12 digits (CCCD); province code is validated separately. */
export const CCCD = /(?<![\d.])\d{12}(?!\d)/g;

/**
 * Vietnamese phone numbers: 0 / 84 / +84 prefix, then a mobile prefix
 * (03x, 05x, 07x, 08x, 09x) and 7 digits, or a landline 02x and 8 digits.
 * Groups may be separated by single spaces, dots or dashes. "+84" is accepted
 * right after a digit ("…345+84 987…"), bare "84"/"0" prefixes are not.
 * Written forms with parentheses are included: "(028) 3822 1234",
 * "(+84) 912 345 678", "(84-28) 3822 1234", "+84 (0) 912 345 678".
 */
export const PHONE =
  /(?:(?<![+(])\(?\+84|(?<![\d+(]|\d\.)\(?(?:84|0))(?:[ .-]?\(0\))?\)?[ .-]?(?:(?:3[2-9]|5[25689]|7[06-9]|8[1-9]|9\d)(?:\)?[ .-]?\d){7}|2\d(?:\)?[ .-]?\d){8})(?!\d)/g;

/** Capture group 1 is the TLD (used to reject asset names like logo@2x.png). */
export const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.([A-Za-z]{2,24})(?![A-Za-z0-9-])/g;

export const FILE_EXTENSION_TLDS: ReadonlySet<string> = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "avif",
  "ico",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "css",
  "scss",
  "json",
  "md",
  "html",
  "map",
  "woff",
  "woff2",
  "ttf",
]);

/**
 * `key = "value"`, `key: 'value'`, `"key": "value"`, `` key=`value` `` or
 * `"key": 12345678` / `"lat": 10.7769`. An unquoted key must not continue an
 * identifier (`thumbnail:` is not `mail:`). Groups: 2 = key, 4 = quoted value,
 * 5 = unquoted number, including separated forms (`1995/08/15`, `0912.345.678`);
 * the caller keeps it only with ≥4 digits.
 * The "d" flag provides group offsets.
 */
export const KEY_VALUE =
  /(?:(["'])|(?<![A-Za-z0-9_$-]))([A-Za-z_][A-Za-z0-9_-]{1,48})\1[ \t]*[:=][ \t]*(?:(["'`])((?:\\.|(?!\3)[^\\\r\n])*)\3|(-?\d+(?:[./-]\d+)*))/dg;

// ---------------------------------------------------------------- names

/** Surnames written with diacritics (anchor for 1–3 given-name words). */
const SURNAMES_VI = [
  "Nguyễn",
  "Trần",
  "Lê",
  "Phạm",
  "Hoàng",
  "Huỳnh",
  "Vũ",
  "Võ",
  "Đặng",
  "Bùi",
  "Đỗ",
  "Hồ",
  "Ngô",
  "Dương",
  "Lý",
  "Đinh",
  "Trịnh",
  "Trương",
  "Lương",
  "Đoàn",
  "Lâm",
  "Tô",
  "Tạ",
  "Châu",
  "Đào",
  "Vương",
  "Kiều",
  "Quách",
  "Lưu",
  "Tăng",
  "Triệu",
  "Phùng",
  "Đàm",
  "Mạc",
  "Diệp",
  "Thân",
  "Từ",
  "Nghiêm",
  "Khúc",
  "Hứa",
  "Lục",
  "Hà",
  "Thái",
  "Doãn",
  "Khổng",
  "Tôn",
  "Bạch",
  "Lạc",
  "Phan",
  "Mai",
  "Âu",
  "Ninh",
  "Giang",
  "Chu",
  "Lã",
  "Ông",
  "Nông",
  "Bế",
  "Khương",
  "Tiêu",
];

/** ASCII surnames; they collide with English more, so they need 2–3 given names. */
const SURNAMES_ASCII = [
  "Nguyen",
  "Tran",
  "Pham",
  "Hoang",
  "Huynh",
  "Phan",
  "Dang",
  "Bui",
  "Duong",
  "Dinh",
  "Trinh",
  "Truong",
  "Luong",
  "Doan",
  "Ngo",
  "Vuong",
  "Quach",
  "Trieu",
  "Phung",
  "Nghiem",
  "Khuc",
  "Kieu",
  "Mai",
  "Cao",
  "Chau",
  "Luu",
];

const SURNAMES_UPPER = [
  ...new Set([
    ...SURNAMES_VI.map((s) => s.toLocaleUpperCase("vi")),
    ...SURNAMES_ASCII.map((s) => s.toUpperCase()),
    ...["LE", "VU", "VO", "DO", "HO", "LY", "LAM", "TO", "TA", "DAO", "HA", "THAI", "TANG", "DIEP"],
  ]),
];

/** Words that make an all-caps / ASCII "surname + words" run not a name. */
export const NAME_STOPWORDS: ReadonlySet<string> = new Set(
  (
    "NOT THE AND OR FOR TO OF IN ON AT IS IT BE NO YES ALL ANY THIS THAT WITH FROM EDIT USE " +
    "NEW SET GET PUT ADD DEL RUN API URL ID KEY TODO FIXME NOTE LIST ITEM DATA TEST MODE TYPE " +
    "ERROR WARN INFO DEBUG TRUE FALSE NULL NONE CODE FILE PATH NAME USER DATE TIME DONE"
  ).split(" "),
);

const LEFT = "(?<![\\p{L}\\p{N}_])";
const RIGHT = "(?![\\p{L}\\p{N}_])";
// \p{M}* accepts NFD text (base letter + combining marks), common in files
// created on macOS; surnames are listed in both NFC and NFD for the same reason.
const TITLE_WORD = "[ \\t]+\\p{Lu}\\p{M}*(?:\\p{Ll}\\p{M}*){0,6}";
const UPPER_WORD = "[ \\t]+(?:\\p{Lu}\\p{M}*){1,7}";
const forms = (names: string[]) => [...new Set(names.flatMap((n) => [n.normalize("NFC"), n.normalize("NFD")]))];

export const NAME_VI = new RegExp(`${LEFT}(?:${forms(SURNAMES_VI).join("|")})(?:${TITLE_WORD}){1,3}${RIGHT}`, "gu");
export const NAME_ASCII = new RegExp(`${LEFT}(?:${SURNAMES_ASCII.join("|")})(?:${TITLE_WORD}){2,3}${RIGHT}`, "gu");
export const NAME_UPPER = new RegExp(`${LEFT}(?:${forms(SURNAMES_UPPER).join("|")})(?:${UPPER_WORD}){2,3}${RIGHT}`, "gu");

// ---------------------------------------------------------------- Vietnamese identifiers
// Formats verified against: CCCD 12 digits (Thông tư 07/2016/TT-BCA); GPLX
// 12 digits (2-digit province, gender/century, test year, 7 random); passport
// 1 letter + 7 digits; BHXH 10 digits; BHYT 15 characters (2-letter object
// code, benefit level 1–5, 2-digit province, 10-digit BHXH number); licence
// plates per Thông tư 79/2024/TT-BCA (e.g. 51F-123.45, 59-X1 123.45).

/** A rule that only fires when a label appears shortly before the value. */
export interface ContextRule {
  type: string;
  value: RegExp;
  context: RegExp;
}

const ctx = (s: string) => new RegExp(`(?:${s})`, "iu");
export const CONTEXT_WINDOW = 48;

export const CONTEXT_RULES: readonly ContextRule[] = [
  { type: "ID", value: /(?<!\d)\d{9}(?!\d)/g, context: ctx("cmnd|cmt|chứng minh|chung minh|identity card") },
  { type: "ID", value: /(?<![A-Za-z0-9])[A-Z]\d{7}(?![A-Za-z0-9])/g, context: ctx("hộ chiếu|ho chieu|passport|số hc") },
  {
    type: "ID",
    value: /(?<!\d)\d{12}(?!\d)/g,
    context: ctx("gplx|giấy phép lái xe|giay phep lai xe|bằng lái|bang lai|driver'?s? licen[cs]e|driving licen[cs]e"),
  },
  {
    type: "INSURANCE",
    value: /(?<!\d)\d{10}(?!\d)/g,
    context: ctx("bhxh|bhyt|bảo hiểm xã hội|bao hiem xa hoi|bảo hiểm y tế|bao hiem y te|social insurance|health insurance"),
  },
  { type: "TAX", value: /(?<!\d)\d{10}(?:-\d{3})?(?!\d)/g, context: ctx("\\bmst\\b|mã số thuế|ma so thue|tax ?code|tax ?id") },
  {
    type: "ACCOUNT",
    value: /(?<!\d)\d{6,19}(?!\d)/g,
    context: ctx(
      "\\bstk\\b|số tài khoản|so tai khoan|tài khoản số|tai khoan so|số tk|account ?(?:no|number|#)|acc(?:ount)? ?no|beneficiary",
    ),
  },
  {
    // grouped account numbers ("STK 1903-6655-1234-01", "account no. 0071 0012 3456"): only right after the label
    type: "ACCOUNT",
    value: /(?<![\d.-])(?=\d(?:[ .-]?\d){5})\d{2,6}(?:[ .-]\d{2,6}){1,5}(?![\d]|[.-]\d)/g,
    context:
      /(?:\bstk|số tài khoản|so tai khoan|tài khoản số|tai khoan so|số tk|account ?(?:no|number|#)|acc(?:ount)? ?no)\.?[^\p{L}\p{N}\n]{0,4}(?:là|la|is)?[^\p{L}\p{N}\n]{0,3}$/iu,
  },
  {
    type: "PLATE",
    value: /(?<![A-Za-z0-9])\d{2}-?[A-Z]{1,2}\d?[ -]?\d{4,5}(?![A-Za-z0-9])/g,
    context: ctx("biển số|bien so|\\bbks\\b|\\bbsx\\b|licen[cs]e plate|\\bplate"),
  },
  {
    // card verification code: only right after its label ("CVV: 123", "mã CVV2 321"), never a free 3-digit number
    type: "CVV",
    value: /(?<!\d|\d[.,/])\d{3,4}(?!\d|[.,/]\d)/g,
    context:
      /(?:\bcvv2?|\bcvc2?|\bcsc|security code|card verification|mã bảo mật|ma bao mat)\b[^\p{L}\p{N}\n]{0,4}(?:số|so|là|la|is)?[^\p{L}\p{N}\n]{0,3}$/iu,
  },
  {
    type: "DOB",
    value: /(?<!\d)(?:\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}|(?:19|20)\d{2}-\d{2}-\d{2})(?!\d)/g,
    context: ctx("ngày sinh|ngay sinh|sinh ngày|sinh ngay|năm sinh|nam sinh|\\bdob\\b|date of birth|birth ?date|birthday"),
  },
];

/** Dotted licence plates are distinctive enough without context. */
export const PLATE = /(?<![A-Za-z0-9.])\d{2}-?[A-Z]{1,2}\d?[ -]?\d{3}\.\d{2}(?![A-Za-z0-9.])/g;
/** BHYT card code, 15 characters. */
export const BHYT = /(?<![A-Za-z0-9])[A-Z]{2}[1-5]\d{12}(?![A-Za-z0-9])/g;
/** "lat, lng" inside Viet Nam's bounding box with ≥4 decimals (positioning data). */
export const COORDINATES = /(?<![\d.])(?:[89]|1\d|2[0-3])\.\d{4,}\s*,\s*10[2-9]\.\d{4,}(?!\d)/g;
export const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\d.])/g;
export const MAC = /(?<![0-9A-Fa-f:-])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:-])/g;

/**
 * "Label: value" lines in documents, logs and tickets ("Họ và tên: …",
 * "Địa chỉ: …"). Vietnamese labels and multi-word English labels only — single
 * English words (`phone: string`) are too common in code.
 * Group 1 = label; the value is read by {@link labeledValue}.
 */
const LABELS: Record<string, string> = {
  NAME: "họ và tên|họ tên|ho va ten|ho ten|tên khách hàng|ten khach hang|chủ tài khoản|chu tai khoan|chủ thẻ|chu the|người nhận|nguoi nhan|người gửi|nguoi gui|full name|customer name|account holder|cardholder name",
  PHONE: "số điện thoại|so dien thoai|điện thoại|dien thoai|sđt|di động|di dong|phone number|mobile number",
  ID: "số định danh|so dinh danh|căn cước|can cuoc|cccd|cmnd|số hộ chiếu|so ho chieu|số gplx|so gplx|id number|passport number",
  ACCOUNT: "số tài khoản|so tai khoan|tài khoản số|tai khoan so|account number",
  DOB: "ngày sinh|ngay sinh|sinh ngày|sinh ngay|date of birth",
  TAX: "mã số thuế|ma so thue",
  INSURANCE: "mã số bhxh|ma so bhxh|số sổ bhxh|so so bhxh|mã thẻ bhyt|ma the bhyt",
  PLATE: "biển số xe|bien so xe|biển kiểm soát|bien kiem soat",
  SENSITIVE:
    "dân tộc|dan toc|tôn giáo|ton giao|tín ngưỡng|tin nguong|tình trạng sức khỏe|tinh trang suc khoe|chẩn đoán|chan doan|tiền án|tien an|tiền sự|tien su",
};
const ADDRESS_LABELS =
  "địa chỉ|dia chi|nơi thường trú|noi thuong tru|thường trú|thuong tru|nơi tạm trú|noi tam tru|tạm trú|tam tru|nơi ở hiện tại|noi o hien tai|nơi ở|noi o|quê quán|que quan|nơi sinh|noi sinh|home address|permanent address";

const LABEL_TYPES = new Map<string, string>();
for (const [type, alts] of [...Object.entries(LABELS), ["ADDRESS", ADDRESS_LABELS] as const]) {
  for (const label of alts.split("|")) LABEL_TYPES.set(label.toLowerCase(), type);
}

/** One pass over all labels; the value is read by {@link labeledValue}. */
export const LABEL = new RegExp(
  `(?<![\\p{L}\\p{N}_])(${[...LABEL_TYPES.keys()].sort((a, b) => b.length - a.length).join("|")})[ \\t]*[:：][ \\t]*`,
  "giu",
);

export function labelType(label: string): string | undefined {
  return LABEL_TYPES.get(label.toLowerCase());
}

const VALUE_MAX = 120;

/**
 * Raw value after a label: up to end of line, quote, pipe or tab; non-address
 * values also stop at "," and ";". Returns [start, end) or undefined.
 */
export function labeledValue(text: string, from: number, type: string): [number, number] | undefined {
  const limit = Math.min(text.length, from + VALUE_MAX);
  let end = from;
  for (; end < limit; end++) {
    const c = text[end];
    if (c === "\n" || c === "\r" || c === '"' || c === "|" || c === "\t") break;
    if (type !== "ADDRESS" && (c === "," || c === ";")) break;
  }
  return end - from >= 2 ? [from, end] : undefined;
}
