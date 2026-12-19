package com.cpipos.pos

import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Looper
import android.os.SystemClock
import java.security.MessageDigest

/** Dedicated GS-2408D USB printer-class candidate, never auto-enrolled.
 * Exact descriptors and a nonblank serial must be captured from the actual
 * approved device. No generic USB, vendor-class, receipt or first-device fallback.
 * USB transfer success is transport acceptance only, never physical paper proof.
 */
internal class GainschaGs2408dUsbSession(
    private val manager: UsbManager,
    private val enrollment: Enrollment,
    localQa: Boolean
) : GainschaGs2408dTspl.VerifiedSession {
    data class Enrollment(
        val hardware: AndroidLabelExecution.Hardware,
        val usb: GainschaUsbPolicy.Descriptor,
        val interfaceId: Int,
        val endpointAddress: Int
    )
    private data class Target(val device: UsbDevice, val intf: UsbInterface, val endpoint: UsbEndpoint)

    init {
        require(localQa) { "label_usb_local_qa_only" }
        require(GainschaGs2408dTspl.matches(enrollment.hardware))
        require(enrollment.hardware.firmware.isNotBlank())
        require(enrollment.hardware.physicalFingerprint == GainschaUsbPolicy.fingerprint(enrollment.usb))
        require(enrollment.interfaceId in 0..255 && enrollment.endpointAddress in 1..15)
    }

    private fun workerOnly() {
        check(Looper.myLooper() != Looper.getMainLooper()) { "label_usb_worker_required" }
    }

    private fun descriptor(d: UsbDevice): GainschaUsbPolicy.Descriptor? {
        if (!manager.hasPermission(d)) return null
        return try {
            GainschaUsbPolicy.Descriptor(d.vendorId,d.productId,
                d.manufacturerName ?: return null,d.productName ?: return null,
                d.serialNumber ?: return null,d.version ?: return null)
        } catch (_: SecurityException) { null }
    }

    private fun resolve(): Target {
        workerOnly()
        val devices = manager.deviceList.values.filter { descriptor(it) == enrollment.usb }
        val device = devices.singleOrNull() ?: error("label_usb_identity_missing_or_ambiguous")
        val interfaces = (0 until device.interfaceCount).map { device.getInterface(it) }.filter {
            it.id == enrollment.interfaceId && it.alternateSetting == 0 &&
                it.interfaceClass == UsbConstants.USB_CLASS_PRINTER &&
                it.interfaceSubclass == 1 && it.interfaceProtocol in 1..2
        }
        val intf = interfaces.singleOrNull() ?: error("label_usb_printer_interface_unverified")
        val endpoint = (0 until intf.endpointCount).map { intf.getEndpoint(it) }.singleOrNull {
            it.address == enrollment.endpointAddress && it.direction == UsbConstants.USB_DIR_OUT &&
                it.type == UsbConstants.USB_ENDPOINT_XFER_BULK
        } ?: error("label_usb_bulk_endpoint_unverified")
        return Target(device,intf,endpoint)
    }

    override fun identity(): AndroidLabelExecution.Hardware {
        resolve() // exact current serial/descriptors, permission and endpoint
        // Firmware is the operator's enrolled firmware evidence, not an
        // independently queried firmware version. Physical acceptance must verify it.
        return enrollment.hardware
    }

    @Synchronized override fun submitOnceAndConfirm(bytes: ByteArray): Boolean {
        workerOnly()
        require(bytes.isNotEmpty() && bytes.size <= GainschaUsbPolicy.MAX_BYTES)
        val target = resolve()
        val connection = manager.openDevice(target.device) ?: error("label_usb_open_failed")
        try {
            check(connection.claimInterface(target.intf,false)) { "label_usb_interface_busy" }
            try {
                check(descriptor(target.device) == enrollment.usb &&
                    connection.serial == enrollment.usb.serial) { "label_usb_identity_changed" }
                val deadline = SystemClock.elapsedRealtime()+20_000L
                fun status() {
                    val b=ByteArray(1)
                    val remaining=GainschaUsbPolicy.remainingMillis(deadline,SystemClock.elapsedRealtime(),3000)
                    // USB printer class GET_PORT_STATUS; generic readiness, not
                    // a printer-specific completed-job ACK. No reset or clear commands.
                    val n=connection.controlTransfer(0xA1,1,0,target.intf.id,b,1,remaining)
                    check(n==1 && GainschaUsbPolicy.ready(b[0].toInt() and 255)) { "label_usb_status_unconfirmed" }
                }
                status()
                GainschaUsbPolicy.writeOnce(bytes,deadline,{SystemClock.elapsedRealtime()}) { offset,length,timeout ->
                    connection.bulkTransfer(target.endpoint,bytes,offset,length,timeout)
                }
                status()
                return true // all bytes accepted by USB + generic healthy status, NOT actual print
            } finally {
                connection.releaseInterface(target.intf)
            }
        } finally { connection.close() }
    }
}

/** Pure, unit-testable identity and transfer policy. No Android calls. */
internal object GainschaUsbPolicy {
    const val MAX_BYTES = 1_000_000
    private const val CHUNK=16_384
    data class Descriptor(val vid:Int,val pid:Int,val manufacturer:String,val product:String,val serial:String,val deviceVersion:String)
    fun fingerprint(d:Descriptor):String {
        require(d.vid in 1..65535 && d.pid in 1..65535)
        val strings=listOf(d.manufacturer,d.product,d.serial,d.deviceVersion)
        require(strings.all{it.isNotBlank() && it.length<=160 && it==it.trim() && it.none{c->c.isISOControl()}})
        // Do not infer identity from manufacturer or model name alone.
        val canonical=(listOf(d.vid.toString(),d.pid.toString())+strings).joinToString("|"){ "${it.length}:$it" }
        val digest=MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8))
        return "usb-sha256:"+digest.joinToString(""){"%02x".format(it.toInt() and 255)}
    }
    fun ready(status:Int):Boolean = status in 0..255 && status and 0x38 == 0x18
    fun remainingMillis(deadline:Long,now:Long,cap:Int):Int {
        val remaining=deadline-now
        check(remaining>0 && cap>0) { "label_usb_timeout" }
        return minOf(remaining,cap.toLong()).toInt()
    }
    fun writeOnce(bytes:ByteArray,deadline:Long,now:()->Long,transfer:(Int,Int,Int)->Int) {
        require(bytes.isNotEmpty() && bytes.size<=MAX_BYTES)
        var offset=0
        while(offset<bytes.size) {
            val count=minOf(CHUNK,bytes.size-offset)
            val result=transfer(offset,count,remainingMillis(deadline,now(),5000))
            // Partial/zero/negative result is ambiguous. Do not retry even the
            // remaining bytes: the device may hold a partial TSPL command.
            check(result==count) { "label_usb_partial_or_unknown_transfer" }
            offset+=count
        }
        check(deadline>now()) { "label_usb_timeout" }
    }
}
