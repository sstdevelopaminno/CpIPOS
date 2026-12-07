package com.cpipos.pos

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import java.net.ServerSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.UUID

class AndroidLabelAgentCandidateTest {
    @get:Rule val tmp = TemporaryFolder()
    private val hw = AndroidLabelExecution.Hardware("synthetic","QA-only","test","fixture-device","synthetic-test")
    private val b = AndroidLabelExecution.Binding(UUID.randomUUID(),UUID.randomUUID(),UUID.randomUUID(),50.0,30.0,203,"gap",hw)
    private val sheet = AndroidLabelExecution.Sheet(b.agentId,b.printerId,b.mediaId,"rw_label_sheet_v1",
        "android_native","android_label_raster_v1",50.0,30.0,203,"gap",1,1,1)
    private val claim = AndroidLabelExecution.Claim(UUID.randomUUID(),UUID.randomUUID(),sheet)
    private val delivery = AndroidLabelAgentCandidate.Delivery(claim,"synthetic")
    private val size = LabelSheetRaster.size(50.0,30.0,203)
    private val raster = AndroidLabelExecution.Raster(size.widthDots,size.heightDots,ByteArray(size.rowBytes*size.heightDots))
    private val events = mutableListOf<String>()
    private val adapter = object: AndroidLabelExecution.Adapter {
        override val hardware = hw
        override fun submitOnce(binding:AndroidLabelExecution.Binding,raster:AndroidLabelExecution.Raster) {
            events.add("spool")
        }
    }
    private inner class FakeApi: AndroidLabelAgentCandidate.Api {
        var ready = AndroidLabelAgentCandidate.Ready(b.agentId,b.printerId,b.mediaId)
        var next: AndroidLabelAgentCandidate.Delivery? = delivery
        var loseClaim = false
        var loseAck = false
        var recovered = false
        override fun heartbeat(binding:AndroidLabelExecution.Binding):AndroidLabelAgentCandidate.Ready {
            events.add("heartbeat");return ready
        }
        override fun claim(binding:AndroidLabelExecution.Binding):AndroidLabelAgentCandidate.Delivery? {
            events.add("claim");check(!loseClaim);return next
        }
        override fun finish(job:UUID,token:UUID,ack:Boolean) {
            assertEquals(claim.jobId,job);assertEquals(claim.token,token)
            events.add("ack:"+ack);check(!loseAck)
        }
        override fun recoverConfirmedAck(job:UUID):Boolean {
            assertEquals(claim.jobId,job);events.add("recover");return recovered
        }
    }
    private fun host(j:AndroidLabelJournal,api:AndroidLabelAgentCandidate.Api,adapters:List<AndroidLabelExecution.Adapter> = listOf(adapter),
                     render:(AndroidLabelAgentCandidate.Delivery)->AndroidLabelExecution.Raster = {
                         events.add("render");raster
                     }) = AndroidLabelAgentCandidate(b,j,adapters,api,render)
    private fun reject(block:()->Unit) { try { block() } catch(e:Exception) { return };fail("Expected rejection") }

