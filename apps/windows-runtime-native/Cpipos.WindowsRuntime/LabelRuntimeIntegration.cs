using System.Text.Json;
using System.Windows.Forms;

namespace Cpipos.WindowsRuntime;

// Integrates the same label executor into the existing Windows web POS host.
// No receipt handler, external print window, or new production startup path.
// Local-only until migration, enrollment, native acceptance and security close.
internal sealed class LabelRuntimeIntegration : IDisposable
{
    private readonly Form _form;
    private readonly LabelStationJournal _journal;
    private readonly LocalLabelPoller _poller;
    private readonly DedicatedLabelExecution.Binding _binding;
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 5000 };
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
        if (Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_QA") != "1" ||
            !options.UseLegacyWebPos || !options.AllowCustomAppUrl ||
            !Uri.TryCreate(options.AppUrl, UriKind.Absolute, out var app) ||
            app.Scheme != "http" || app.Host != "127.0.0.1") return null;
        LabelStationJournal? journal = null;
        LocalLabelPoller? poller = null;
        try
        {
            var endpoint = new Uri(Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_ENDPOINT") ?? "");
            if (endpoint.GetLeftPart(UriPartial.Authority) != app.GetLeftPart(UriPartial.Authority))
                throw new InvalidOperationException("label_endpoint_origin_mismatch");
            var key = Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_AGENT_KEY") ?? "";
            var binding = JsonSerializer.Deserialize<DedicatedLabelExecution.Binding>(
                File.ReadAllText(Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_BINDING_FILE") ?? ""))
                ?? throw new InvalidOperationException("label_binding_missing");
            // Require an explicitly configured separate receipt printer; never
            // assume the OS default is a safe distinct printer.
            if (string.IsNullOrWhiteSpace(options.WindowsPrinter) ||
                string.Equals(options.WindowsPrinter.Trim(), binding.InstalledPrinterName.Trim(), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("label_dedicated_printer_required");
            if (binding.AgentId == Guid.Empty || binding.PrinterId == Guid.Empty || binding.MediaId == Guid.Empty)
                throw new InvalidOperationException("label_binding_invalid");
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CpIPOS", "LabelLocalQA", "StationJournal", binding.AgentId.ToString("N"));
            journal = new LabelStationJournal(dir);
            journal.AssertCanClaim();
            poller = new LocalLabelPoller(endpoint, key, journal, binding);
            return new LabelRuntimeIntegration(form, journal, poller, binding);
        }
        catch
        {
            poller?.Dispose(); journal?.Dispose();
            form.Shown += (_, _) => form.Text += " | Label QA halted";
            return null; // Normal POS and receipt bridge remain available.
        }
    }

    private void OnShown(object? sender, EventArgs e)
    {
        _form.Text += " | Label Local QA";
        _timer.Start();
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
