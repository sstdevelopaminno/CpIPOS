import Link from "next/link";
import {requireItSupport} from "@/lib/it-admin-guard";
import {RwRentalCatalogPanel} from "@/components/it-admin/rw-rental-catalog-panel";
export const dynamic="force-dynamic";
export default async function RwRentalCatalogPage({params}:{params:Promise<{tenantId:string}>}){
 await requireItSupport();
 const {tenantId}=await params;
 return <section className="surface"><Link href="/it-admin/tenants">กลับไปรายการร้านค้า</Link><h2>ตรวจสอบสิทธิ์ CUSTOM RW</h2><RwRentalCatalogPanel tenantId={tenantId}/></section>;
}
