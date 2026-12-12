using System.Text.Json;
using System.Windows.Forms;

namespace Cpipos.WindowsRuntime;

// Integrates the same label executor into the existing Windows web POS host.
// No receipt handler, external print window, or new production startup path.
// Release client is opt-in and exact HTTPS origin only. Server remains local-only until release approval.
internal sealed class LabelRuntimeIntegration : IDisposable
{
    private readonly Form _form;
    private readonly LabelStationJournal _journal;
    private readonly LocalLabelPoller _poller;
    private readonly DedicatedLabelExecution.Binding _binding;
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 10000 };
    private bool _busy, _halted, _closing;

    private LabelRuntimeIntegration(Form form, LabelStationJournal journal, LocalLabelPoller poller,
        DedicatedLabelExecution.Binding binding)
    {
        _form = form; _journal = journal; _poller = poller; _binding = binding;
        _form.Shown += OnShown;
        _form.FormClosing += OnClosing;
        _timer.Tick += OnTick;
    }

    internal static LabelRuntimeIntegration? AttachIfLocalQa(Form form, RuntimeOptions options)
    {
        bool local = Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_QA") == "1";
        bool release = Environment.GetEnvironmentVariable("CPIPOS_LABEL_RELEASE_ENABLED") == "1";
        if (local == release || !options.UseLegacyWebPos ||
            !Uri.TryCreate(options.AppUrl, UriKind.Absolute, out var app)) return null;
        if (local && (!options.AllowCustomAppUrl || app.Scheme != "http" || app.Host != "127.0.0.1")) return null;
        if (release && (app.Scheme != "https" || app.Host != "pos.cuttingpointinnovation.com" || !app.IsDefaultPort)) return null;
        LabelStationJournal? journal = null;
        LocalLabelPoller? poller = null;
        try
        {
            var endpoint = local
                ? new Uri(Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_ENDPOINT") ?? "")
                : new Uri("https://pos.cuttingpointinnovation.com/api/print-agent/v1/labels");
            if (endpoint.GetLeftPart(UriPartial.Authority) != app.GetLeftPart(UriPartial.Authority))
                throw new InvalidOperationException("label_endpoint_origin_mismatch");
            var key = Environment.GetEnvironmentVariable(local ? "CPIPOS_LABEL_LOCAL_AGENT_KEY" : "CPIPOS_LABEL_RELEASE_AGENT_KEY") ?? "";
            var binding = JsonSerializer.Deserialize<DedicatedLabelExecution.Binding>(
                File.ReadAllText(Environment.GetEnvironmentVariable(local ? "CPIPOS_LABEL_LOCAL_BINDING_FILE" : "CPIPOS_LABEL_RELEASE_BINDING_FILE") ?? ""))
                ?? throw new InvalidOperationException("label_binding_missing");
            // Require an explicitly configured separate receipt printer; never
            // assume the OS default is a safe distinct printer.
            if (string.IsNullOrWhiteSpace(options.WindowsPrinter) ||
                string.Equals(options.WindowsPrinter.Trim(), binding.InstalledPrinterName.Trim(), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("label_dedicated_printer_required");
            if (binding.AgentId == Guid.Empty || binding.PrinterId == Guid.Empty || binding.MediaId == Guid.Empty)
                throw new InvalidOperationException("label_binding_invalid");
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CpIPOS", local ? "LabelLocalQA" : "LabelRelease", "StationJournal", binding.AgentId.ToString("N"));
            journal = new LabelStationJournal(dir);
            poller = new LocalLabelPoller(endpoint, key, journal, binding);
            var integration = new LabelRuntimeIntegration(form, journal, poller, binding);
            try { journal.AssertCanClaim(); }
            catch (InvalidOperationException) { integration._halted = true; }
            return integration;
        }
        catch
        {
            poller?.Dispose(); journal?.Dispose();
            form.Shown += (_, _) => form.Text += " | Label QA halted";
            return null; // Normal POS and receipt bridge remain available.
        }
    }

    private async void OnShown(object? sender, EventArgs e)
    {
        _form.Text += " | Dedicated Label";
        if (!_halted) { _timer.Start(); return; }
        _form.Text += " | Label halted - inspect journal";
        if (_journal.RecoverableJob() == null) return;
        if (MessageBox.Show(_form, "Verify previously recorded server ACK without printing?\nNo unknown claim will be released.",
            "Label recovery", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        _busy = true;
        try
        {
            await _poller.RecoverConfirmedAckAsync(CancellationToken.None);
            MessageBox.Show(_form, "Confirmed ACK recovered. Restart POS deliberately. No label was reprinted.");
        }
        catch { MessageBox.Show(_form, "Recovery denied or unconfirmed. Station remains halted. Do not reprint."); }
        finally { _busy = false; }
    }

    private async void OnTick(object? sender, EventArgs e)
    {
        if (_busy || _halted || _closing) return;
        _busy = true; _timer.Stop();
        try
        {
            // Fresh dedicated offline renderer per sheet. No external print UI.
            using var renderer = new OfflineLabelRenderer(_binding);
            await _poller.PollOnceAsync(renderer.RenderAsync, CancellationToken.None);
        }
        catch
        {
            _halted = true;
            if (!_form.IsDisposed) _form.Text += " | Label halted - inspect journal";
        }
        finally
        {
            _busy = false;
            if (!_halted && !_closing && !_form.IsDisposed) _timer.Start();
        }
    }

    private void OnClosing(object? sender, FormClosingEventArgs e)
    {
        if (_busy)
        {
            e.Cancel = true;
            _closing = true; _timer.Stop();
            // Wait for the in-flight ACK or quarantine. User may close again.
            return;
        }
        _closing = true; _timer.Stop();
    }

    public void Dispose()
    {
        _timer.Stop(); _timer.Dispose();
        _form.Shown -= OnShown; _form.FormClosing -= OnClosing;
        _poller.Dispose(); _journal.Dispose();
    }
}
