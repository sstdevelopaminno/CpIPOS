# POS-118 — Local QA / Hardware acceptance (24 Dec 2026)

สถานะ: **RELEASE HOLD** — เจ้าของอนุมัติทดสอบบนคอมหน้างานแบบ Local ไม่เช่า Cloud เพิ่ม และยืนยันให้ครัวทำอาหารต่อเมื่อรับเงินแล้ว

Branch: `feat/pos118-ingredient-priced-portions-20261224` · PR #845
จุดประสงค์: ทดสอบราคาเพิ่มตามชนิดเส้น การตัดและคืนสต๊อก ชำระเงินสด ส่งครัวและใบยกเลิก โดยใช้ข้อมูลสังเคราะห์เท่านั้น

## 1. ก่อนเริ่ม (คอม QA โดยเฉพาะ)

- ไม่ใช้โฟลเดอร์ checkout ของเครื่องขาย ไม่ใช้บัญชีหรือรหัสผ่านร้านจริง ไม่ copy production database / .env / print-agent token
- ต้องมี Git, Node 22–24, Corepack/pnpm, Docker Desktop (local engine), Supabase CLI และ PostgreSQL client `psql` ใน PATH
- ห้าม `supabase link`, `db push`, `db reset --linked`, remote SQL, เปิด port ออกอินเทอร์เน็ต หรือ deploy
- ใช้คอมที่มีทรัพยากรพอ มีสิทธิ์ดาวน์โหลด dependency/image ตามปกติ; ไม่มีการสร้าง Cloud project หรือค่าเช่าเพิ่ม
- หากเครื่องมี Supabase stack อื่นบน port 54321/54322 อยู่แล้ว **หยุด** ใช้เครื่องแยกหรือแยกสภาพแวดล้อมก่อน ห้ามหยุด/ลบ stack ของงานอื่น

เปิด Terminal/PowerShell ในโฟลเดอร์ใหม่:

```powershell
git clone --branch feat/pos118-ingredient-priced-portions-20261224 --single-branch https://github.com/sstdevelopaminno/CpIPOS.git CpiPOS-POS118-QA
cd CpiPOS-POS118-QA
git rev-parse HEAD
node scripts/qa/pos118-local-qa.mjs fixture
```

คำสั่ง fixture สร้าง PostgreSQL 17 container ชั่วคราว ไม่ publish port ไม่ต่อ network และอ่านเฉพาะโฟลเดอร์ทดสอบ/SQL จาก checkout; ลบเฉพาะ container นี้เมื่อจบ ผลที่ต้องได้ `QA_FIXTURE_PASS` ไม่ใช่ Hardware PASS

## 2. เตรียม Local UI

```powershell
corepack pnpm install --frozen-lockfile
supabase start
node scripts/qa/pos118-local-qa.mjs preflight
node scripts/qa/pos118-local-qa.mjs install-candidates --confirm-fresh-local
```

ต้องได้ `QA_LOCAL_BOUNDARY_PASS; scope=empty` ก่อน install และ `QA_CANDIDATES_INSTALLED_LOCAL_ONLY` หลัง install
ถ้า migration startup, schema, CLI key format หรือ candidate ใดไม่ผ่าน ให้หยุดและแจ้งข้อความผิดพลาดที่ไม่รวม credentials; ไม่แก้ production และไม่ข้าม preflight
ห้ามโหลดไฟล์ BASELINE-FIXTURE เข้าฐาน UI เพราะมีไว้สำหรับ fixture เท่านั้น
ชุด SQL candidate มีหลาย transaction แยกกัน: หากตอนหนึ่งล้มเหลว ห้ามรันซ้ำทับ ให้ผู้พัฒนาตรวจผลและสร้างสภาพแวดล้อม QA ใหม่ที่ทิ้งได้