    @Test fun endpointFence() {
        assertTrue(AndroidLabelHttpApi.endpointAllowed("http://127.0.0.1:3000/api/print-agent/v1/labels".toHttpUrl()))
        listOf("https://pos.cuttingpointinnovation.com/api/print-agent/v1/labels",
            "http://127.0.0.1:3000/api/print-agent/v1/labels?x=1",
            "http://127.0.0.1:3000/api/print-agent/v1/jobs/claim",
            "http://user:pass@127.0.0.1:3000/api/print-agent/v1/labels",
            "http://127.0.0.1.example.org/api/print-agent/v1/labels").forEach {
            assertFalse(AndroidLabelHttpApi.endpointAllowed(it.toHttpUrl()))
        }
    }
    @Test fun retryAfterZeroNeverReplaysClaim() {
        ServerSocket(0, 4, InetAddress.getByName("127.0.0.1")).use { server ->
            server.soTimeout=3000
            val task=FutureTask<Int> {
                var count=0
                server.accept().use { sock ->
                    sock.soTimeout=3000
                    val input=sock.getInputStream().bufferedReader(Charsets.US_ASCII)
                    assertTrue(input.readLine().startsWith("POST "))
                    var length=0
                    while(true) {
                        val line=input.readLine() ?: error("EOF")
                        if(line.isEmpty())break
                        if(line.startsWith("Content-Length:",true))length=line.substringAfter(':').trim().toInt()
                    }
                    repeat(length){check(input.read()!=-1)}
                    count++
                    sock.getOutputStream().write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII))
                    sock.getOutputStream().flush()
                }
                server.soTimeout=1000
                try { server.accept().use { count++ } } catch(_:SocketTimeoutException) {}
                count
            }
            Thread(task).apply { isDaemon=true;start() }
            val api=object:AndroidLabelAgentCandidate.Api by FakeApi() {
                override fun claim(binding:AndroidLabelExecution.Binding):AndroidLabelAgentCandidate.Delivery? {
                    val req=Request.Builder().url("http://127.0.0.1:${server.localPort}/api/print-agent/v1/labels")
                        .post(AndroidLabelHttpApi.oneShotBody("{\"action\":\"claim\"}")).build()
                    AndroidLabelHttpApi.newClient().newCall(req).execute().use{res->check(res.isSuccessful)}
                    return null
                }
            }
            AndroidLabelJournal(tmp.newFolder()).use { j ->
                reject {host(j,api).pollOnce()}
                reject {j.assertCanClaim()}
            }
            assertEquals(1,task.get(5,TimeUnit.SECONDS))
        }
    }
    @Test fun noReviewedAdapterMeansNoNetwork() {
        AndroidLabelJournal(tmp.newFolder()).use { j ->
            reject { host(j,FakeApi(),emptyList()).pollOnce() }
            j.assertCanClaim()
        }
        assertTrue(events.isEmpty())
    }
    @Test fun wrongAuthenticatedAgentNeverClaims() {
        val api = FakeApi().apply { ready=ready.copy(agentId=UUID.randomUUID()) }
        AndroidLabelJournal(tmp.newFolder()).use { j ->
            reject { host(j,api).pollOnce() };j.assertCanClaim()
        }
        assertEquals(listOf("heartbeat"),events)
    }
    @Test fun orderedClaimRenderSpoolAck() {
        val api=FakeApi()
        AndroidLabelJournal(tmp.newFolder()).use { j ->
            val h=host(j,api,render={assertEquals(claim.jobId,j.recoverableJob());events.add("render");raster})
            assertTrue(h.pollOnce());j.assertCanClaim()
            api.next=null;assertFalse(h.pollOnce());j.assertCanClaim()
        }
        assertEquals(listOf("heartbeat","claim","render","spool","ack:true","heartbeat","claim"),events)
    }
    @Test fun lostClaimRemainsBlockedOnRestart() {
        val dir=tmp.newFolder();val api=FakeApi().apply { loseClaim=true }
        AndroidLabelJournal(dir).use { j -> reject { host(j,api).pollOnce() } }
        AndroidLabelJournal(dir).use { j -> reject { host(j,api).pollOnce() };assertNull(j.recoverableJob()) }
        assertEquals(listOf("heartbeat","claim"),events)
    }
    @Test fun wrongMediaIsNeverRenderedOrSpooled() {
        val api=FakeApi().apply { next=delivery.copy(claim=claim.copy(sheet=sheet.copy(mediaId=UUID.randomUUID()))) }
        AndroidLabelJournal(tmp.newFolder()).use { j ->
            reject { host(j,api).pollOnce() };reject { j.assertCanClaim() }
        }
        assertEquals(listOf("heartbeat","claim","ack:false"),events)
    }
    @Test fun rendererFailureQuarantinesBeforeIo() {
        AndroidLabelJournal(tmp.newFolder()).use { j ->
            reject { host(j,FakeApi(),render={error("synthetic render failure")}).pollOnce() }
            assertEquals(claim.jobId,j.recoverableJob());reject { j.assertCanClaim() }
        }
        assertEquals(listOf("heartbeat","claim","ack:false"),events)
    }
    @Test fun lostAckOnlyRecoversAfterServerConfirmationNoAutoResume() {
        val dir=tmp.newFolder();val api=FakeApi().apply { loseAck=true }
        AndroidLabelJournal(dir).use { j -> reject { host(j,api).pollOnce() } }
        AndroidLabelJournal(dir).use { j ->
            val h=host(j,api)
            reject { h.recoverConfirmedAck() };reject { j.assertCanClaim() }
            api.recovered=true;h.recoverConfirmedAck();j.assertCanClaim()
            reject { h.pollOnce() }
        }
        assertEquals(listOf("heartbeat","claim","render","spool","ack:true","recover","recover"),events)
    }
}
