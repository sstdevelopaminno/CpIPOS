package com.cpipos.pos

import android.content.Context
import android.hardware.usb.UsbManager
import android.os.Looper
import java.io.Closeable
import java.io.File

/**
 * Explicit composition root for a dedicated, isolated Android QA station.
 * This does not start a service, register MDM, request permissions, enable a
 * server capability or share receipt-agent credentials. An authorized operator
 * must supply the independently approved binding and actual device descriptors.
 * The disposable server additionally requires independent approved enrollment.
 */
internal class GainschaLabelQaRuntime private constructor(
    private val session:GainschaGs2408dUsbSession,
    private val binding:AndroidLabelExecution.Binding,
    private val journal:AndroidLabelJournal,
    private val agent:AndroidLabelAgentCandidate
):Closeable {
    private var closed=false
    private var halted=false

    @Synchronized fun pollOnce():Boolean {
        check(!closed && !halted && Looper.myLooper()!=Looper.getMainLooper())
        try {
            journal.assertCanClaim()
            check(session.identity()==binding.hardware) { "label_usb_binding_changed" }
            return agent.pollOnce()
        } catch(failure:Exception) {
            halted=true
            throw failure
        }
    }

    @Synchronized fun recoverConfirmedAck() {
        check(!closed && Looper.myLooper()!=Looper.getMainLooper())
        halted=true
        agent.recoverConfirmedAck()
    }

    @Synchronized override fun close() {
        if(!closed){closed=true;journal.close()}
    }

    companion object {
        fun open(context:Context,binding:AndroidLabelExecution.Binding,
                 enrollment:GainschaGs2408dUsbSession.Enrollment,
                 calibration:GainschaGs2408dTspl.Calibration,
                 localEndpoint:String,localAgentKey:String,localQa:Boolean):GainschaLabelQaRuntime {
            require(localQa && BuildConfig.DEBUG && Looper.myLooper()!=Looper.getMainLooper())
            require(binding.hardware==enrollment.hardware && binding.mediaKind=="gap")
            require(calibration.gapMm.isFinite() && calibration.gapMm in 0.1..20.0)
            GainschaGs2408dTspl.size(binding)
            val manager=context.getSystemService(UsbManager::class.java)?:error("label_usb_host_unavailable")
            val session=GainschaGs2408dUsbSession(manager,enrollment,true)
            val adapter=GainschaGs2408dTspl.Adapter(binding.hardware,calibration,session)
            val api=AndroidLabelHttpApi(localEndpoint,localAgentKey,true,calibration.gapMm)
            val journal=AndroidLabelJournal(File(context.noBackupFilesDir,"rw-label-local/"+binding.agentId.toString()))
            try {
                val agent=AndroidLabelAgentCandidate(binding,journal,listOf(adapter),api){ delivery ->
                    GainschaNativeLabelRenderer.render(binding,delivery)
                }
                return GainschaLabelQaRuntime(session,binding,journal,agent)
            } catch(e:Exception){journal.close();throw e}
        }
    }
}
