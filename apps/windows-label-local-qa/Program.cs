using System.Text.Json;
using Cpipos.WindowsRuntime;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.SequenceEqual(new[] { "--self-test" }))
        {
            JournalTest();
            EndpointTest();
            ExecutionTest().GetAwaiter().GetResult();
            SpoolDeadlineTest().GetAwaiter().GetResult();
            InitializationDeadlineTest().GetAwaiter().GetResult();
            return 0;
        }
        if (args.Length != 0 || Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_QA") != "1")
            return 2;
        ApplicationConfiguration.Initialize();
        // Explicit local QA only. Never start the ordinary receipt bridge.
        var endpoint = new Uri(Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_ENDPOINT") ?? "");
        if (endpoint.Host != "127.0.0.1") return 2;
        var key = Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_AGENT_KEY") ?? "";
        var binding = JsonSerializer.Deserialize<DedicatedLabelExecution.Binding>(
            File.ReadAllText(Environment.GetEnvironmentVariable("CPIPOS_LABEL_LOCAL_BINDING_FILE") ?? ""))
            ?? throw new InvalidOperationException("Binding missing.");
        var directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "CpIPOS", "LabelLocalQA", "StationJournal", binding.AgentId.ToString("N"));
        using var journal = new LabelStationJournal(directory);
        using var poller = new LocalLabelPoller(endpoint, key, journal, binding);
        using var form = new Form { Text = "CpIPOS Label LOCAL QA — dedicated printer only", Width = 630, Height = 220 };
        using var button = new Button { Text = "Claim one synthetic label sheet", Dock = DockStyle.Top, Height = 45 };
        using var status = new Label { Text = "Use only an enrolled dedicated QA printer and synthetic data.", Dock = DockStyle.Fill };
        using var recover = new Button { Text = "Verify recorded ACK (no print)", Dock = DockStyle.Bottom, Height = 40 };
        form.Controls.Add(recover);
        form.Controls.Add(status);
        form.Controls.Add(button);
        bool busy = false, halted = false;
        form.FormClosing += (_, e) => { if (busy) e.Cancel = true; };
        button.Click += async (_, _) =>
        {
            if (busy || halted) return;
            busy = true; button.Enabled = false;
            try
            {
                using var renderer = new OfflineLabelRenderer(binding);
                var accepted = await poller.PollOnceAsync(renderer.RenderAsync, CancellationToken.None);
                status.Text = accepted ? "Spool accepted; inspect paper and scan actual barcode." : "No eligible sheet.";
            }
            catch
            {
                halted = true;
                status.Text = "Station halted: outcome unconfirmed. Inspect local journal and physical spool. DO NOT retry.";
            }
            finally { busy = false; button.Enabled = !halted; }
        };
        recover.Click += async (_, _) =>
        {
            if (busy) return;
            busy = true; button.Enabled = false; recover.Enabled = false; halted = true;
            try
            {
                await poller.RecoverConfirmedAckAsync(CancellationToken.None);
                status.Text = "Server ACK verified and recovery audited. Close and restart QA host deliberately. No sheet reprinted.";
            }
            catch { status.Text = "No recoverable confirmed ACK. Station remains halted. Do not retry printing."; }
            finally { busy = false; recover.Enabled = true; }
        };
        Application.Run(form);
        return 0;
    }

    private static void EndpointTest()
    {
        const string remote = "https://pos.cuttingpointinnovation.com/api/print-agent/v1/labels";
        const string local = "http://127.0.0.1:3000/api/print-agent/v1/labels";
        if (!LocalLabelPoller.EndpointAllowed(new Uri(remote), false, true) ||
            !LocalLabelPoller.EndpointAllowed(new Uri(local), true, false))
            throw new Exception("Expected exact endpoint.");
        foreach (var url in new[] { remote, local })
            if (LocalLabelPoller.EndpointAllowed(new Uri(url), false, false) ||
                LocalLabelPoller.EndpointAllowed(new Uri(url), true, true))
                throw new Exception("Endpoint enabled without a single mode.");
        foreach (var url in new[] { remote + "?x=1", remote + "#x", "http://pos.cuttingpointinnovation.com/api/print-agent/v1/labels",
            "https://pos.cuttingpointinnovation.com.example.org/api/print-agent/v1/labels",
            "https://pos.cuttingpointinnovation.com:8443/api/print-agent/v1/labels",
            "https://pos.cuttingpointinnovation.com/api/print-agent/v1/jobs/claim" })
            if (LocalLabelPoller.EndpointAllowed(new Uri(url), false, true))
                throw new Exception("Unexpected remote endpoint allowed.");
    }

    private static async Task ExecutionTest()
    {
        var binding = new DedicatedLabelExecution.Binding(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            "Synthetic QA printer", 50, 30, 203, "gap");
        var job = Guid.NewGuid(); var claim = Guid.NewGuid();
        JsonElement Payload(Guid media) => JsonSerializer.SerializeToElement(new {
            protocol = "rw_label_sheet_v1", runtime = "windows_native", transport = "windows_spool_custom_v1",
            agentId = binding.AgentId, printerId = binding.PrinterId, mediaId = media,
            paperWidthMm = binding.WidthMm, paperHeightMm = binding.HeightMm, dpi = binding.Dpi,
            mediaKind = binding.MediaKind, pageNumber = 1, pageCount = 1, labelCount = 1, html = "synthetic sheet"
        });
        int submissions = 0; var acks = new List<bool>();
        Task Submit(string html, CancellationToken ct) { if (html != "synthetic sheet") throw new Exception("Wrong sheet."); submissions++; return Task.CompletedTask; }
        Task Finish(Guid id, Guid token, bool ok, CancellationToken ct)
        {
            if (id != job || token != claim) throw new Exception("ACK identity changed.");
            acks.Add(ok); return Task.CompletedTask;
        }
        var executor = new DedicatedLabelExecution();
        await executor.ExecuteCoreAsync(job, claim, Payload(binding.MediaId), binding, Submit, Finish, CancellationToken.None);
        if (submissions != 1 || !acks.SequenceEqual(new[]{true})) throw new Exception("Spool/ACK sequence failed.");
        await MustFailAsync(() => executor.ExecuteCoreAsync(job, claim, Payload(binding.MediaId), binding, Submit, Finish, CancellationToken.None));
        if (submissions != 1 || acks.Count != 1) throw new Exception("Duplicate sheet accepted.");
        executor = new DedicatedLabelExecution(); acks.Clear();
        await MustFailAsync(() => executor.ExecuteCoreAsync(job, claim, Payload(Guid.NewGuid()), binding, Submit, Finish, CancellationToken.None));
        if (submissions != 1 || !acks.SequenceEqual(new[]{false})) throw new Exception("Wrong media was spooled.");
        executor = new DedicatedLabelExecution(); acks.Clear();
        await MustFailAsync(() => executor.ExecuteCoreAsync(job, claim, Payload(binding.MediaId), binding,
            (_, _) => throw new InvalidOperationException("synthetic spool error"), Finish, CancellationToken.None));
        if (!acks.SequenceEqual(new[]{false})) throw new Exception("Unknown outcome not quarantined.");
        executor = new DedicatedLabelExecution(); acks.Clear();
        await MustFailAsync(() => executor.ExecuteCoreAsync(job, claim, Payload(binding.MediaId), binding, Submit,
            (_, _, _, _) => throw new IOException("synthetic lost ACK"), CancellationToken.None));
        await MustFailAsync(() => executor.ExecuteCoreAsync(Guid.NewGuid(), claim, Payload(binding.MediaId), binding, Submit, Finish, CancellationToken.None));
        if (submissions != 2 || acks.Count != 0) throw new Exception("Lost ACK permitted further spool.");
    }

    private static async Task SpoolDeadlineTest()
    {
        var ok = Task.FromResult(CoreWebView2PrintStatus.Succeeded);
        await LabelCustomMediaSpool.AwaitSpoolAsync(ok, TimeSpan.FromSeconds(1), CancellationToken.None);
        var stalled = new TaskCompletionSource<CoreWebView2PrintStatus>(TaskCreationOptions.RunContinuationsAsynchronously);
        var b = new DedicatedLabelExecution.Binding(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            "Synthetic QA printer", 50, 30, 203, "gap");
        var job = Guid.NewGuid(); var claim = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new {
            protocol = "rw_label_sheet_v1", runtime = "windows_native", transport = "windows_spool_custom_v1",
            agentId = b.AgentId, printerId = b.PrinterId, mediaId = b.MediaId, mediaKind = b.MediaKind,
            paperWidthMm = b.WidthMm, paperHeightMm = b.HeightMm, dpi = b.Dpi,
            pageNumber = 1, pageCount = 1, labelCount = 1, html = "synthetic sheet"
        });
        string directory = Path.Combine(Path.GetTempPath(), "cpipos-label-deadline-" + Guid.NewGuid().ToString("N"));
        var acknowledgments = new List<bool>();
        int submissions = 0;
        try
        {
            using (var journal = new LabelStationJournal(directory))
            {
                journal.BeginClaim(); journal.RecordAttempt(job);
                var executor = new DedicatedLabelExecution();
                Task Submit(string html, CancellationToken ct)
                {
                    submissions++;
                    return LabelCustomMediaSpool.AwaitSpoolAsync(stalled.Task, TimeSpan.FromMilliseconds(30), ct);
                }
                Task Finish(Guid id, Guid token, bool accepted, CancellationToken ct)
                {
                    if (id != job || token != claim) throw new Exception("ACK identity changed.");
                    acknowledgments.Add(accepted);
                    if (accepted) journal.CompleteConfirmedClaim();
                    return Task.CompletedTask;
                }
                await MustFailAsync(() => executor.ExecuteCoreAsync(job, claim, payload, b, Submit, Finish,
                    CancellationToken.None)).WaitAsync(TimeSpan.FromSeconds(5));
                if (stalled.Task.IsCompleted || !acknowledgments.SequenceEqual(new[]{false}) ||
                    journal.RecoverableJob() != job)
                    throw new Exception("Timeout did not preserve unknown outcome.");
                // A late successful driver result cannot become a positive ACK.
                stalled.SetResult(CoreWebView2PrintStatus.Succeeded);
                await MustFailAsync(() => executor.ExecuteCoreAsync(Guid.NewGuid(), claim, payload, b, Submit, Finish, CancellationToken.None));
                if (submissions != 1 || !acknowledgments.SequenceEqual(new[]{false}))
                    throw new Exception("Late completion allowed another print or ACK.");
                MustFail(journal.BeginClaim);
            }
            using var restart = new LabelStationJournal(directory);
            MustFail(restart.BeginClaim);
            if (restart.RecoverableJob() != job) throw new Exception("Unknown marker lost across restart.");
        }
        finally { Directory.Delete(directory, true); }

        var lateFault = new TaskCompletionSource<CoreWebView2PrintStatus>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancel = new CancellationTokenSource();
        cancel.Cancel();
        await MustFailAsync(() => LabelCustomMediaSpool.AwaitSpoolAsync(lateFault.Task, TimeSpan.FromSeconds(1), cancel.Token));
        lateFault.SetException(new IOException("synthetic late driver error"));
    }

    private static async Task InitializationDeadlineTest()
    {
        int ensureCalls = 0;
        await OfflineLabelRenderer.InitializeWithinAsync(
            () => Task.FromResult(1), env => { ensureCalls++; return Task.CompletedTask; },
            TimeSpan.FromSeconds(1), CancellationToken.None);
        if (ensureCalls != 1) throw new Exception("Initialization success path failed.");
        var stalledEnv = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        ensureCalls = 0;
        await MustFailAsync(() => OfflineLabelRenderer.InitializeWithinAsync(
            () => stalledEnv.Task, env => { ensureCalls++; return Task.CompletedTask; },
            TimeSpan.FromMilliseconds(30), CancellationToken.None)).WaitAsync(TimeSpan.FromSeconds(5));
        stalledEnv.SetResult(1);
        if (ensureCalls != 0) throw new Exception("Late environment started browser initialization.");

        var binding = new DedicatedLabelExecution.Binding(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            "Synthetic QA printer", 50, 30, 203, "gap");
        var job = Guid.NewGuid(); var claim = Guid.NewGuid();
        var payload = JsonSerializer.SerializeToElement(new {
            protocol = "rw_label_sheet_v1", runtime = "windows_native", transport = "windows_spool_custom_v1",
            agentId = binding.AgentId, printerId = binding.PrinterId, mediaId = binding.MediaId, mediaKind = binding.MediaKind,
            paperWidthMm = binding.WidthMm, paperHeightMm = binding.HeightMm, dpi = binding.Dpi,
            pageNumber = 1, pageCount = 1, labelCount = 1, html = "synthetic sheet"
        });
        var stalledBrowser = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        string directory = Path.Combine(Path.GetTempPath(), "cpipos-label-init-" + Guid.NewGuid().ToString("N"));
        var acks = new List<bool>();
        int spoolCalls = 0;
        try
        {
            using (var journal = new LabelStationJournal(directory))
            {
                journal.BeginClaim(); journal.RecordAttempt(job);
                var executor = new DedicatedLabelExecution();
                async Task Submit(string html, CancellationToken ct)
                {
                    await OfflineLabelRenderer.InitializeWithinAsync(() => Task.FromResult(1),
                        _ => stalledBrowser.Task, TimeSpan.FromMilliseconds(30), ct);
                    spoolCalls++;
                }
                Task Finish(Guid id, Guid token, bool accepted, CancellationToken ct)
                {
                    if (id != job || token != claim) throw new Exception("ACK identity changed.");
                    acks.Add(accepted);
                    if (accepted) journal.CompleteConfirmedClaim();
                    return Task.CompletedTask;
                }
                await MustFailAsync(() => executor.ExecuteCoreAsync(job, claim, payload, binding,
                    Submit, Finish, CancellationToken.None)).WaitAsync(TimeSpan.FromSeconds(5));
                stalledBrowser.SetResult(true);
                await MustFailAsync(() => executor.ExecuteCoreAsync(Guid.NewGuid(), claim, payload, binding,
                    Submit, Finish, CancellationToken.None));
                if (spoolCalls != 0 || !acks.SequenceEqual(new[]{false}) || journal.RecoverableJob() != job)
                    throw new Exception("Late initialization bypassed quarantine.");
                MustFail(journal.BeginClaim);
            }
            using var restart = new LabelStationJournal(directory);
            MustFail(restart.BeginClaim);
            if (restart.RecoverableJob() != job) throw new Exception("Initialization fence lost on restart.");
        }
        finally { Directory.Delete(directory, true); }
        // A cancelled in-flight wait must not start the next stage.
        var cancelledEnv = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancel = new CancellationTokenSource();
        var attempt = OfflineLabelRenderer.InitializeWithinAsync(() => cancelledEnv.Task,
            _ => { ensureCalls++; return Task.CompletedTask; }, TimeSpan.FromSeconds(5), cancel.Token);
        cancel.Cancel();
        await MustFailAsync(() => attempt).WaitAsync(TimeSpan.FromSeconds(5));
        cancelledEnv.SetException(new IOException("synthetic late environment fault"));
        if (ensureCalls != 0) throw new Exception("Cancellation allowed browser initialization.");
    }

    private static async Task MustFailAsync(Func<Task> action)
    {
        try { await action(); }
        catch (InvalidOperationException) { return; }
        throw new Exception("Expected fail-closed execution.");
    }

    private static void JournalTest()
    {
        string path = Path.Combine(Path.GetTempPath(), "cpipos-label-journal-" + Guid.NewGuid().ToString("N"));
        var job = Guid.NewGuid();
        try
        {
            using (var first = new LabelStationJournal(path))
            {
                MustFail(() => { using var second = new LabelStationJournal(path); });
                first.BeginClaim();
                first.RecordAttempt(job);
                if (first.RecoverableJob() != job) throw new Exception("Exact recovery marker missing.");
                MustFail(() => first.RecordAttempt(job));
                File.Delete(Path.Combine(path, "unresolved.json")); // synthetic interruption between cleanup deletions
                MustFail(first.BeginClaim);
                if (first.RecoverableJob() != job) throw new Exception("Interrupted cleanup lost job identity.");
                first.CompleteConfirmedClaim();
                if (first.RecoverableJob() != null) throw new Exception("Recovery marker retained after ACK.");
                first.BeginClaim();
                // Simulate loss of response after the next claim began.
            }
            using (var restart = new LabelStationJournal(path))
                MustFail(restart.BeginClaim);
            // Test-only cleanup of a synthetic marker, never an operator recovery method.
            File.Delete(Path.Combine(path, "unresolved.json"));
            using (var restart = new LabelStationJournal(path))
            {
                restart.BeginClaim();
                MustFail(() => restart.RecordAttempt(job));
            }
        }
        finally { Directory.Delete(path, true); }
    }

    private static void MustFail(Action action)
    {
        try { action(); }
        catch (IOException) { return; }
        catch (InvalidOperationException) { return; }
        throw new Exception("Expected fail-closed journal behavior.");
    }
}
