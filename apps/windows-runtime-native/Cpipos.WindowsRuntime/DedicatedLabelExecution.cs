using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Cpipos.WindowsRuntime;

/// <summary>One-shot execution for an explicitly enrolled label station. The host must
/// supply an isolated STA renderer with network/file/script access disabled and a
/// validated single-sheet document. Not registered in the live receipt agent.</summary>
internal sealed class DedicatedLabelExecution
{
    internal sealed record Binding(Guid AgentId, Guid PrinterId, Guid MediaId,
        string InstalledPrinterName, double WidthMm, double HeightMm, int Dpi, string MediaKind);

    private readonly SemaphoreSlim _gate = new(1, 1);
    private bool _reviewRequired;
    private readonly HashSet<Guid> _attempted = new();

    // The authenticated claim client must retain job/claim identity and never
    // resend a claimed sheet after an unknown outcome or process restart.
    internal async Task ExecuteClaimAsync(Guid jobId, Guid claimToken, JsonElement payload,
        Binding binding, Func<string, CancellationToken, Task<CoreWebView2>> renderOfflineSheet,
        Func<Guid, Guid, bool, CancellationToken, Task> finish,
        CancellationToken token) =>
        ExecuteCoreAsync(jobId, claimToken, payload, binding, async (html, ct) =>
        {
            var browser = await renderOfflineSheet(html, ct);
            await LabelCustomMediaSpool.SubmitRenderedSheetAsync(browser,
                binding.InstalledPrinterName, binding.WidthMm, binding.HeightMm, binding.Dpi, ct);
        }, finish, token);

    // Same execution core used by the real native path; QA injects a synthetic
    // spool callback to verify the state machine without a printer.
    internal async Task ExecuteCoreAsync(Guid jobId, Guid claimToken, JsonElement payload,
        Binding binding, Func<string, CancellationToken, Task> submit,
        Func<Guid, Guid, bool, CancellationToken, Task> finish, CancellationToken token)
    {
        await _gate.WaitAsync(token);
        try
        {
            if (_reviewRequired || jobId == Guid.Empty || claimToken == Guid.Empty ||
                !_attempted.Add(jobId))
                throw new InvalidOperationException("label_manual_review_required");
            bool accepted = false;
            try
            {
                var html = Validate(payload, binding);
                await submit(html, token);
                accepted = true;
            }
            catch
            {
                _reviewRequired = true;
                // Even a pre-spool failure is conservatively quarantined.
                try { await finish(jobId, claimToken, false, CancellationToken.None); }
                catch { /* Server claim remains blocked; never retry the print. */ }
                throw;
            }

            try { await finish(jobId, claimToken, accepted, token); }
            catch
            {
                _reviewRequired = true;
                throw new InvalidOperationException("label_ack_unconfirmed_do_not_reprint");
            }
        }
        finally { _gate.Release(); }
    }

    internal static string Validate(JsonElement p, Binding b)
    {
        if (b.AgentId == Guid.Empty || b.PrinterId == Guid.Empty || b.MediaId == Guid.Empty ||
            string.IsNullOrWhiteSpace(b.InstalledPrinterName) ||
            !double.IsFinite(b.WidthMm) || !double.IsFinite(b.HeightMm) ||
            b.WidthMm < 10 || b.WidthMm > 500 || b.HeightMm < 10 || b.HeightMm > 500 ||
            (b.Dpi != 203 && b.Dpi != 300) ||
            (b.MediaKind != "gap" && b.MediaKind != "black_mark" && b.MediaKind != "sheet"))
            throw new InvalidOperationException("label_binding_invalid");
        if (p.GetProperty("protocol").GetString() != "rw_label_sheet_v1" ||
            p.GetProperty("runtime").GetString() != "windows_native" ||
            p.GetProperty("transport").GetString() != "windows_spool_custom_v1" ||
            p.GetProperty("agentId").GetGuid() != b.AgentId ||
            p.GetProperty("printerId").GetGuid() != b.PrinterId ||
            p.GetProperty("mediaId").GetGuid() != b.MediaId ||
            p.GetProperty("mediaKind").GetString() != b.MediaKind ||
            p.GetProperty("paperWidthMm").GetDouble() != b.WidthMm ||
            p.GetProperty("paperHeightMm").GetDouble() != b.HeightMm ||
            p.GetProperty("dpi").GetInt32() != b.Dpi)
            throw new InvalidOperationException("label_binding_mismatch");
        int page = p.GetProperty("pageNumber").GetInt32();
        int total = p.GetProperty("pageCount").GetInt32();
        int count = p.GetProperty("labelCount").GetInt32();
        string html = p.GetProperty("html").GetString() ?? "";
        if (page < 1 || total > 500 || page > total || count < 1 || count > 100 ||
            html.Length == 0 || html.Length > 400000)
            throw new InvalidOperationException("label_sheet_invalid");
        // This is envelope validation, not HTML sanitization. The host must isolate
        // its renderer and validate exact page count before invoking this executor.
        return html;
    }
}
