package com.cpipos.pos

import java.io.OutputStream
import org.junit.Assert.*
import org.junit.Test

class Qa51LocalTestPolicyTest {
    @Test fun qa63WarmExperimentDoesNotAlterStableFinishingOrOtherBuild() {
        val select = Qa51LocalTestPolicy::qa63Options
        assertEquals(Qa51LocalTestPolicy.Qa63Options(false,true), select("1.0.36",63,true,true,true,true))
        assertEquals(Qa51LocalTestPolicy.Qa63Options(true,true), select("1.0.36",63,true,false,true,true))
        assertEquals(Qa51LocalTestPolicy.Qa63Options(false,true), select("1.0.36",63,true,false,false,true))
        assertEquals(Qa51LocalTestPolicy.Qa63Options(false,false), select("1.0.36",62,true,false,true,true))
        assertEquals(Qa51LocalTestPolicy.Qa63Options(false,false), select("1.0.36",63,false,false,true,true))
        assertEquals(Qa51LocalTestPolicy.Qa63Options(false,false), select("1.0.36",63,true,false,false,false))
    }
    @Test fun qa63RemainsExactSinglePrinterBuildAndDoesNotEnableLegacyQa() {
        assertTrue(Qa51LocalTestPolicy.isSinglePrinterBuild("1.0.36",62))
        assertTrue(Qa51LocalTestPolicy.isSinglePrinterBuild("1.0.36",63))
        assertTrue(Qa51LocalTestPolicy.isSinglePrinterBuild("1.0.36",64))
        assertTrue(Qa51LocalTestPolicy.isSinglePrinterBuild("1.0.36",65))
        assertTrue(Qa51LocalTestPolicy.isSinglePrinterBuild("1.0.36",66))
        assertFalse(Qa51LocalTestPolicy.isSinglePrinterBuild("1.0.36",67))
        assertFalse(Qa51LocalTestPolicy.isSinglePrinterBuild("1.0.37",63))
        assertTrue(Qa51LocalTestPolicy.isQa63FlowBuild("1.0.36",63))
        assertFalse(Qa51LocalTestPolicy.isQa63FlowBuild("1.0.36",62))
        assertFalse(Qa51LocalTestPolicy.isBuild("1.0.36",63))
        assertFalse(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",63,"POS-118"))
    }

    @Test fun qa64OnlyExactCheckoutAndCalibrationCanDrainAndShareWarmSocket() {
        val receipt = Qa51LocalTestPolicy.Qa64Checkout("receipt", "pos_payment", "receipt",
            "receipt_html_v1", true, true, false, "", "Receipt", true, "", "", -1, -1, -1)
        val drawer = receipt.copy(source = "cash_drawer_controller", purpose = "", format = "",
            htmlPresent = false, command = "open_cash_drawer", payloadText = "OPEN_CASH_DRAWER",
            eventId = "12345678-1234-4234-8234-123456789abc", trigger = "cash_payment", pin = 0, onMs = 50, offMs = 250)
        fun allowed(s: Qa51LocalTestPolicy.Qa64Checkout, code: Int = 64, scope: Boolean = true) =
            Qa51LocalTestPolicy.allowsQa64Checkout("1.0.36", code, scope, s)
        assertTrue(allowed(receipt))
        assertTrue(allowed(drawer))
        assertFalse(allowed(receipt, 63))
        assertTrue(allowed(receipt, 65))
        assertTrue(allowed(drawer, 65))
        assertTrue(allowed(receipt, 66))
        assertTrue(allowed(drawer, 66))
        assertFalse(allowed(receipt, 67))
        assertFalse(allowed(receipt,65,false))
        assertFalse(allowed(receipt, scope = false))
        assertFalse(allowed(drawer, scope = false))
        for (invalid in listOf(receipt.copy(role = "kitchen"), receipt.copy(source = "pos_payment_notice"),
            receipt.copy(source = "receipt_history_reprint"), receipt.copy(orderPresent = false),
            receipt.copy(testPrint = true), receipt.copy(htmlPresent = false),
            receipt.copy(command = "open_cash_drawer"), receipt.copy(payloadText = "OPEN_CASH_DRAWER"),
            drawer.copy(trigger = "manual"), drawer.copy(drawerEnabled = false), drawer.copy(eventId = "bad"),
            drawer.copy(onMs = 52), drawer.copy(pin = 1), drawer.copy(offMs = 248), drawer.copy(htmlPresent = true),
            drawer.copy(orderPresent = false), drawer.copy(testPrint = true))) assertFalse(allowed(invalid))
        assertTrue(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",64,"POS-118"))
        assertFalse(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",64,"POS-119"))
        assertTrue(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",65,"POS-118"))
        assertFalse(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",65,"POS-119"))
        assertTrue(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",66,"POS-118"))
        assertFalse(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",66,"POS-119"))
        assertFalse(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.36",67,"POS-118"))
        assertFalse(Qa51LocalTestPolicy.allowsActiveClaimDrain("1.0.37",64,"POS-118"))
        assertEquals(Qa51LocalTestPolicy.Qa63Options(false,true),
            Qa51LocalTestPolicy.qa63Options("1.0.36",64,true,false,false,true))
        assertFalse(Qa51LocalTestPolicy.isBuild("1.0.36",64))
    }

    @Test fun qa65SmoothRasterRequiresEveryCheckoutGuardAndExactBuild() {
        val use = Qa51LocalTestPolicy::useQa65SmoothRaster
        assertTrue(use("1.0.36",65,true,true,true))
        assertFalse(use("1.0.36",64,true,true,true))
        assertFalse(use("1.0.36",66,true,true,true))
        assertFalse(use("1.0.37",65,true,true,true))
        assertFalse(use("1.0.36",65,false,true,true))
        assertFalse(use("1.0.36",65,true,false,true))
        assertFalse(use("1.0.36",65,true,true,false))
        assertFalse(Qa51LocalTestPolicy.isBuild("1.0.36",65))
        assertTrue(Qa51LocalTestPolicy.usesGuardedWarmConnection("1.0.36",65))
        assertEquals(Qa51LocalTestPolicy.Qa63Options(false,true),
            Qa51LocalTestPolicy.qa63Options("1.0.36",65,true,false,false,true))
    }

    @Test fun qa66RemoteQrPollCapsOnlyHealthyExactSession() {
        fun delay(original:Long=30, version:String="1.0.36", code:Int=66,
            agent:String?=Qa51LocalTestPolicy.AGENT, device:String?="POS-118", session:Boolean=true, healthy:Boolean=true) =
            Qa51LocalTestPolicy.qa66IdleDelay(original,version,code,agent,device,session,healthy)
        assertEquals(3L,delay())
        assertEquals(1L,delay(original=1))
        assertEquals(3L,delay(original=8))
        assertEquals(30L,delay(code=65))
        assertEquals(30L,delay(code=67))
        assertEquals(30L,delay(version="1.0.37"))
        assertEquals(30L,delay(agent="other"))
        assertEquals(30L,delay(device="POS-119"))
        assertEquals(30L,delay(session=false))
        assertEquals(30L,delay(healthy=false))
    }

    @Test fun qa66OnlyKnownLeasedDocumentsMayAccelerate() {
        val receipt=Qa51LocalTestPolicy.Qa66Document("receipt","pos_payment","receipt","receipt_html_v1",
            "", "", "", true,false,true,false,"","Receipt")
        val kitchen=receipt.copy(role="kitchen",source="kitchen_ticket_dispatch",purpose="kitchen",
            format="kitchen_ticket_html_v1",documentType="kitchen_ticket",event="new",kitchenTicketPresent=true)
        val notice=receipt.copy(source="pos_payment_notice",purpose="payment_slip",
            format="payment_notice_html_v1",documentType="payment_notice")
        val qr=receipt.copy(source="pos_receipt_modal",purpose="",format="",printFormat="html_58mm",orderPresent=false)
        val tableQr=receipt.copy(source="pos_table_qr_print",documentType="table_qr",format="",orderPresent=false)
        fun allow(doc:Qa51LocalTestPolicy.Qa66Document, code:Int=66, scope:Boolean=true)=
            Qa51LocalTestPolicy.allowsQa66Document("1.0.36",code,scope,doc)
        for (doc in listOf(receipt,kitchen,kitchen.copy(event="add"),kitchen.copy(event="cancel"),notice,qr,tableQr)) {
            assertTrue(allow(doc))
            assertFalse(allow(doc,65))
            assertFalse(allow(doc,67))
            assertFalse(allow(doc,scope=false))
            assertFalse(allow(doc.copy(htmlPresent=false)))
            assertFalse(allow(doc.copy(testPrint=true)))
            assertFalse(allow(doc.copy(command="open_cash_drawer")))
        }
        assertFalse(allow(kitchen.copy(kitchenTicketPresent=false)))
        assertFalse(allow(kitchen.copy(event="unknown")))
        assertFalse(allow(kitchen.copy(role="receipt")))
        assertFalse(allow(receipt.copy(orderPresent=false)))
        assertFalse(allow(notice.copy(format="receipt_html_v1")))
        assertFalse(allow(qr.copy(printFormat="raw")))
        assertFalse(allow(receipt.copy(source="shift_open")))
        assertFalse(allow(receipt.copy(source="cash_drawer_controller")))
        val raster=Qa51LocalTestPolicy::useQa66Raster
        assertTrue(raster("1.0.36",66,true,true,true,false))
        assertFalse(raster("1.0.36",66,true,true,true,true))
        assertFalse(raster("1.0.36",66,true,false,true,false))
        assertFalse(raster("1.0.36",66,false,true,true,false))
        assertFalse(raster("1.0.36",66,true,true,false,false))
        assertFalse(raster("1.0.36",65,true,true,true,false))
    }

    private val policy = Qa51LocalTestPolicy

    @Test fun scopeRequiresEveryIdentifierAndRole() {
        fun allowed(agent: String? = policy.AGENT, code: String? = policy.DEVICE_CODE,
            tenant: String? = policy.TENANT, branch: String? = policy.BRANCH, device: String? = policy.DEVICE,
            session: String? = "active", status: String? = "active", role: String? = "owner",
            block: Boolean = false) = policy.allowsSession(agent, code, tenant, branch, device, session, status, role, block)
        assertTrue(policy.isBuild("1.0.36", 55))
        assertFalse(policy.isBuild("1.0.36", 50))
        assertFalse(policy.isBuild("1.0.36", 51))
        assertFalse(policy.isBuild("1.0.36", 53))
        assertFalse(policy.isBuild("1.0.36", 52))
        assertFalse(policy.isBuild("1.0.37", 55))
        assertFalse(policy.isBuild("1.0.36", 54))
        assertTrue(policy.isBuild("1.0.36", 56))
        assertTrue(policy.isBuild("1.0.36", 57))
        assertTrue(policy.isBuild("1.0.36", 58))
        assertTrue(policy.isBuild("1.0.36", 59))
        assertTrue(policy.isBuild("1.0.36", 60))
        assertTrue(policy.isBuild("1.0.36", 61))
        assertFalse(policy.isBuild("1.0.36", 62))
        assertTrue(policy.showLocalTestControl("1.0.36", 55))
        assertFalse(policy.showLocalTestControl("1.0.36", 56))
        assertTrue(allowed())
        assertTrue(allowed(role = "manager"))
        assertFalse(allowed(agent = null))
        assertFalse(allowed(code = "POS-119"))
        assertFalse(allowed(tenant = "other"))
        assertFalse(allowed(branch = "other"))
        assertFalse(allowed(device = "other"))
        assertFalse(allowed(session = null))
        assertFalse(allowed(status = "inactive"))
        assertFalse(allowed(role = "cashier"))
        assertFalse(allowed(block = true))
    }

    @Test fun qa61PreservesActiveClaimDrainOnlyOnPilotStation() {
        for (code in 50..61) assertTrue(policy.allowsActiveClaimDrain("1.0.36", code, "POS-118"))
        assertFalse(policy.allowsActiveClaimDrain("1.0.36", 49, "POS-118"))
        assertFalse(policy.allowsActiveClaimDrain("1.0.36", 62, "POS-118"))
        assertFalse(policy.allowsActiveClaimDrain("1.0.37", 61, "POS-118"))
        assertFalse(policy.allowsActiveClaimDrain("1.0.36", 61, "POS-119"))
        assertFalse(policy.allowsActiveClaimDrain("1.0.36", 61, null))
    }

    @Test fun qa60CutterCalibrationNeverChangesOldOrUnscopedTransport() {
        assertEquals("feed", policy.cutterVariant("1.0.36", 59, true, true, "full", "legacy"))
        assertEquals("feed", policy.cutterVariant("1.0.37", 60, true, true, "full", "legacy"))
        assertEquals("feed", policy.cutterVariant("1.0.36", 60, false, true, "full", "legacy"))
        assertEquals("feed", policy.cutterVariant("1.0.36", 60, true, false, "full", "legacy"))
        assertEquals("legacy", policy.cutterVariant("1.0.36", 60, true, true, "full", "legacy"))
        assertEquals("feed", policy.cutterVariant("1.0.36", 60, true, true, "full", "feed"))
        listOf("full" to "unexpected", "partial" to "legacy", "" to "legacy").forEach { (mode, variant) ->
            try {
                policy.cutterVariant("1.0.36", 60, true, true, mode, variant)
                fail("Invalid calibrated cut configuration must fail closed")
            } catch (_: IllegalArgumentException) {}
        }
    }

    @Test fun queuedJobsCannotUseTestPrinterEvenViaAliasOrNameFallback() {
        assertTrue(policy.blocksQueuedPrinter(policy.TEST_PROFILE, null, null))
        assertTrue(policy.blocksQueuedPrinter("other", policy.TEST_MAC.lowercase(), null))
        assertTrue(policy.blocksQueuedPrinter("other", null, policy.TEST_MAC))
        assertFalse(policy.blocksQueuedPrinter(policy.MAIN_PROFILE, policy.MAIN_MAC, null))
        assertFalse(policy.allowsQueuedBluetoothTarget("other", policy.TEST_MAC))
        assertFalse(policy.allowsQueuedBluetoothTarget(policy.MAIN_PROFILE, policy.TEST_MAC))
        assertFalse(policy.allowsQueuedBluetoothTarget(policy.MAIN_PROFILE, "01:02:03:04:05:06"))
        assertTrue(policy.allowsQueuedBluetoothTarget(policy.MAIN_PROFILE, policy.MAIN_MAC))
        assertTrue(policy.allowsQueuedBluetoothTarget("other", "01:02:03:04:05:06"))
    }

    @Test fun liveReceiptRouteRequiresExactServerScopeAndExplicitActivation() {
        val valid = Qa51LocalTestPolicy.LiveReceiptScope(
            policy.AGENT, policy.AGENT, policy.DEVICE_CODE, policy.TENANT, policy.BRANCH,
            policy.TEST_PROFILE, policy.TEST_PROFILE, policy.TEST_MAC, "", "bluetooth", "BLUETOOTH_BRIDGE",
            80, 80, true, true, true, true, policy.DEVICE_CODE, true, "receipt", true,
            "receipt", policy.TEST_DEVICE, policy.DEVICE_CODE, "pos_payment", false, true, false
        )
        assertTrue(policy.allowsLiveReceipt(valid))
        val notice = valid.copy(qa61NoticeEnabled=true, documentType="payment_notice",
            source="pos118_verified_payment_notice", routingSource="assignment", routingPurpose="payment_slip",
            noticeOrderId="12345678-1234-1234-1234-123456789abc", noticePayloadOrderId="12345678-1234-1234-1234-123456789abc",
            noticePaymentStatus="pending", noticePayloadFormat="payment_notice_html_v1", noticeCopyNumber=1, noticeCopyCount=1)
        assertTrue(policy.allowsLiveReceipt(notice))
        assertFalse(policy.allowsQa58ReceiptReuse("1.0.36",61,notice,true))
        assertFalse(policy.allowsQa57Drawer(notice))
        listOf(notice.copy(qa61NoticeEnabled=false), notice.copy(source="pos_payment_notice"),
            notice.copy(source="pos_payment",routingPurpose="receipt"), notice.copy(documentType="receipt"),
            notice.copy(routingSource="legacy_role"), notice.copy(routingPurpose="receipt"),
            notice.copy(noticeOrderId="bad"), notice.copy(noticePayloadOrderId=null),
            notice.copy(noticePaymentStatus="paid"), notice.copy(noticePayloadFormat="receipt_html_v1"),
            notice.copy(noticeCopyCount=2), notice.copy(noticeCopyNumber=2),
            notice.copy(orderPresent=false), notice.copy(testPrint=true), notice.copy(drawer=true),
            notice.copy(tenant="other"), notice.copy(branch="other"), notice.copy(deviceCode="POS-119"),
            notice.copy(claimedBy="other"), notice.copy(routedDevice="other"), notice.copy(printerProfile=policy.MAIN_PROFILE),
            notice.copy(address=policy.MAIN_MAC), notice.copy(sessionCurrent=false), notice.copy(documentWidth=58),
            notice.copy(htmlPresent=false), notice.copy(liveEnabled=false), notice.copy(autoCut=false)).forEach {
            assertFalse(policy.allowsLiveReceipt(it))
        }
        val reuse=valid.copy(routingSource="assignment")
        assertTrue(policy.allowsQa58ReceiptReuse("1.0.36",58,reuse,true))
        assertFalse(policy.allowsQa58ReceiptReuse("1.0.36",57,reuse,true))
        assertFalse(policy.allowsQa58ReceiptReuse("1.0.36",58,reuse,false))
        listOf(reuse.copy(routingSource="legacy_role"),reuse.copy(branch="other"),reuse.copy(source="shift_open"),reuse.copy(drawer=true),reuse.copy(sessionCurrent=false),reuse.copy(testPrint=true),reuse.copy(routedDevice="other"),reuse.copy(address=policy.MAIN_MAC)).forEach { assertFalse(policy.allowsQa58ReceiptReuse("1.0.36",58,it,true)) }
        assertTrue(policy.allowsQa58ReceiptReuse("1.0.36",59,reuse,true))
        val tableQr = valid.copy(orderPresent=false, qa59TableQrEnabled=true, documentType="table_qr",
            routingSource="assignment", source="pos_table_qr_print", tableQrSessionId="12345678-1234-1234-1234-123456789abc")
        assertTrue(policy.allowsLiveReceipt(tableQr))
        assertFalse(policy.allowsQa58ReceiptReuse("1.0.36",59,tableQr,true))
        listOf(tableQr.copy(qa59TableQrEnabled=false), tableQr.copy(tableQrSessionId=null), tableQr.copy(tableQrSessionId="invalid"),
            tableQr.copy(documentType="payment_qr"), tableQr.copy(source="pos_receipt_modal"), tableQr.copy(routingSource="legacy_role"),
            tableQr.copy(routedDevice="other"), tableQr.copy(routedCode="POS-119"), tableQr.copy(orderPresent=true), tableQr.copy(orderPresent=true,source="pos_payment"),
            tableQr.copy(testPrint=true), tableQr.copy(drawer=true), tableQr.copy(documentWidth=58),
            tableQr.copy(branch="other"), tableQr.copy(printerProfile=policy.MAIN_PROFILE), tableQr.copy(address=policy.MAIN_MAC),
            tableQr.copy(sessionCurrent=false), tableQr.copy(htmlPresent=false), tableQr.copy(liveEnabled=false)).forEach {
            assertFalse(policy.allowsLiveReceipt(it))
        }
        assertTrue(policy.allowsLiveReceipt(valid.copy(routingPurpose="reprint", source="receipt_history_reprint")))
        val food = valid.copy(source="pos_food_order_confirm", foodOrderEnabled=true, documentType="food_order")
        assertTrue(policy.allowsLiveReceipt(food))
        assertFalse(policy.allowsLiveReceipt(food.copy(foodOrderEnabled=false)))
        assertFalse(policy.allowsLiveReceipt(food.copy(documentType="receipt")))
        assertFalse(policy.allowsLiveReceipt(food.copy(drawer=true)))
        assertFalse(policy.allowsLiveReceipt(food.copy(routedDevice="other")))
        assertTrue(policy.allowsLiveReceipt(valid.copy(testPrint=true, orderPresent=false, routingPurpose=null, routedDevice=null, routedCode=null, source=null)))
        val shift = valid.copy(shiftReportEnabled=true, source="shift_open", documentType="shift_report",
            routingPurpose="shift_report", routingSource="assignment", orderPresent=false)
        assertTrue(policy.allowsLiveReceipt(shift))
        assertTrue(policy.allowsLiveReceipt(shift.copy(source="shift_close")))
        listOf(shift.copy(shiftReportEnabled=false), shift.copy(source="other"), shift.copy(documentType="food_order"),
            shift.copy(routingSource="legacy_role"), shift.copy(routedDevice="other"), shift.copy(orderPresent=true),
            shift.copy(drawer=true), shift.copy(testPrint=true)).forEach { assertFalse(policy.allowsLiveReceipt(it)) }
        val drawer = valid.copy(drawerEnabled=true, drawer=true, exactDrawerCommand=true, htmlPresent=false,
            source="cash_drawer_controller", drawerTrigger="cash_payment", drawerEventId="12345678-1234-1234-1234-123456789abc",
            drawerPin=0, drawerOnMs=50, drawerOffMs=250, routingPurpose=null, routedDevice=null, routedCode=null)
        assertTrue(policy.allowsQa57Drawer(drawer))
        assertTrue(policy.allowsQa57Drawer(drawer.copy(source="cash_drawer_controller", drawerTrigger="manual", orderPresent=false)))
        assertFalse(policy.allowsLiveReceipt(drawer))
        listOf(drawer.copy(drawerEnabled=false), drawer.copy(exactDrawerCommand=false), drawer.copy(drawerEventId=null),
            drawer.copy(drawerEventId="bad"), drawer.copy(drawerTrigger="transfer"), drawer.copy(orderPresent=false),
            drawer.copy(htmlPresent=true), drawer.copy(testPrint=true), drawer.copy(drawerPin=1),
            drawer.copy(drawerOnMs=100), drawer.copy(drawerOffMs=500), drawer.copy(branch="other"),
            drawer.copy(agent="other"), drawer.copy(sessionCurrent=false), drawer.copy(printerProfile=policy.MAIN_PROFILE),
            drawer.copy(address=policy.MAIN_MAC), drawer.copy(source="pos_payment"), drawer.copy(source="cash_drawer", drawerTrigger="manual", orderPresent=false)).forEach { assertFalse(policy.allowsQa57Drawer(it)) }
        val invalid = listOf(
            valid.copy(agent="other"),valid.copy(claimedBy="other"),valid.copy(deviceCode="POS-119"),
            valid.copy(tenant="other"),valid.copy(branch="other"),valid.copy(jobProfile=policy.MAIN_PROFILE),
            valid.copy(printerProfile=policy.MAIN_PROFILE),valid.copy(address=policy.MAIN_MAC),valid.copy(alias=policy.MAIN_MAC),
            valid.copy(mode="lan"),valid.copy(connection="LOCAL_BRIDGE"),valid.copy(width=58),valid.copy(documentWidth=58),
            valid.copy(enabled=false),valid.copy(qaOnly=false),valid.copy(liveEnabled=false),valid.copy(autoCut=false),
            valid.copy(profileDevice="POS-119"),valid.copy(sessionCurrent=false),valid.copy(role="report"),
            valid.copy(htmlPresent=false),valid.copy(routingPurpose="kitchen"),valid.copy(routedDevice="other"),
            valid.copy(routedCode="POS-119"),valid.copy(source="other"),valid.copy(testPrint=true),
            valid.copy(orderPresent=false),valid.copy(drawer=true)
        )
        invalid.forEach { assertFalse(policy.allowsLiveReceipt(it)) }
        assertTrue(policy.allowsQueuedBluetoothTarget(policy.TEST_PROFILE,policy.TEST_MAC,true))
        assertFalse(policy.allowsQueuedBluetoothTarget("other",policy.TEST_MAC,true))
        assertFalse(policy.allowsQueuedBluetoothTarget(policy.TEST_PROFILE,policy.MAIN_MAC,true))
        assertTrue(policy.allowsQueuedBluetoothTarget(policy.MAIN_PROFILE,policy.MAIN_MAC))
    }

    @Test fun syntheticRasterWritesAllPixelsInBoundedPacketsWithSingleDelayedCut() {
        val pixels = ByteArray(72 * 192) { (it * 37).toByte() }
        val raster = byteArrayOf(0x1D, 0x76, 0x30, 0, 72, 0, 192.toByte(), 0) + pixels + byteArrayOf(10,10,10)
        val payload = policy.payload(raster)
        val chunks = mutableListOf<ByteArray>()
        val waits = mutableListOf<Long>()
        val out = object : OutputStream() {
            override fun write(value: Int) { fail("Unexpected unpaced byte") }
            override fun write(bytes: ByteArray, offset: Int, length: Int) { chunks.add(bytes.copyOfRange(offset, offset + length)) }
        }
        policy.write(out, payload) { waits.add(it) }
        assertTrue(chunks.all { it.size <= 872 })
        assertArrayEquals(payload, chunks.fold(byteArrayOf()) { a,b -> a+b })
        assertArrayEquals(pixels, payload.copyOfRange(13, 13 + pixels.size))
        assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()), chunks[chunks.size-2])
        assertArrayEquals(byteArrayOf(0x1D,0x56,65,0), chunks.last())
        assertEquals(listOf(200L) + List(16) { 8L } + listOf(600L,600L,1200L), waits)
        assertTrue(policy.lines.contains("ไม่ใช่ใบเสร็จรับเงิน"))
    }

    @Test fun fixedNativeRasterPreservesEveryRowAcrossFrameBoundary() {
        val pixels = IntArray(policy.WIDTH * policy.HEIGHT) { -1 }
        for (row in 0 until policy.HEIGHT) {
            pixels[row * policy.WIDTH + (row % 8)] = 0xff000000.toInt()
        }
        val raster = policy.rasterFromArgb(pixels)
        val output = java.io.ByteArrayOutputStream()
        val payload = policy.payload(raster)
        policy.write(output, payload) {}
        assertArrayEquals(payload, output.toByteArray())
        var pos = 0
        var y = 0
        while (y < policy.HEIGHT) {
            val rows = raster[pos + 6].toInt() and 255
            assertEquals(minOf(192, policy.HEIGHT-y), rows)
            for (row in 0 until rows) {
                assertEquals(128 ushr ((y+row)%8), raster[pos+8+row*72].toInt() and 255)
                assertTrue(raster.copyOfRange(pos+9+row*72, pos+8+(row+1)*72).all { it == 0.toByte() })
            }
            pos += 8+rows*72
            y += rows
        }
        assertArrayEquals(byteArrayOf(10,10,10), raster.copyOfRange(pos, raster.size))
        assertEquals(24, policy.lines.size)
        assertTrue(policy.FIRST_BASELINE + (policy.lines.size-1)*policy.LINE_PITCH < policy.HEIGHT)
    }

    @Test fun longReceiptUsesBoundedPacingAndWaitsForDrainThenOneCut() {
        val raster = policy.rasterFromArgb(IntArray(policy.WIDTH * policy.HEIGHT) { -1 })
        val payload = policy.payload(raster)
        val timing = ThermalCompatibility.qaReceiptTiming(payload)
        assertEquals(834, timing.rows)
        assertEquals(16L, timing.packetPauseMs)
        assertEquals(1668L, timing.drainMs)
        val chunks = mutableListOf<ByteArray>()
        val waits = mutableListOf<Long>()
        val out = object : OutputStream() {
            override fun write(value: Int) { fail("Unexpected unpaced byte") }
            override fun write(bytes: ByteArray, offset: Int, length: Int) {
                chunks.add(bytes.copyOfRange(offset, offset + length))
            }
        }
        var rasterComplete = false
        policy.write(out, payload, onRasterSent = { rasterComplete = true }) { waits.add(it) }
        assertTrue(rasterComplete)
        assertTrue(chunks.all { it.size <= 872 })
        assertArrayEquals(payload, chunks.fold(byteArrayOf()) { a,b -> a+b })
        assertArrayEquals(byteArrayOf(10,10,10,0x1B,0x4A,160.toByte()), chunks[chunks.size-2])
        assertArrayEquals(byteArrayOf(0x1D,0x56,65,0), chunks.last())
        assertEquals(listOf(200L) + List(70) { 16L } + listOf(1668L,1000L,2800L), waits)
        assertTrue(waits.sum() < 30000L)
    }

    @Test fun malformedPayloadNeverReachesOutput() {
        val output = java.io.ByteArrayOutputStream()
        try {
            policy.write(output, byteArrayOf(1,2,3)) {}
            fail("Malformed raster must fail before write")
        } catch (_: IllegalArgumentException) {
            assertEquals(0, output.size())
        }
    }
}
