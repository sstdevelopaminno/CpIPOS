import { describe, expect, it, vi, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import { parseDbdJuristic, isJuristicLookupId, lookupDbdJuristic } from "@/lib/pos-tax-juristic-lookup";
import { buildTaxInvoicePrintHtml, type TaxBuyerSnapshot, lookupThaiAddressByArea } from "@/lib/pos-tax-invoice";
const taxId = "0125561003169";
const example = {
  status: {code: "1000"}, data: [{"cd:OrganizationJuristicPerson": {
    "cd:OrganizationJuristicID": taxId, "cd:OrganizationJuristicNameTH": "บริษัท ทดสอบ จำกัด",
    "cd:OrganizationJuristicType": "บริษัทจำกัด",
    "cd:OrganizationJuristicAddress": {"cr:AddressType": {
      "cd:Address": "1 ถนนทดสอบ",
      "cd:CitySubDivision": {"cr:CitySubDivisionTextTH": "ลาดพร้าว"},
      "cd:City": {"cr:CityTextTH": "เขตลาดพร้าว"},
      "cd:CountrySubDivision": {"cr:CountrySubDivisionTextTH": "กรุงเทพมหานคร"}
    }}
  }}]
};
const geo = {provinceNameTh:"กรุงเทพมหานคร", districtNameTh:"ลาดพร้าว", subdistrictNameTh:"ลาดพร้าว", postalCode:10230, provinceCode:10, districtCode:1038, subdistrictCode:103801};
afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as typeof globalThis & {__cpiposThaiAddressCache?:unknown}).__cpiposThaiAddressCache;
});
describe("tax invoice company lookup", () => {
  it("matches only exact validated corporate ID and maps official nested DBD address", () => {
    expect(isJuristicLookupId(taxId)).toBe(true);
    expect(isJuristicLookupId("1234567890121")).toBe(false);
    expect(isJuristicLookupId("0125561003160")).toBe(false);
    expect(parseDbdJuristic(example,taxId)).toMatchObject({tax_id:taxId,display_name:"บริษัท ทดสอบ จำกัด", address_line:"1 ถนนทดสอบ", subdistrict:"ลาดพร้าว",district:"เขตลาดพร้าว",province:"กรุงเทพมหานคร",postal_code:""});
    expect(parseDbdJuristic(example,"0135565000164")).toBeNull();
    expect(parseDbdJuristic({...example,data:[...example.data,...example.data]},taxId)).toBeNull();
  });
  it("maps area to a unique canonical postal record, does not guess multiple postcodes", async () => {
    vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(Response.json([geo,{...geo,postalCode:10231}])));
    expect(await lookupThaiAddressByArea({subdistrict:"ลาดพร้าว",district:"เขตลาดพร้าว",province:"กรุงเทพมหานคร"})).toBeNull();
  });
  it("uses fixed HTTPS source and fills postcode using existing geography", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(example)).mockResolvedValueOnce(Response.json([geo]));
    vi.stubGlobal("fetch",fetcher);
    expect(await lookupDbdJuristic(taxId)).toMatchObject({status:"found",address_complete:true, profile:{postal_code:"10230",district:"ลาดพร้าว"}});
    expect(fetcher.mock.calls[0][0]).toBe("https://openapi.dbd.go.th/api/v1/juristic_person/"+taxId);
    expect(fetcher.mock.calls[0][1]).toMatchObject({redirect:"error",cache:"no-store"});
  });
  it("handles unreachable provider, incomplete address, and never sends personal IDs",async () => {
    const fetcher=vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(Response.json(example)).mockResolvedValueOnce(Response.json([]));
    vi.stubGlobal("fetch",fetcher);
    expect(await lookupDbdJuristic("1234567890121")).toEqual({status:"not_found"});
    expect(fetcher).not.toHaveBeenCalled();
    expect(await lookupDbdJuristic(taxId)).toEqual({status:"unavailable"});
    expect(await lookupDbdJuristic(taxId)).toMatchObject({status:"found",address_complete:false,profile:{postal_code:""}});
  });
});
describe("tax invoice thermal layout",()=>{
  it.each([58,80] as const)("uses bounded centered content on %imm media without changing invoice snapshot",width=>{
    const buyer:TaxBuyerSnapshot={entity_type:"company",display_name:"บริษัท ทดสอบ <ยาวมาก> จำกัด",tax_id:taxId,address_line:"ที่อยู่".repeat(80),subdistrict:"ลาดพร้าว",district:"ลาดพร้าว",province:"กรุงเทพมหานคร",postal_code:"10230"};
    const html=buildTaxInvoicePrintHtml({invoiceNo:"TAX-00001",issuedAt:"2026-12-07T00:00:00Z",paperWidthMm:width,seller:{display_name:"ผู้ขาย",tax_id:taxId,branch_no:"00000",address:"ที่อยู่ผู้ขาย",phone:""},buyer,order:{order_id:"o1",order_no:"00001",created_at:"2026-12-07T00:00:00Z",paid_at:null,subtotal:100,discount_amount:0,tax_total:7,grand_total:107,paid_total:107,customer_name:null},items:[{name:"สินค้า".repeat(50),quantity:1,unit_price:100,line_total:100}],tax:{source:"order_snapshot",tax_total:7,lines:[],warning:null}});
    expect(html).toContain("@page{size:"+width+"mm auto;margin:0}");
    expect(html).toContain("max-width:"+(width===80?68:45)+"mm;margin:0 auto");
    expect(html).toContain(".doc{width:calc(100% - 2mm)");
    expect(html).toContain(`data-paper-width-mm="${width}"`);
    expect(html).not.toContain(`@page{size:${width === 80 ? 58 : 80}mm`);
    expect(html).toContain("*{box-sizing:border-box}");
    expect(html).toContain("table-layout:fixed");
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).toContain("TAX-00001");
    expect(html).toContain("฿107.00");
    expect(html).toContain("&lt;ยาวมาก&gt;");
  });
});
