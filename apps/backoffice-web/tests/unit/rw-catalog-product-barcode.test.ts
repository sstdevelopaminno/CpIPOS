import {expect,it} from "vitest";
import {catalogPrintHtml} from "@/lib/retail-wholesale/catalog-csv";

const row={id:"1",sku:"8850344004187",name:"Milk",category:null,price:10,is_active:true};
const batch="RWB-000000000021";
it("prints each SKU including leading zeros and repeats separately from the batch",()=>{
 const html=catalogPrintHtml([row,{...row,id:"2",sku:"0123456789012"},{...row,id:"3"}],"Branch",true,"now",batch);
 expect(html.match(/<svg /g)).toHaveLength(4);
 expect(html).toContain("</svg>0123456789012</td>");
 expect(html.split("</svg>"+row.sku+"</td>")).toHaveLength(3);
 expect(html).toContain(batch);
});
it("keeps unusual SKUs readable without interrupting other rows or changing blank forms",()=>{
 const html=catalogPrintHtml([null,"<script>"+"X".repeat(60),"ไทย",row.sku].map((sku,i)=>({...row,id:String(i),sku})),"Branch",false,"now");
 expect(html.match(/<svg /g)).toHaveLength(1);
 expect(html).toContain("&lt;script&gt;");
 expect(html).toContain("ไทย");
 expect(catalogPrintHtml([],"Branch",true,"now",batch,true).match(/<svg /g)).toHaveLength(1);
});
