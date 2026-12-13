import { isToken } from "../token";
import { isPlaceholderSecret } from "./secrets";

/** Field names whose values are PII regardless of their shape. */
export const DEFAULT_KEYS: Readonly<Record<string, readonly string[]>> = {
  NAME: [
    "fullname",
    "customername",
    "firstname",
    "lastname",
    "middlename",
    "accountname",
    "accountholdername",
    "cardholdername",
    "cardholder",
    "holdername",
    "hoten",
    "hovaten",
    "tenkhachhang",
    "beneficiaryname",
    "receivername",
    "sendername",
    "payername",
    "payeename",
    "legalname",
    "contactname",
    "realname",
    "givenname",
    "familyname",
    "surname",
  ],
  EMAIL: ["email", "emailaddress", "mail", "contactemail", "personalemail", "workemail"],
  PHONE: [
    "phone",
    "phonenumber",
    "mobile",
    "mobilenumber",
    "msisdn",
    "sodienthoai",
    "sdt",
    "tel",
    "telephone",
    "cellphone",
    "contactphone",
  ],
  ID: [
    "cccd",
    "cmnd",
    "cmt",
    "nationalid",
    "idnumber",
    "idno",
    "identitynumber",
    "idcardnumber",
    "identitycardnumber",
    "citizenid",
    "passport",
    "passportnumber",
    "passportno",
    "socancuoc",
    "socccd",
    "socmnd",
    "sodinhdanh",
    "personalid",
    "documentnumber",
    "ssn",
    "identificationnumber",
    "nid",
  ],
  ACCOUNT: [
    "accountnumber",
    "accountno",
    "accno",
    "acctno",
    "bankaccount",
    "bankaccountnumber",
    "sotaikhoan",
    "stk",
    "iban",
    "beneficiaryaccount",
    "debitaccount",
    "creditaccount",
    "fromaccount",
    "toaccount",
    "casaaccount",
    "virtualaccount",
    "virtualaccountnumber",
  ],
  CARD: ["cardnumber", "cardno", "pan", "maskedpan", "cvv", "cvc", "cvv2", "sothe", "cardpan"],
  ADDRESS: [
    "address",
    "addressline",
    "addressline1",
    "addressline2",
    "street",
    "streetaddress",
    "diachi",
    "permanentaddress",
    "currentaddress",
    "homeaddress",
    "residentaddress",
    "contactaddress",
    "billingaddress",
    "shippingaddress",
  ],
  DOB: ["dob", "dateofbirth", "birthday", "birthdate", "ngaysinh"],
  TAX: ["taxcode", "mst", "masothue", "taxid", "tin"],
  // Nghị định 356/2025 Điều 3 khoản 4, 7: places, licence and plate numbers
  PLACE: ["placeofbirth", "birthplace", "noisinh", "hometown", "quequan", "noithuongtru", "noitamtru", "noiohientai", "noidangkykhaisinh"],
  LICENSE: [
    "gplx",
    "sogplx",
    "driverlicense",
    "driverslicense",
    "drivinglicense",
    "driverlicensenumber",
    "licensenumber",
    "licenseno",
    "sobanglai",
  ],
  PLATE: ["licenseplate", "plate", "platenumber", "plateno", "bienso", "biensoxe", "vehicleplate", "bks"],
  INSURANCE: [
    "bhxh",
    "bhyt",
    "sobhxh",
    "masobhxh",
    "mathebhyt",
    "socialinsurancenumber",
    "healthinsurancenumber",
    "insurancenumber",
    "insuranceno",
  ],
  // Điều 4 khoản 1 h: positioning data
  LOCATION: ["latitude", "longitude", "lat", "lng", "lon", "gps", "geolocation", "coordinates", "coords"],
  // Điều 4 khoản 1 i, k: credentials for e-ID and bank accounts
  SECRET: [
    "password",
    "passwd",
    "pwd",
    "matkhau",
    "pin",
    "otp",
    "passcode",
    "mpin",
    "secret",
    "clientsecret",
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "sessiontoken",
    "apikey",
    "privatekey",
  ],
  USERNAME: ["username", "loginname", "loginid", "tendangnhap"],
  // Điều 4 khoản 1 a, b, d, e, g
  SENSITIVE: [
    "ethnicity",
    "ethnic",
    "dantoc",
    "religion",
    "tongiao",
    "belief",
    "tinnguong",
    "healthstatus",
    "medicalcondition",
    "diagnosis",
    "chandoan",
    "sexualorientation",
    "criminalrecord",
    "tienan",
    "tiensu",
  ],
};