เปิด Supabase Studio **Local** (ปกติ http://127.0.0.1:54323) สร้าง Auth user ใหม่หนึ่งคน `qa-pos118@example.test` โดยยืนยันอีเมลใน Local Studio ตั้งรหัสผ่าน QA ใหม่เอง ไม่แชร์ ไม่ใช้บัญชีจริง แล้วรัน:

```powershell
node scripts/qa/pos118-local-qa.mjs seed --confirm-synthetic
node scripts/qa/pos118-local-qa.mjs serve
```

เปิด http://127.0.0.1:3000 และเข้าสู่ระบบด้วยบัญชี QA
ชุด seed เป็นข้อมูลสังเคราะห์ (IDs ของ scope/สินค้า/เส้นตรง allowlist เพื่อทดสอบ guard; ชื่อร้าน รหัสร้าน ผู้ใช้ SKU ยอดสต๊อกและโต๊ะเป็น QA)
ราคาทดสอบ: ต้มยำ 60/70, โฟยำ 60/70, น้ำใส 50/60; 7 เส้นเริ่ม 100 กรัม; สูตร 1 กรัมต่อชุด; ยังไม่ตั้งราคาเพิ่ม
ให้ตั้งค่า package/feature ที่จำเป็นของ QA ตามพฤติกรรม UI, PIN เจ้าของ, เปิดกะ, โซนครัว, เส้นทางและเครื่องพิมพ์ QA ผ่าน UI/Local Studio เท่านั้น โดยไม่เปิดสิทธิ์ข้าม tenant ไม่ bypass guard ไม่โอนเงิน
หากสมัคร package/feature UI หรือเปิดกะไม่ได้ ให้หยุดส่งหลักฐาน; ห้ามคัดลอกการตั้งค่าของร้านจริงหรือปลด guard
ชุดเริ่มระบบนี้ยังต้องรับรองกับ Supabase CLI และ migrations จริงบนคอมหน้างาน; การผ่าน fixture ไม่รับรองว่าสตาร์ท UI ได้

## 3. เครื่อง POS และครัวจริง

เมื่อ UI แบบ loopback ผ่านแล้ว ให้ใช้เครือข่ายทดสอบส่วนตัวที่แยกจากการขายจริงและอินเทอร์เน็ตขาออก (ไม่ใช้ public Wi-Fi / public tunnel / port forwarding)
ให้ firewall อนุญาตเฉพาะอุปกรณ์ QA ใน LAN เข้าถึงพอร์ต 3000 และ 54321; ไม่อนุญาต LAN เข้าถึง DB 54322 หรือ Studio 54323
หยุด local server ด้วย Ctrl+C แล้วเปิดใหม่:

```powershell
node scripts/qa/pos118-local-qa.mjs serve-lan 192.168.x.x --confirm-isolated-lan
```

แทน IP ด้วย IPv4 จริงของ **คอม QA** (runner ตรวจว่าเป็น private IP ที่อยู่บนเครื่อง) บน LAN ทดสอบ เปิด browser เครื่อง POS และเครื่องครัวที่ http://IP-คอม-QA:3000
ทดสอบเครื่องจริงผ่าน browser ก่อน การพิมพ์ native ต้องใช้ app/print agent QA ที่กำหนด server URL เป็น QA และเข้า scope สังเคราะห์ได้เท่านั้น **APK เดิมที่ชี้ Production ไม่ใช่ชุด QA นี้**; ห้ามเชื่อม print agent ร้านจริงเข้าระบบทดสอบ
ใช้กระดาษทดสอบที่ติดป้าย QA และไม่ส่งเข้าครัวที่กำลังรับออร์เดอร์จริง
ถ้าการเชื่อมต่อ/print-agent/native bridge ไม่รองรับ local URL/HTTP ให้ถือว่า UAT ยังไม่ผ่าน จัดทำ QA build แยกก่อน ห้ามแก้ความปลอดภัยหรือ reuse credentials

## 4. Acceptance checklist — ต้องทดสอบพร้อมหลักฐานจริง

| Case | การทดสอบ | ผลที่ต้องได้ |
|---|---|---|
| A1 | ตั้งเส้น QA 1 +10 บาท/ชุด, เส้น QA 2 +15 บาท/ชุด | ราคาเพิ่มบันทึกเฉพาะ QA manager; เส้นอื่น unset |
| A2 | โฟยำพิเศษ 70 + เส้น QA 1 หนึ่งชุด | 70 บาท; หักเส้น QA 1 ครั้งเดียว |
| A3 | โฟยำพิเศษ 70 + เส้น QA 1 สองชุด | 80 บาท; หัก 2 กรัม ไม่หักเส้นอื่น |
| A4 | ต้มยำพิเศษ 70 หนึ่งชุด + โฟยำ 80 | รวม 150 บาท, ยืนยันเข้าครัวสำเร็จ; จำนวนเส้น/หมายเหตุตรง |
| A5 | โฟยำพิเศษ 70 + เส้น QA 2 สองชุด | 85 บาท; คิดราคาตามเส้น ไม่ใช้ +10 แบบตายตัว |
| A6 | เลือกเส้นเพิ่มที่ยังไม่กำหนดราคา | ระบบไม่อนุญาตยืนยันราคาที่ไม่ทราบ |
| A7 | บิล 80 ชำระเงินสด 100 ขณะครัวกำลังทำ | ทอน 20; บิล completed; สต๊อกไม่หักซ้ำ; ใบเสร็จจริงหนึ่งใบ |
| A8 | หลังรับเงิน ครัวเปลี่ยนสถานะเป็น preparing/ready/served ตามระบบ | ครัวไม่ถูกยกเลิกเพียงเพราะชำระแล้ว; งานพิมพ์เดิมเดินต่อ |
| A9 | ยกเลิกบิลก่อนรับเงินด้วย PIN เจ้าของ | คืนสต๊อกตามที่หักจริง; หยุดงานเดิม; ใบยกเลิกครัวหนึ่งใบ |
| A10 | จำลองหลุดเชื่อมต่อหลังส่งคำขอ จึงกดซ้ำด้วยคำขอเดิม | ไม่สร้างบิล รับเงิน หัก/คืนสต๊อก หรือใบครัวซ้ำ |
| A11 | เรียกจากเครื่องอื่นหรือแก้ราคาตามใจ | ไม่อนุญาต; ไม่มีการขยาย scope |
| A12 | เปิดโต๊ะใหม่หลังปิดบิลเดิม แล้ว retry บิลเดิม | ไม่ปิดโต๊ะลูกค้ารายใหม่ |
| A13 | ตรวจทางโอน, INET, QR และคืนเงินบิลที่ชำระแล้ว | Feature ยังไม่พร้อม: ต้องปิดกั้นอย่างชัดเจน; ห้ามชำระเงินจริง; ยังเป็น release blocker จน integration ผ่าน |

บันทึก commit SHA, วันเวลา, browser/OS, device QA, ID บิล QA, ยอดราคากับสต๊อกก่อน-หลัง, สถานะ KDS, รูปใบพิมพ์ QA, PASS/FAIL แต่ละเคส
ส่งเฉพาะหลักฐานที่ไม่ประกอบด้วย PIN, auth token, service key, รหัสผ่าน หรือลูกค้าจริง

## 5. Release gate

ยังไม่มีหลักฐาน Hardware UAT, ความเข้ากันได้ของ full local schema, การชำระอื่นนอกเงินสด, Final Security Review หรือ Full CI PASS
Full CI ที่ head f6e876e3: app 2,388/2,388; release preflight 169/171 (print/core baseline protected drift). Build ถูก skip
ห้าม refresh protected fingerprint เพียงเพื่อให้ CI ผ่าน; ต้องทำตาม change-control พร้อมหลักฐาน regression/พิมพ์จริงและ security review
ห้าม merge, migration หรือ deploy ก่อน UAT + Security + CI + change control ผ่าน และตรวจ rollout scope POS-118 จริง
