package com.cpipos.pos

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.bluetooth.BluetoothManager
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.widget.*
import org.json.JSONObject
import java.util.UUID

/** Offline bench only. No POS session, queue, payment, MDM or server ACK. */
class PrintQa707Activity : Activity() {
    private var busy = false
    private var blocked = false
    private lateinit var output: TextView
    private lateinit var button: Button
    private lateinit var address: EditText
    private lateinit var document: Spinner
    private lateinit var cutter: CheckBox

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val panel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24,24,24,24) }
        val scroll = ScrollView(this).apply { addView(panel) }
        setContentView(scroll)
        panel.addView(TextView(this).apply { text = "CPI PRINT QA707 r1 / OFFLINE BENCH ONLY\n1.0.32 thermal selector\nSource: ${BuildConfig.QA_SOURCE_SHA}\nNo payment or production queue. Dedicated test printer only." })
        address = EditText(this).apply { hint = "Exact paired GLPrinter Bluetooth MAC" }
        panel.addView(address)
        document = Spinner(this).apply { adapter = ArrayAdapter(this@PrintQa707Activity, android.R.layout.simple_spinner_dropdown_item, listOf("Cash receipt fixture","Transfer receipt fixture","Payment notice fixture")) }
        panel.addView(document)
        cutter = CheckBox(this).apply { text = "Test printer supports full legacy cutter (explicit opt-in)" }
        panel.addView(cutter)
        button = Button(this).apply { text = "Print ONE synthetic fixture"; setOnClickListener { prepare() } }
        panel.addView(button)
        output = TextView(this)
        panel.addView(output)
        if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN), 707)
        }
    }

    private fun prepare() {
        if (busy || blocked) return
        val mac = address.text.toString().trim().uppercase()
        if (!mac.matches(Regex("([0-9A-F]{2}:){5}[0-9A-F]{2}"))) { output.text = "Enter exact paired printer address."; return }
        if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) { output.text = "Bluetooth permission required."; return }
        val device = runCatching { getSystemService(BluetoothManager::class.java)?.adapter?.bondedDevices?.singleOrNull { it.address.equals(mac,true) && it.name.equals("GLPrinter",true) } }.getOrNull()
        if (device == null) { output.text = "Exact bonded GLPrinter not found. No bytes sent."; return }
        val kind = document.selectedItem.toString()
        val cut = cutter.isChecked
        AlertDialog.Builder(this).setTitle("Dedicated 80mm bench printer only").setMessage("Print exactly one synthetic $kind? Confirm the printer is not serving customers. Inspect paper before any further test.")
            .setNegativeButton("Cancel",null).setPositiveButton("Print one") { _,_ -> runOne(mac,kind,cut) }.show()
    }

    private fun runOne(mac:String,kind:String,cut:Boolean) {
        if (busy || blocked) return
        busy = true; button.isEnabled = false
        val testId = UUID.randomUUID().toString()
        output.text = "TEST $testId — running; observe first paper and final cut externally."
        val html = """<html><head><meta charset="utf-8"><style>body{font:18px sans-serif}h2,p{text-align:center}table{width:100%}td:last-child{text-align:right}</style></head><body><main class="receipt"><h2>CPI QA707 — ไม่ใช่ใบเสร็จจริง</h2><p>$kind</p><p>$testId</p><table>${(1..12).joinToString("") { "<tr><td>สินค้า QA $it</td><td>10.00</td></tr>" }}</table><p>TEST ONLY — NO PAYMENT</p><p>END OF DOCUMENT</p></main></body></html>"""
        val profile = NativePrinterProfile("offline-qa707","GLPrinter","BLUETOOTH_BRIDGE",null,null,JSONObject()
            .put("bluetooth_address",mac).put("bluetooth_name","GLPrinter").put("transport_mode","bluetooth")
            .put("android_centered_raster",true).put("android_thermal_compatibility",true).put("auto_cut",cut)
            .put("cut_mode","full").put("cut_command_variant","legacy"),80)
        val job = NativePrintJob(testId,testId,"QA707",JSONObject().put("payload_html",html).put("paper_width_mm",80),profile)
        Thread {
            val start = SystemClock.elapsedRealtime()
            val result = runCatching { NativePrintTransport(applicationContext).print(job) }
            val elapsed = SystemClock.elapsedRealtime()-start
            runOnUiThread {
                busy = false
                result.onSuccess { v ->
                    output.text = "TEST $testId\nTransport completed (not paper confirmation)\nHTML render ms: ${v.htmlRenderMs}\nPayload build ms: ${v.payloadBuildMs}\nBluetooth connect ms: ${v.bluetoothConnectMs}\nBluetooth write ms: ${v.bluetoothWriteMs}\nTransport ms: ${v.transportMs}\nNative total ms: $elapsed\nBytes: ${v.bytesSent}\nInspect paper before another test. No server ACK in offline mode."
                    button.isEnabled = true
                }.onFailure {
                    blocked = true
                    output.text = "TEST $testId — failed/unknown outcome. Inspect paper. No automatic retry. Close QA app and reconcile before any further test."
                }
            }
        }.start()
    }
}
