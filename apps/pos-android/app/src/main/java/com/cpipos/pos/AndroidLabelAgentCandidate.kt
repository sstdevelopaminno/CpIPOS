package com.cpipos.pos

import java.util.UUID

/**
 * Isolated native agent orchestration. Not registered with the receipt agent,
 * Android service, activity or MDM. No default renderer/adapter.
 * All calls run on a dedicated worker, never the UI thread.
 */
internal class AndroidLabelAgentCandidate(
    private val binding: AndroidLabelExecution.Binding,
    private val journal: AndroidLabelJournal,
    private val reviewedAdapters: List<AndroidLabelExecution.Adapter>,
    private val api: Api,
    private val render: (Delivery) -> AndroidLabelExecution.Raster
) {
    data class Ready(val agentId: UUID, val printerId: UUID, val mediaId: UUID)
    data class Delivery(val claim: AndroidLabelExecution.Claim, val html: String)

    interface Api {
        fun heartbeat(binding: AndroidLabelExecution.Binding): Ready
        fun claim(binding: AndroidLabelExecution.Binding): Delivery?
        fun finish(job: UUID, token: UUID, ack: Boolean)
        fun recoverConfirmedAck(job: UUID): Boolean
    }

    private var halted = false

    @Synchronized fun pollOnce(): Boolean {
        check(!halted) { "label_station_halted" }
        try {
            journal.assertCanClaim()
            // Before any network: no adapter means no heartbeat, claim or spool.
            AndroidLabelExecution.selectAdapter(binding,reviewedAdapters)
            val ready = api.heartbeat(binding)
            check(ready == Ready(binding.agentId,binding.printerId,binding.mediaId)) { "label_agent_binding_mismatch" }
            journal.beginClaim()
            val delivery = api.claim(binding)
            if (delivery == null) {
                journal.completeConfirmed()
                return false
            }
            AndroidLabelExecution.executeRenderedClaim(journal,delivery.claim,binding,{
                require(delivery.html.isNotEmpty() && delivery.html.length <= 400000)
                render(delivery)
            },reviewedAdapters,api::finish)
            return true
        } catch (failure: Exception) {
            halted = true
            throw failure
        }
    }

    // Explicit operator action only. Reconstruct the host after a confirmed
    // recovery; do not auto-resume or submit any hardware bytes.
    @Synchronized fun recoverConfirmedAck() {
        halted = true
        AndroidLabelExecution.recoverConfirmedAck(journal,api::recoverConfirmedAck)
    }
}
