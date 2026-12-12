package com.cpipos.pos

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.Proxy
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Authenticated wire implementation for isolated Android QA only.
 * No production endpoint, automatic retries, redirects, receipt-agent credentials
 * or persistent key storage. Caller must explicitly opt into a disposable local
 * environment and run on a worker. No Android runtime startup registration.
 */
internal class AndroidLabelHttpApi(
    endpoint: String,
    private val agentKey: String,
    localQa: Boolean,
    private val gapMm: Double
) : AndroidLabelAgentCandidate.Api {
    private val url = endpoint.toHttpUrl()
    private val client = newClient()

    init {
        require(localQa && endpointAllowed(url)) { "label_local_endpoint_required" }
        require(gapMm.isFinite() && gapMm in 0.1..20.0 && kotlin.math.abs(gapMm*10-kotlin.math.round(gapMm*10))<1e-7)
        require(agentKey.isNotBlank() && agentKey.length <= 512 &&
            agentKey.all { it.code in 33..126 }) { "label_agent_key_invalid" }
    }

    override fun heartbeat(binding: AndroidLabelExecution.Binding): AndroidLabelAgentCandidate.Ready {
        val d = request("heartbeat", bindingFields(binding))
        check(d.get("ready") == true) { "label_not_ready" }
        return AndroidLabelAgentCandidate.Ready(uuid(d,"agentId"),uuid(d,"printerId"),uuid(d,"mediaId"))
    }

    override fun claim(binding: AndroidLabelExecution.Binding): AndroidLabelAgentCandidate.Delivery? {
        val jobs = request("claim",bindingFields(binding)).getJSONArray("jobs")
        check(jobs.length() <= 1) { "label_claim_invalid" }
        if (jobs.length() == 0) return null
        val j = jobs.getJSONObject(0)
        val p = j.getJSONObject("payload")
        val sheet = AndroidLabelExecution.Sheet(
            uuid(p,"agentId"),uuid(p,"printerId"),uuid(p,"mediaId"),
            str(p,"protocol"),str(p,"runtime"),str(p,"transport"),
            number(p,"paperWidthMm"),number(p,"paperHeightMm"),integer(p,"dpi"),
            str(p,"mediaKind"),integer(p,"pageNumber"),integer(p,"pageCount"),integer(p,"labelCount")
        )
        return AndroidLabelAgentCandidate.Delivery(
            AndroidLabelExecution.Claim(uuid(j,"id"),uuid(j,"claim_token"),sheet),str(p,"html"))
    }

    override fun finish(job: UUID, token: UUID, ack: Boolean) {
        val d = request("finish",JSONObject().put("jobId",job.toString())
            .put("claimToken",token.toString()).put("ack",ack))
        check(d.get("acknowledged") == true && d.get("physical_print_confirmed") == false) { "label_ack_unconfirmed" }
    }

    override fun recoverConfirmedAck(job: UUID): Boolean {
        val d = request("recover_ack",JSONObject().put("jobId",job.toString()))
        return d.get("recoverable") == true && d.get("physical_print_confirmed") == false
    }

    private fun bindingFields(b: AndroidLabelExecution.Binding) =
        JSONObject().put("printerId",b.printerId.toString()).put("mediaId",b.mediaId.toString())
            .put("usb",JSONObject().put("fingerprint",b.hardware.physicalFingerprint)
                .put("firmware",b.hardware.firmware).put("gapMm",gapMm))

    private fun request(action: String, body: JSONObject): JSONObject {
        body.put("action",action).put("protocol","rw_label_sheet_v1")
        val req = Request.Builder().url(url).header("x-print-agent-key",agentKey)
            .post(oneShotBody(body.toString())).build()
        client.newCall(req).execute().use { res ->
            check(res.isSuccessful) { "label_http_unconfirmed" }
            val payload = res.body ?: error("label_response_missing")
            val source = payload.source()
            check(!source.request(2_000_001L)) { "label_response_too_large" }
            val envelope = JSONObject(source.readUtf8())
            check(envelope.isNull("error")) { "label_response_error" }
            return envelope.getJSONObject("data")
        }
    }

    private fun str(o: JSONObject, k: String) = o.get(k) as? String ?: error("label_invalid_string")
    private fun uuid(o: JSONObject, k: String): UUID {
        val s = str(o,k); val id = UUID.fromString(s)
        require(id.toString() == s && id != UUID(0,0))
        return id
    }
    private fun number(o: JSONObject, k: String): Double {
        val n = (o.get(k) as? Number)?.toDouble() ?: error("label_invalid_number")
        require(n.isFinite())
        return n
    }
    private fun integer(o: JSONObject, k: String): Int {
        val n = number(o,k)
        require(n == n.toInt().toDouble())
        return n.toInt()
    }

    companion object {
        internal fun newClient() = OkHttpClient.Builder()
            .proxy(Proxy.NO_PROXY)
            .followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .callTimeout(20, TimeUnit.SECONDS)
            .build()

        internal fun oneShotBody(json: String): RequestBody {
            val delegate = json.toRequestBody("application/json".toMediaType())
            return object : RequestBody() {
                override fun contentType() = delegate.contentType()
                override fun contentLength() = delegate.contentLength()
                override fun isOneShot() = true
                override fun writeTo(sink: BufferedSink) = delegate.writeTo(sink)
            }
        }

        internal fun endpointAllowed(url: HttpUrl): Boolean =
            url.scheme == "http" && url.host == "127.0.0.1" &&
            url.encodedPath == "/api/print-agent/v1/labels" &&
            url.encodedUsername.isEmpty() && url.encodedPassword.isEmpty() &&
            url.query == null && url.fragment == null
    }
}
