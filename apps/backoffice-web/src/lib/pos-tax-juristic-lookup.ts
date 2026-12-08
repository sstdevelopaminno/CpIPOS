import "server-only";
import { isValidThaiTaxId, lookupThaiAddressByArea, type TaxBuyerSnapshot } from "@/lib/pos-tax-invoice";

type JuristicProfile = TaxBuyerSnapshot;
type LookupResult =
  | { status: "found"; profile: JuristicProfile; source: "dbd"; address_complete: boolean }
  | { status: "not_found" | "unavailable" };

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const str = (v: unknown, max = 500) => typeof v === "string" && v.trim().length <= max ? v.trim() : "";

export function isJuristicLookupId(id: unknown): id is string {
  // Never submit personal taxpayer IDs to the public company endpoint.
  return typeof id === "string" && /^0\d{12}$/.test(id) && isValidThaiTaxId(id);
}

export function parseDbdJuristic(raw: unknown, id: string): JuristicProfile | null {
  if (!isJuristicLookupId(id)) return null;
  const root = record(raw);
  if (record(root.status).code !== "1000" || !Array.isArray(root.data)) return null;
  const matches = root.data.map(entry => record(record(entry)["cd:OrganizationJuristicPerson"]))
    .filter(entry => entry["cd:OrganizationJuristicID"] === id);
  if (matches.length !== 1) return null;
  const entry = matches[0];
  const display_name = str(entry["cd:OrganizationJuristicNameTH"]);
  const type = str(entry["cd:OrganizationJuristicType"], 100);
  const entity_type = type.includes("บริษัท") ? "company" : type === "ห้างหุ้นส่วนจำกัด" ? "limited_partnership" : null;
  if (!display_name || !entity_type) return null;
  const addr = record(record(entry["cd:OrganizationJuristicAddress"])["cr:AddressType"]);
  return {
    tax_id: id, entity_type, display_name, address_line: str(addr["cd:Address"]),
    subdistrict: str(record(addr["cd:CitySubDivision"])["cr:CitySubDivisionTextTH"], 120),
    district: str(record(addr["cd:City"])["cr:CityTextTH"], 120),
    province: str(record(addr["cd:CountrySubDivision"])["cr:CountrySubDivisionTextTH"], 120),
    postal_code: ""
  };
}

export async function lookupDbdJuristic(id: string): Promise<LookupResult> {
  if (!isJuristicLookupId(id)) return { status: "not_found" };
  try {
    const res = await fetch("https://openapi.dbd.go.th/api/v1/juristic_person/" + id, {
      headers: { Accept: "application/json" }, cache: "no-store",
      redirect: "error", signal: AbortSignal.timeout(5000)
    });
    if (res.status === 404) return { status: "not_found" };
    if (!res.ok || !res.headers.get("content-type")?.toLowerCase().includes("json") || !res.body) return { status: "unavailable" };
    const reader = res.body.getReader();
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 128000) { void reader.cancel().catch(() => undefined); return { status: "unavailable" }; }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    const raw: unknown = JSON.parse(new TextDecoder().decode(data));
    const profile = parseDbdJuristic(raw, id);
    if (!profile) return { status: "not_found" };
    // DBD registered-office response does not always include postal code.
    // Use the existing postal geography dataset; leave missing/ambiguous data for manual entry.
    const area = await lookupThaiAddressByArea(profile).catch(() => null);
    if (area) Object.assign(profile, { postal_code: area.postal_code, subdistrict: area.subdistrict, district: area.district, province: area.province });
    return { status: "found", source: "dbd", profile, address_complete: Boolean(area && profile.address_line) };
  } catch { return { status: "unavailable" }; }
}