/**
 * Opt-in groups. Enabled by `detectors.basicAttributes` / `detectors.financial`.
 * They are off by default because their values are enums and amounts that code
 * branches on (gender === "MALE", balance >= 0); tokenizing them makes the
 * model's view of the data less useful while DLP engines rarely match them.
 */
export const OPTIONAL_KEYS: Readonly<Record<"basicAttributes" | "financial", Readonly<Record<string, readonly string[]>>>> = {
  // Điều 3 khoản 3, 5, 8, 9: gender, nationality, marital status, family relations
  basicAttributes: {
    PERSONAL: [
      "gender",
      "sex",
      "gioitinh",
      "nationality",
      "quoctich",
      "maritalstatus",
      "tinhtranghonnhan",
      "fathername",
      "mothername",
      "spousename",
      "tencha",
      "tenme",
      "tenvo",
      "tenchong",
    ],
  },
  // Điều 4 khoản 1 k: financial, credit, transaction data at credit institutions
  financial: {
    FINANCIAL: [
      "income",
      "monthlyincome",
      "salary",
      "thunhap",
      "luong",
      "balance",
      "availablebalance",
      "sodu",
      "creditlimit",
      "hanmuc",
      "creditscore",
      "diemtindung",
      "loanamount",
      "outstandingbalance",
      "duno",
      "debt",
    ],
  },
};

/** `full_name`, `fullName`, `Full-Name` -> `fullname`. */
export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_\-\s]/g, "");
}

export function buildKeyTypes(
  extra: Readonly<Record<string, readonly string[]>> = {},
  optional: { basicAttributes?: boolean; financial?: boolean } = {},
): Map<string, string> {
  const map = new Map<string, string>();
  const sources = [DEFAULT_KEYS];
  if (optional.basicAttributes) sources.push(OPTIONAL_KEYS.basicAttributes);
  if (optional.financial) sources.push(OPTIONAL_KEYS.financial);
  sources.push(extra);
  for (const source of sources) {
    for (const [type, keys] of Object.entries(source)) {
      for (const key of keys) map.set(normalizeKey(key), type.toUpperCase());
    }
  }
  return map;
}

/** Values that are clearly not data: type names, placeholders, templates, masks. */
const NON_VALUES: ReadonlySet<string> = new Set([
  "",
  "string",
  "number",
  "boolean",
  "null",
  "undefined",
  "required",
  "optional",
  "email",
  "phone",
  "text",
  "true",
  "false",
  "n/a",
  "na",
  "-",
  "none",
  "test",
  "name",
  "id",
  "date",
  "tel",
  "password",
  "address",
]);

/** A working-directory path (`"PWD": "/Users/me/app"`), not a password. */
const ROOTED_PATH =
  /^(?:~|\/(?:Users|home|root|var|tmp|opt|usr|etc|srv|mnt|private|Volumes|workspace|workspaces|app|data|run))\/[\w.@/-]*$|^[A-Za-z]:\\/;

export function isMeaningfulValue(value: string, type?: string): boolean {
  const v = value.trim();
  if (type === "SECRET" && (ROOTED_PATH.test(v) || isPlaceholderSecret(v))) return false;
  if (v.length < 2) return false;
  if (NON_VALUES.has(v.toLowerCase())) return false;
  if (v.includes("${") || v.startsWith("{{") || v.startsWith("$")) return false;
  if (isToken(v)) return false;
  if (/^[*xX•#.\-_ ]+$/.test(v)) return false;
  return true;
}
