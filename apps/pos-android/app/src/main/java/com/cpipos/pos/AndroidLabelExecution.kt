package com.cpipos.pos

import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.util.UUID

/**
 * Model-independent dedicated label execution contract. Deliberately not attached
 * to PosPrintAgent or NativePrintTransport. A real adapter must be reviewed for
 * the exact printer/firmware/protocol and physical identity before enrollment.
 * No fallback to receipt ESC/POS, and no default adapter is installed.
 */
internal object AndroidLabelExecution {
    data class Hardware(val manufacturer: String, val model: String, val firmware: String,
                        val physicalFingerprint: String, val protocolId: String)
    data class Binding(val agentId: UUID, val printerId: UUID, val mediaId: UUID,
                       val widthMm: Double, val heightMm: Double, val dpi: Int,
                       val mediaKind: String, val hardware: Hardware)
    data class Sheet(val agentId: UUID, val printerId: UUID, val mediaId: UUID,
                     val protocol: String, val runtime: String, val transport: String,
                     val widthMm: Double, val heightMm: Double, val dpi: Int,
                     val mediaKind: String, val page: Int, val pages: Int, val labels: Int)
    data class Claim(val jobId: UUID, val token: UUID, val sheet: Sheet)
    data class Raster(val width: Int, val height: Int, val bytes: ByteArray)
    interface Adapter {
        val hardware: Hardware
        /** Implementations must verify identity again before I/O and submit one
         * exact raster using the verified model-specific protocol. Return only
         * when transport acceptance is known. No retries or receipt commands. */
        fun submitOnce(binding: Binding, raster: Raster)
    }

    fun selectAdapter(binding: Binding, reviewedAdapters: List<Adapter>): Adapter {
        require(listOf(binding.hardware.manufacturer,binding.hardware.model,binding.hardware.firmware,
            binding.hardware.physicalFingerprint,binding.hardware.protocolId).all { it.isNotBlank() && it.length <= 160 && it == it.trim() })
        require(!binding.hardware.protocolId.contains("esc_pos", ignoreCase = true) &&
            !binding.hardware.protocolId.contains("esc/pos", ignoreCase = true) &&
            !binding.hardware.protocolId.contains("esc-pos", ignoreCase = true))
        return reviewedAdapters.singleOrNull { it.hardware == binding.hardware }
            ?: error("label_verified_adapter_unavailable")
    }

    fun rasterSize(binding: Binding): LabelSheetRaster.Size =
        if (GainschaGs2408dTspl.matches(binding.hardware)) GainschaGs2408dTspl.size(binding)
        else LabelSheetRaster.size(binding.widthMm,binding.heightMm,binding.dpi)

    fun validateSheet(binding: Binding, sheet: Sheet) {
        val zero = UUID(0, 0)
        require(listOf(binding.agentId,binding.printerId,binding.mediaId).none { it == zero })
        require(sheet.protocol == "rw_label_sheet_v1" && sheet.runtime == "android_native" &&
            sheet.transport == "android_label_raster_v1")
        require(sheet.agentId == binding.agentId && sheet.printerId == binding.printerId &&
            sheet.mediaId == binding.mediaId && sheet.widthMm == binding.widthMm &&
            sheet.heightMm == binding.heightMm && sheet.dpi == binding.dpi && sheet.mediaKind == binding.mediaKind)
        require(binding.mediaKind in setOf("gap","black_mark","sheet"))
        require(sheet.pages in 1..500 && sheet.page in 1..sheet.pages && sheet.labels in 1..100)
        rasterSize(binding)
    }

    fun validate(binding: Binding, sheet: Sheet, raster: Raster) {
        validateSheet(binding,sheet)
        val size = rasterSize(binding)
        require(raster.width == size.widthDots && raster.height == size.heightDots &&
            raster.bytes.size == size.rowBytes * size.heightDots)
        val remainder = size.widthDots % 8
        if (remainder != 0) {
            val unused = (1 shl (8 - remainder)) - 1
            require((0 until size.heightDots).all { y ->
                (raster.bytes[(y + 1) * size.rowBytes - 1].toInt() and unused) == 0
            })
        }
    }

