package com.cpipos.pos

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.hardware.usb.UsbManager
import android.os.Bundle
import android.text.InputType
import android.view.WindowManager
import android.widget.*
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors

/** Debug-only, manually invoked on a dedicated QA tablet after force-stop.
 * No intent parameters, startup printing, automatic selection or saved credentials.
 * Release builds do not contain this Activity or its network config. */
class GainschaLabelQaActivity : Activity() {
    private val worker=Executors.newSingleThreadExecutor()
    private lateinit var manager:UsbManager
    private lateinit var devices:Spinner
    private lateinit var endpoint:EditText
    private lateinit var key:EditText
    private lateinit var approval:EditText
    private lateinit var status:TextView
    private lateinit var evidence:TextView
    private lateinit var isolated:CheckBox
    private lateinit var poll:Button
    private lateinit var recover:Button
    private val controls=mutableListOf<android.view.View>()
    private var runtime:GainschaLabelQaRuntime?=null // worker thread only
    private var busy=false
    private var halted=false
    private var bound=false

    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        check(BuildConfig.DEBUG)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        manager=getSystemService(UsbManager::class.java)?:run{finish();return}
        val body=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;setPadding(24,24,24,24)}
        val scroll=ScrollView(this).apply{addView(body)}
        setContentView(scroll)
        fun text(t:String)=TextView(this).apply{text=t;body.addView(this)}
        fun field(h:String,multi:Boolean=false)=EditText(this).apply{
            hint=h;isSaveEnabled=false;importantForAutofill=android.view.View.IMPORTANT_FOR_AUTOFILL_NO
            inputType=if(multi) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            body.addView(this);controls.add(this)
        }
        fun button(t:String,action:()->Unit)=Button(this).apply{text=t;setOnClickListener{action()};body.addView(this);controls.add(this)}
        text("GS-2408D USB — disposable local QA only. Do not run the normal POS/receipt worker or use customer credentials.")
        isolated=CheckBox(this).apply{text="Dedicated QA tablet and printer; normal POS stopped";body.addView(this);controls.add(this)}
        devices=Spinner(this).apply{body.addView(this);controls.add(this)}
        fun refresh(){
            val names=listOf("Select USB device explicitly")+manager.deviceList.keys.sorted()
            devices.adapter=ArrayAdapter(this,android.R.layout.simple_spinner_dropdown_item,names)
            devices.setSelection(0)
        }
        refresh()
        button("Refresh attached USB devices"){refresh()}
        button("Grant USB permission for selected device"){
            if(!isolated.isChecked||devices.selectedItemPosition<=0){status.text="Select isolated QA and device first.";return@button}
            val d=manager.deviceList[devices.selectedItem.toString()]?:return@button
            if(manager.hasPermission(d)){status.text="Permission already granted.";return@button}
            try{
                val permission=PendingIntent.getBroadcast(this,1,Intent(this,GainschaLabelQaUsbPermissionReceiver::class.java),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                manager.requestPermission(d,permission)
                status.text="Approve Android permission dialog; then inspect the selected device."
            }catch(_:Exception){status.text="USB permission request failed."}
        }
        evidence=text("No USB evidence inspected.").apply{setTextIsSelectable(true)}
        button("Inspect selected device (no printing)"){
            if(!isolated.isChecked||devices.selectedItemPosition<=0){status.text="Select isolated QA and device first.";return@button}
            val name=devices.selectedItem.toString()
            runWorker(false){
                val e=GainschaUsbEnrollmentInspection.inspectSelected(manager,name)
                val d=e.descriptor
                val result=JSONObject().put("vid",d.vid).put("pid",d.pid).put("manufacturer",d.manufacturer)
                    .put("product",d.product).put("serial",d.serial).put("deviceVersion",d.deviceVersion)
                    .put("fingerprint",e.fingerprint).put("ports",org.json.JSONArray(e.ports.map{JSONObject().put("interfaceId",it.interfaceId).put("endpointAddress",it.endpointAddress)}))
                runOnUiThread{if(!isDestroyed)evidence.text=result.toString(2)}
                "Inspection complete; obtain trusted approval and measured calibration."
            }
        }
        endpoint=field("Local label API").apply{setText("http://127.0.0.1:3000/api/print-agent/v1/labels")}
        key=field("Disposable QA agent key").apply{inputType=InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD}
        approval=field("Trusted approval JSON (agentId, printerId, mediaId, fingerprint, firmware, gapMm, paperWidthMm, paperHeightMm, interfaceId, endpointAddress)",true)
        poll=button("Claim and print ONE queued sheet"){operate(false)}
        recover=button("Verify already committed ACK (NO print)"){operate(true)}
        status=text("No job submitted.")
    }

    private fun operate(recovery:Boolean) {
        if(busy||(!recovery&&halted))return
        if(!isolated.isChecked||devices.selectedItemPosition<=0){status.text="Confirm isolated QA and select approved USB device.";return}
        val selected=devices.selectedItem.toString()
        val json=approval.text.toString()
        val url=endpoint.text.toString()
        val credential=key.text.toString()
        if(!bound && (json.length !in 1..4096||credential.isBlank())){status.text="Trusted approval and disposable key required.";return}
        bound=true
        runWorker(true){
            val host=runtime?:run{
                val a=JSONObject(json)
                val fields=setOf("agentId","printerId","mediaId","fingerprint","firmware","gapMm","paperWidthMm","paperHeightMm","interfaceId","endpointAddress")
                require(a.keys().asSequence().toSet()==fields)
                fun id(k:String)=UUID.fromString(a.getString(k)).also{require(it.toString()==a.getString(k)&&it!=UUID(0,0))}
                fun n(k:String)=(a.get(k) as Number).toDouble().also{require(it.isFinite())}
                fun int(k:String)=n(k).let{require(it==it.toInt().toDouble());it.toInt()}
                val e=GainschaUsbEnrollmentInspection.inspectSelected(manager,selected)
                require(a.getString("fingerprint")==e.fingerprint)
                val port=GainschaUsbEnrollmentInspection.Port(int("interfaceId"),int("endpointAddress"))
                require(e.ports.contains(port))
                val hardware=AndroidLabelExecution.Hardware("Gainscha","GS-2408D",a.getString("firmware"),e.fingerprint,GainschaGs2408dTspl.PROTOCOL)
                val binding=AndroidLabelExecution.Binding(id("agentId"),id("printerId"),id("mediaId"),n("paperWidthMm"),n("paperHeightMm"),203,"gap",hardware)
                val enrollment=GainschaGs2408dUsbSession.Enrollment(hardware,e.descriptor,port.interfaceId,port.endpointAddress)
                GainschaLabelQaRuntime.open(applicationContext,binding,enrollment,GainschaGs2408dTspl.Calibration(n("gapMm")),url,credential,true).also{runtime=it}
            }
            if(recovery){
                host.recoverConfirmedAck()
                "ACK verified; close and deliberately restart QA. No sheet reprinted."
            } else if(host.pollOnce()) "USB accepted one sheet; count and scan actual labels. NOT proof of physical print."
            else "No queued sheet. No print submitted."
        }
        if(recovery)halted=true
        key.text.clear()
    }

    private fun runWorker(printOperation:Boolean,action:()->String) {
        if(busy)return
        busy=true;controls.forEach{it.isEnabled=false};status.text="Working…"
        worker.execute{
            var failed=false
            val message=try{action()}catch(_:Exception){failed=true;"Operation not confirmed. No automatic retry; inspect original request and USB state."}
            runOnUiThread{
                if(!isDestroyed){
                    busy=false
                    if(printOperation&&failed)halted=true
                    controls.forEach{it.isEnabled=!bound}
                    poll.isEnabled=!halted
                    recover.isEnabled=true
                    status.text=message
                }
            }
        }
    }

    override fun onDestroy() {
        worker.execute{runtime?.close();runtime=null}
        worker.shutdown()
        if(::key.isInitialized)key.text.clear()
        super.onDestroy()
    }
}

class GainschaLabelQaUsbPermissionReceiver:BroadcastReceiver(){
    override fun onReceive(context:Context,intent:Intent){/* permission is rechecked on explicit inspection */}
}
