package com.cpipos.pos

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.UUID

class AndroidLabelExecutionTest {
 @get:Rule val tmp=TemporaryFolder()
 private val hw=AndroidLabelExecution.Hardware("synthetic","QA-only","test","fixture-device","synthetic-test")
 private val b=AndroidLabelExecution.Binding(UUID.randomUUID(),UUID.randomUUID(),UUID.randomUUID(),50.0,30.0,203,"gap",hw)
 private val sheet=AndroidLabelExecution.Sheet(b.agentId,b.printerId,b.mediaId,"rw_label_sheet_v1","android_native",
     "android_label_raster_v1",50.0,30.0,203,"gap",1,1,1)
 private val size=LabelSheetRaster.size(50.0,30.0,203)
 private val raster=AndroidLabelExecution.Raster(size.widthDots,size.heightDots,ByteArray(size.rowBytes*size.heightDots))
 private val claim=AndroidLabelExecution.Claim(UUID.randomUUID(),UUID.randomUUID(),sheet)
 private class Fake(override val hardware: AndroidLabelExecution.Hardware): AndroidLabelExecution.Adapter {
     var submissions=0
     var fail=false
     override fun submitOnce(binding:AndroidLabelExecution.Binding,raster:AndroidLabelExecution.Raster) {
         submissions++
         if(fail) error("synthetic partial write")
     }
 }
 private fun mustFail(block:()->Unit) {
     try {block()} catch(e:Exception){return}
     fail("Expected rejection")
 }
 @Test fun exactAdapterOnlyNoDefaultOrReceiptFallback() {
     val adapter=Fake(hw)
     assertSame(adapter,AndroidLabelExecution.selectAdapter(b,listOf(adapter)))
     mustFail { AndroidLabelExecution.selectAdapter(b,emptyList()) }
     mustFail { AndroidLabelExecution.selectAdapter(b,listOf(Fake(hw.copy(firmware="other")))) }
     mustFail { AndroidLabelExecution.selectAdapter(b,listOf(adapter,adapter)) }
     val receipt=hw.copy(protocolId="ESC/POS")
     mustFail { AndroidLabelExecution.selectAdapter(b.copy(hardware=receipt),listOf(Fake(receipt))) }
 }
 @Test fun exactRasterAndMediaRequired() {
     AndroidLabelExecution.validate(b,sheet,raster)
     mustFail { AndroidLabelExecution.validate(b,sheet.copy(mediaId=UUID.randomUUID()),raster) }
     mustFail { AndroidLabelExecution.validate(b,sheet.copy(runtime="windows_native"),raster) }
     mustFail { AndroidLabelExecution.validate(b,sheet,raster.copy(width=raster.width+1)) }
     mustFail { AndroidLabelExecution.validate(b,sheet,raster.copy(bytes=ByteArray(1))) }
     val odd=b.copy(widthMm=104.0)
     val oddSize=LabelSheetRaster.size(104.0,30.0,203)
     val bytes=ByteArray(oddSize.rowBytes*oddSize.heightDots);bytes[oddSize.rowBytes-1]=1
     mustFail { AndroidLabelExecution.validate(odd,sheet.copy(widthMm=104.0),AndroidLabelExecution.Raster(oddSize.widthDots,oddSize.heightDots,bytes)) }
 }
 @Test fun successThenDuplicateDeniedAcrossRestart() {
     val dir=tmp.newFolder();val adapter=Fake(hw);val acks=mutableListOf<Boolean>()
     AndroidLabelJournal(dir).use { j ->
         mustFail { AndroidLabelJournal(dir).close() }
         j.beginClaim()
         AndroidLabelExecution.executeClaim(j,claim,b,raster,listOf(adapter)){id,token,ok ->
             assertEquals(claim.jobId,id);assertEquals(claim.token,token);acks.add(ok)
         }
         assertNull(j.recoverableJob())
     }
     AndroidLabelJournal(dir).use { j ->
         j.beginClaim()
         mustFail { AndroidLabelExecution.executeClaim(j,claim,b,raster,listOf(adapter)){_,_,ok->acks.add(ok)} }
     }
     assertEquals(1,adapter.submissions);assertEquals(listOf(true),acks)
 }
 @Test fun lostAckRecoveryNeverResubmits() {
     val dir=tmp.newFolder();val adapter=Fake(hw);val acks=mutableListOf<Boolean>()
     AndroidLabelJournal(dir).use { j ->
         j.beginClaim()
         mustFail { AndroidLabelExecution.executeClaim(j,claim,b,raster,listOf(adapter)){_,_,ok->acks.add(ok);error("lost ACK")} }
     }
     AndroidLabelJournal(dir).use { j ->
         mustFail { j.beginClaim() }
         assertEquals(claim.jobId,j.recoverableJob())
         mustFail { AndroidLabelExecution.recoverConfirmedAck(j){false} }
         mustFail { j.beginClaim() }
         AndroidLabelExecution.recoverConfirmedAck(j){it==claim.jobId}
         assertNull(j.recoverableJob())
     }
     assertEquals(1,adapter.submissions);assertEquals(listOf(true),acks)
 }
 @Test fun unknownWriteOrLostClaimRemainsQuarantined() {
     val dir=tmp.newFolder();val adapter=Fake(hw).apply{fail=true};val acks=mutableListOf<Boolean>()
     AndroidLabelJournal(dir).use { j ->
         j.beginClaim()
         mustFail { AndroidLabelExecution.executeClaim(j,claim,b,raster,listOf(adapter)){_,_,ok->acks.add(ok)} }
         mustFail { j.beginClaim() }
         mustFail { AndroidLabelExecution.recoverConfirmedAck(j){false} }
     }
     assertEquals(1,adapter.submissions);assertEquals(listOf(false),acks)
     val lost=tmp.newFolder()
     AndroidLabelJournal(lost).use{it.beginClaim()}
     AndroidLabelJournal(lost).use { j ->
         assertNull(j.recoverableJob());mustFail { j.beginClaim() }
         mustFail { AndroidLabelExecution.recoverConfirmedAck(j){true} }
     }
 }
 @Test fun interruptedConfirmedCleanupKeepsRecoverableIdentity() {
     val dir=tmp.newFolder()
     AndroidLabelJournal(dir).use { j->j.beginClaim();j.recordAttempt(claim.jobId) }
     // Simulate crash after the first deletion in confirmed cleanup.
     assertTrue(java.io.File(dir,"unresolved").delete())
     AndroidLabelJournal(dir).use { j->
         mustFail { j.beginClaim() }
         assertEquals(claim.jobId,j.recoverableJob())
         mustFail { AndroidLabelExecution.recoverConfirmedAck(j){false} }
         AndroidLabelExecution.recoverConfirmedAck(j){it==claim.jobId}
         j.assertCanClaim()
         j.beginClaim()
         mustFail { j.recordAttempt(claim.jobId) }
     }
 }
 @Test fun unavailableAdapterDoesNotSendBytes() {
     val acks=mutableListOf<Boolean>()
     AndroidLabelJournal(tmp.newFolder()).use { j ->
         j.beginClaim()
         mustFail { AndroidLabelExecution.executeClaim(j,claim,b,raster,emptyList()){_,_,ok->acks.add(ok)} }
         mustFail { j.beginClaim() }
     }
     assertEquals(listOf(false),acks)
 }
}
