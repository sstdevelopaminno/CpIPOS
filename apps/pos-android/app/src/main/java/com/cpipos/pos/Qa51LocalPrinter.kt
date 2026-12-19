package com.cpipos.pos

import android.Manifest
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** One explicitly requested local synthetic print; never calls the production transport or queue. */
internal class Qa51LocalPrinter(private val context: Context) {
    fun print(isCurrent: () -> Boolean): String {
        if (!Qa51LocalTestPolicy.isBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) || !isCurrent())
            return "ยกเลิก: เซสชันทดสอบไม่ถูกต้อง"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED)
            return "กรุณาอนุญาต Bluetooth ก่อนทดสอบ"
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter
            ?: return "ไม่พบ Bluetooth"
        if (!adapter.isEnabled) return "กรุณาเปิด Bluetooth"
        val target = adapter.bondedDevices.singleOrNull { Qa51LocalTestPolicy.isTestMac(it.address) }
            ?: return "ไม่พบเครื่องทดสอบ 49:AE ที่จับคู่แล้ว"
        val raster = HtmlReceiptRasterizer(context).render(Qa51LocalTestPolicy.fixture, 80, true)
        val payload = Qa51LocalTestPolicy.payload(raster)
        if (!isCurrent()) return "ยกเลิก: เซสชันหรือหน้าจอเปลี่ยน"
        val socket = target.createRfcommSocketToServiceRecord(UUID.fromString("00001101-0000-1000-8000-00805F9B34FB"))
        val done = CountDownLatch(1)
        val cancelled = AtomicBoolean(false)
        val writeStarted = AtomicBoolean(false)
        val result = AtomicReference("เชื่อมต่อไม่สำเร็จ")
        val worker = Thread({
            try {
                if (!cancelled.get() && isCurrent()) {
                    socket.connect()
                    if (!cancelled.get() && isCurrent()) {
                        writeStarted.set(true)
                        Qa51LocalTestPolicy.write(socket.outputStream, payload)
                        result.set("ส่งข้อมูลไป 49:AE สำเร็จ กรุณาตรวจว่าพิมพ์ต่อเนื่องและตัดกระดาษจริง")
                    } else result.set("ยกเลิกก่อนส่งข้อมูล")
                } else result.set("ยกเลิกก่อนเชื่อมต่อ")
            } catch (_: Exception) {
                result.set(if (writeStarted.get()) "ผลการพิมพ์ไม่แน่นอน กรุณาตรวจเครื่องก่อนทดสอบใหม่" else "เชื่อมต่อ 49:AE ไม่สำเร็จ")
            } finally {
                runCatching { socket.close() }
                done.countDown()
            }
        }, "cpipos-qa51-local-test").apply { isDaemon = true }
        worker.start()
        try {
            if (done.await(30, TimeUnit.SECONDS)) return result.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        cancelled.set(true)
        runCatching { socket.close() }
        worker.interrupt()
        return if (writeStarted.get()) "เวลาทดสอบหมด: ตรวจผลที่เครื่องก่อนลองใหม่" else "เชื่อมต่อเครื่องทดสอบหมดเวลา"
    }
}
