import { redirect } from "next/navigation";
export default async function Page({searchParams}:{searchParams:Promise<{shift_id?:string}>}){
  const query=await searchParams;
  redirect("/preview/pos/shift/expenses"+(query.shift_id?"?shift_id="+encodeURIComponent(query.shift_id):""));
}