    /** The host must reserve journal intent BEFORE requesting a server claim.
     * A lost claim response is thus also a halt. No hardware or network is used here
     * unless an exact reviewed adapter and authenticated finish callback are supplied. */
    fun executeClaim(journal: AndroidLabelJournal, claim: Claim, binding: Binding, raster: Raster,
                     reviewedAdapters: List<Adapter>, finish: (UUID, UUID, Boolean) -> Unit) =
        executeRenderedClaim(journal,claim,binding,{ raster },reviewedAdapters,finish)

    // Record exact attempt before rendering or hardware I/O. The same core is
    // used by the typed native agent candidate and existing unit fixtures.
    fun executeRenderedClaim(journal: AndroidLabelJournal, claim: Claim, binding: Binding, render: () -> Raster,
                             reviewedAdapters: List<Adapter>, finish: (UUID, UUID, Boolean) -> Unit) {
        require(claim.jobId != UUID(0,0) && claim.token != UUID(0,0))
        journal.recordAttempt(claim.jobId)
        try {
            val adapter = selectAdapter(binding,reviewedAdapters)
            validateSheet(binding,claim.sheet)
            val raster = render()
            validate(binding,claim.sheet,raster)
            adapter.submitOnce(binding,raster)
        } catch (failure: Exception) {
            // Even a preflight failure leaves a conservative station quarantine.
            runCatching { finish(claim.jobId,claim.token,false) }
            throw failure
        }
        // Do not send a negative ACK if the positive ACK response was lost.
        // Do not clear local marker until the positive server response is confirmed.
        finish(claim.jobId,claim.token,true)
        journal.completeConfirmed()
    }

    fun recoverConfirmedAck(journal: AndroidLabelJournal, verifyCommittedAck: (UUID) -> Boolean) {
        val id = journal.recoverableJob() ?: error("label_recovery_no_exact_job")
        check(verifyCommittedAck(id)) { "label_recovery_denied" }
        journal.completeConfirmed()
        // Host must stop/restart deliberately, never auto-resume here.
    }
}

/** One journal per enrolled agent, stored in private no-backup app storage by
 * a future Android host. No credentials, product HTML or claim token on disk.
 * A crash or incomplete marker fails closed. Do not delete to recover a station. */
internal class AndroidLabelJournal(private val directory: File) : Closeable {
    private val pending = File(directory,"unresolved")
    private val jobMarker = File(directory,"unresolved.job")
    private val lockFile: RandomAccessFile
    private val lock: java.nio.channels.FileLock
    init {
        check(directory.isDirectory || directory.mkdirs())
        lockFile = RandomAccessFile(File(directory,"station.lock"),"rw")
        try {
            lock = lockFile.channel.tryLock() ?: error("label_station_locked")
        } catch (e: Exception) { lockFile.close(); throw e }
    }
    @Synchronized fun assertCanClaim() {
        check(!pending.exists() && !jobMarker.exists()) { "label_station_review_required" }
    }
    @Synchronized fun beginClaim() {
        assertCanClaim()
        writeNew(pending,"claim_started")
    }
    @Synchronized fun recordAttempt(job: UUID) {
        check(pending.isFile && !jobMarker.exists() && job != UUID(0,0))
        writeNew(attempt(job),job.toString())
        writeNew(jobMarker,job.toString())
    }
    @Synchronized fun recoverableJob(): UUID? {
        if (!jobMarker.isFile || jobMarker.length() != 36L) return null
        val id = runCatching { UUID.fromString(jobMarker.readText()) }.getOrNull() ?: return null
        return id.takeIf { attempt(it).isFile && attempt(it).length() == 36L && attempt(it).readText() == it.toString() }
    }
    @Synchronized fun completeConfirmed() {
        // Keep exact job identity until the pending marker is gone. A crash
        // between deletions leaves a recoverable, still-blocking job marker.
        check(pending.isFile || recoverableJob() != null)
        if (pending.exists()) check(pending.delete())
        if (jobMarker.exists()) check(jobMarker.delete())
    }
    private fun attempt(job: UUID) = File(directory,job.toString() + ".attempt")
    private fun writeNew(file: File, value: String) {
        check(file.createNewFile()) { "label_attempt_already_exists" }
        FileOutputStream(file).use { out -> out.write(value.toByteArray(Charsets.UTF_8)); out.fd.sync() }
    }
    override fun close() { try { lock.release() } finally { lockFile.close() } }
}
