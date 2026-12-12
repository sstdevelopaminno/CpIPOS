package com.cpipos.pos

import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbManager
import android.os.Looper

/** Read-only evidence capture for an explicitly selected, permission-granted
 * device on a dedicated QA tablet. It cannot create or activate a binding.
 * Never auto-select the first USB device, expose credentials, or issue print bytes.
 */
internal object GainschaUsbEnrollmentInspection {
    data class Port(val interfaceId:Int,val endpointAddress:Int)
    data class Evidence(val descriptor:GainschaUsbPolicy.Descriptor,val fingerprint:String,val ports:List<Port>)
    fun inspectSelected(manager:UsbManager,selectedDeviceName:String):Evidence {
        check(Looper.myLooper()!=Looper.getMainLooper())
        require(selectedDeviceName.isNotBlank())
        val d=manager.deviceList[selectedDeviceName]?:error("label_usb_device_missing")
        check(manager.hasPermission(d)) { "label_usb_permission_required" }
        val descriptor=GainschaUsbPolicy.Descriptor(d.vendorId,d.productId,
            d.manufacturerName?:error("label_usb_manufacturer_missing"),
            d.productName?:error("label_usb_product_missing"),
            d.serialNumber?:error("label_usb_serial_missing"),
            d.version?:error("label_usb_version_missing"))
        val fingerprint=GainschaUsbPolicy.fingerprint(descriptor)
        val ports=mutableListOf<Port>()
        for(i in 0 until d.interfaceCount) {
            val intf=d.getInterface(i)
            if(intf.alternateSetting!=0 || intf.interfaceClass!=UsbConstants.USB_CLASS_PRINTER ||
                intf.interfaceSubclass!=1 || intf.interfaceProtocol !in 1..2)continue
            for(j in 0 until intf.endpointCount) {
                val ep=intf.getEndpoint(j)
                if(ep.direction==UsbConstants.USB_DIR_OUT && ep.type==UsbConstants.USB_ENDPOINT_XFER_BULK && ep.address in 1..15)
                    ports.add(Port(intf.id,ep.address))
            }
        }
        check(ports.isNotEmpty() && ports.distinct().size==ports.size) { "label_usb_interface_unverified" }
        return Evidence(descriptor,fingerprint,ports.toList())
    }
}
