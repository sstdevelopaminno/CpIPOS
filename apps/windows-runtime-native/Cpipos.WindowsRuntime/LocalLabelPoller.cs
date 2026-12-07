using System.Net.Http.Json;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace Cpipos.WindowsRuntime;

// Used by the dedicated local QA host and explicit local Windows POS integration; no production
// receipt polling modification. One request at a time; a lost response blocks the
// station journal rather than attempting a new claim.
internal sealed class LocalLabelPoller : IDisposable
{
    private readonly HttpClient _http;
    private readonly Uri _endpoint;
    private readonly LabelStationJournal _journal;
    private readonly DedicatedLabelExecution _executor = new();
    private readonly DedicatedLabelExecution.Binding _binding;

    internal LocalLabelPoller(Uri endpoint, string agentKey,
        LabelStationJournal journal, DedicatedLabelExecution.Binding binding)
    {
        if (!EndpointAllowed(endpoint,
            Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_QA") == "1",
            Environment.GetEnvironmentVariable("CPIPOS_LABEL_RELEASE_ENABLED") == "1") ||
            string.IsNullOrWhiteSpace(agentKey))
            throw new InvalidOperationException("label_endpoint_not_authorized");
        _endpoint = endpoint; _journal = journal; _binding = binding;
        _http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false, UseCookies = false })
            { Timeout = TimeSpan.FromSeconds(20) };
        _http.DefaultRequestHeaders.Add("x-print-agent-key", agentKey);
    }

    internal static bool EndpointAllowed(Uri endpoint, bool localQa, bool releaseEnabled)
    {
        if (!endpoint.IsAbsoluteUri || endpoint.AbsolutePath != "/api/print-agent/v1/labels" ||
            endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0 || endpoint.UserInfo.Length != 0)
            return false;
        // Modes are mutually exclusive; no arbitrary remote origin or redirect.
        if (localQa && !releaseEnabled)
            return endpoint.Scheme == "http" && endpoint.Host == "127.0.0.1";
        return releaseEnabled && !localQa && endpoint.Scheme == "https" &&
            endpoint.Host == "pos.cuttingpointinnovation.com" && endpoint.IsDefaultPort;
    }

    internal async Task<bool> PollOnceAsync(Func<string, CancellationToken, Task<CoreWebView2>> render, CancellationToken token)
    {
        if (SynchronizationContext.Current is not WindowsFormsSynchronizationContext)
            throw new InvalidOperationException("label_sta_required");
        _journal.AssertCanClaim();
        // Do not advertise ready for unresolved stations or an incompatible driver.
        LabelCustomMediaSpool.ValidateDriver(_binding.InstalledPrinterName,_binding.WidthMm,_binding.HeightMm,_binding.Dpi);
        var beat = await SendAsync(new { protocol = "rw_label_sheet_v1", action = "heartbeat",
            printerId = _binding.PrinterId, mediaId = _binding.MediaId }, token);
        if (beat.GetProperty("ready").ValueKind != JsonValueKind.True)
            throw new InvalidOperationException("label_heartbeat_denied");
        _journal.BeginClaim();
        var data = await SendAsync(new { protocol = "rw_label_sheet_v1", action = "claim",
            printerId = _binding.PrinterId, mediaId = _binding.MediaId }, token);
        var jobs = data.GetProperty("jobs");
        if (jobs.ValueKind != JsonValueKind.Array || jobs.GetArrayLength() > 1)
            throw new InvalidOperationException("label_claim_invalid");
        if (jobs.GetArrayLength() == 0)
        {
            _journal.CompleteConfirmedClaim();
            return false;
        }
        var job = jobs[0];
        var jobId = job.GetProperty("id").GetGuid();
        var claimToken = job.GetProperty("claim_token").GetGuid();
        _journal.RecordAttempt(jobId);
        await _executor.ExecuteClaimAsync(jobId, claimToken, job.GetProperty("payload"), _binding, render,
            async (id, claim, ack, ct) =>
            {
                var result = await SendAsync(new { protocol = "rw_label_sheet_v1", action = "finish",
                    jobId = id, claimToken = claim, ack }, ct);
                if (result.GetProperty("acknowledged").ValueKind != JsonValueKind.True)
                    throw new InvalidOperationException("label_ack_unconfirmed");
                // Only a positive ACK can clear local unresolved intent.
                if (ack) _journal.CompleteConfirmedClaim();
            }, token);
        return true;
    }

    internal async Task RecoverConfirmedAckAsync(CancellationToken token)
    {
        var id = _journal.RecoverableJob() ?? throw new InvalidOperationException("label_recovery_no_exact_job");
        var data = await SendAsync(new { protocol = "rw_label_sheet_v1", action = "recover_ack", jobId = id }, token);
        if (data.GetProperty("recoverable").ValueKind != JsonValueKind.True)
            throw new InvalidOperationException("label_recovery_denied");
        _journal.CompleteConfirmedClaim();
        // Restart the QA host deliberately; never resume automatically here.
    }

    private async Task<JsonElement> SendAsync(object body, CancellationToken token)
    {
        using var res = await _http.PostAsJsonAsync(_endpoint, body, token);
        res.EnsureSuccessStatusCode();
        var bytes = await res.Content.ReadAsByteArrayAsync(token);
        if (bytes.Length > 4_000_000) throw new InvalidOperationException("label_response_invalid");
        using var doc = JsonDocument.Parse(bytes);
        return doc.RootElement.GetProperty("data").Clone();
    }

    public void Dispose() => _http.Dispose();
}
