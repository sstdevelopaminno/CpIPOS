using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Cpipos.WindowsRuntime;

// Dedicated offline renderer for the server-generated label template only.
// No receipt renderer, script execution, network resources, or external navigation.
internal sealed class OfflineLabelRenderer : IDisposable
{
    private readonly DedicatedLabelExecution.Binding _binding;
    private readonly Form _host;
    private readonly WebView2 _view;
    private bool _initializationFailed;

    internal OfflineLabelRenderer(DedicatedLabelExecution.Binding binding)
    {
        if (SynchronizationContext.Current is not WindowsFormsSynchronizationContext)
            throw new InvalidOperationException("label_sta_required");
        _binding = binding;
        _host = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None,
            StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000),
            Size = new Size(800, 800), Opacity = 0.01 };
        _view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.White };
        _host.Controls.Add(_view);
        _host.Show();
    }

    internal async Task<CoreWebView2> RenderAsync(string html, CancellationToken token)
    {
        if (_initializationFailed) throw new InvalidOperationException("label_initialization_failed_do_not_reuse");
        ValidateTemplate(html, _binding.WidthMm, _binding.HeightMm);
        token.ThrowIfCancellationRequested();
        if (_view.CoreWebView2 == null)
        {
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CpIPOS", "LabelLocalQA", "OfflineRenderer");
            try
            {
                await InitializeWithinAsync(
                    () => CoreWebView2Environment.CreateAsync(userDataFolder: profile),
                    env => _view.EnsureCoreWebView2Async(env),
                    TimeSpan.FromSeconds(20), token);
            }
            catch
            {
                _initializationFailed = true;
                throw;
            }
            // Only the successful bounded initialization path reaches settings,
            // navigation and printing. A late native completion cannot resume it.
            var core = _view.CoreWebView2;
            core.Settings.IsScriptEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.NavigationStarting += (_, e) => { if (e.Uri != "about:blank") e.Cancel = true; };
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, e) =>
            {
                if (e.Request.Uri != "about:blank")
                    e.Response = core.Environment.CreateWebResourceResponse(null, 403, "Blocked", "");
            };
        }
        var browser = _view.CoreWebView2!;
        var ready = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        EventHandler<CoreWebView2NavigationCompletedEventArgs> handler = (_, e) =>
        {
            if (e.IsSuccess) ready.TrySetResult(true);
            else ready.TrySetException(new InvalidOperationException("label_render_failed"));
        };
        browser.NavigationCompleted += handler;
        try
        {
            browser.NavigateToString(html.Replace("<meta charset=\"utf-8\">",
                "<meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">", StringComparison.Ordinal));
            await ready.Task.WaitAsync(TimeSpan.FromSeconds(15), token);
            return browser;
        }
        finally { browser.NavigationCompleted -= handler; }
    }

    // Both asynchronous initialization stages share one deadline on the STA.
    // This bounds awaits, not synchronous native calls or physical cancellation.
    internal static async Task InitializeWithinAsync<T>(Func<Task<T>> createEnvironment,
        Func<T, Task> ensureBrowser, TimeSpan deadline, CancellationToken token)
    {
        if (deadline <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(deadline));
        var clock = Stopwatch.StartNew();
        token.ThrowIfCancellationRequested();
        var environment = createEnvironment();
        await WaitInitializationAsync(environment, deadline - clock.Elapsed, token);
        token.ThrowIfCancellationRequested();
        if (clock.Elapsed >= deadline)
            throw new InvalidOperationException("label_initialization_timeout_do_not_reprint");
        var browser = ensureBrowser(await environment);
        await WaitInitializationAsync(browser, deadline - clock.Elapsed, token);
        token.ThrowIfCancellationRequested();
        if (clock.Elapsed >= deadline)
            throw new InvalidOperationException("label_initialization_timeout_do_not_reprint");
    }

    private static async Task WaitInitializationAsync(Task operation, TimeSpan remaining, CancellationToken token)
    {
        try
        {
            if (remaining <= TimeSpan.Zero) throw new TimeoutException();
            await operation.WaitAsync(remaining, token);
        }
        catch (Exception error) when (error is TimeoutException or OperationCanceledException)
        {
            // Observe eventual faults without awaiting or interacting with the
            // environment/browser again. The owning host disposes the renderer.
            _ = operation.ContinueWith(t => { _ = t.Exception; }, CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
                TaskScheduler.Default);
            throw new InvalidOperationException("label_initialization_unknown_do_not_reprint", error);
        }
    }

    // Strict structural gate, not a general-purpose sanitizer. The only allowed
    // source is the exact static label generator. No arbitrary HTML is accepted.
    internal static void ValidateTemplate(string html, double width, double height)
    {
        const string prefix = "<!doctype html><html><head><meta charset=\"utf-8\"><title>RW Barcode Labels</title><style>";
        const string middle = "</style></head><body><section class=\"sheet\">";
        const string suffix = "</section></body></html>";
        if (html.Length > 400000 || !html.StartsWith(prefix, StringComparison.Ordinal) ||
            !html.EndsWith(suffix, StringComparison.Ordinal)) throw new InvalidOperationException("label_template_invalid");
        int split = html.IndexOf(middle, StringComparison.Ordinal);
        if (split < prefix.Length) throw new InvalidOperationException("label_template_invalid");
        string css = html[prefix.Length..split];
        var m = Regex.Match(css, @"\A@page\{size:([0-9.]+)mm ([0-9.]+)mm;margin:0\}");
        if (!m.Success || !double.TryParse(m.Groups[1].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var w) ||
            !double.TryParse(m.Groups[2].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var h) ||
            w != width || h != height) throw new InvalidOperationException("label_media_mismatch");
        string ws = m.Groups[1].Value, hs = m.Groups[2].Value;
        string expected = "@page{size:" + ws + "mm " + hs + "mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:white;color:black;font-family:Arial,Tahoma,sans-serif}.sheet{position:relative;width:" + ws + "mm;height:" + hs + "mm;overflow:hidden;break-after:page;page-break-after:always}.sheet:last-child{break-after:auto;page-break-after:auto}.label{position:absolute;padding:1mm;text-align:center;overflow:hidden}.name,.sku,.price{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:4mm;height:4mm;font-size:3mm}.sku{font-family:monospace;font-size:2.6mm;line-height:3.5mm;height:3.5mm;letter-spacing:0}.price{font-weight:bold}@media print{.print-controls{display:none}}";
        if (css != expected) throw new InvalidOperationException("label_css_invalid");
        string body = html[(split + middle.Length)..^suffix.Length];
        using var reader = XmlReader.Create(new StringReader("<root>" + body + "</root>"),
            new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 500000 });
        var root = XElement.Load(reader);
        var labels = root.Elements().ToArray();
        if (labels.Length < 1 || labels.Length > 100) throw new InvalidOperationException("label_count_invalid");
        XNamespace svg = "http://www.w3.org/2000/svg";
        foreach (var label in labels)
        {
            if (label.Name != "div" || (string?)label.Attribute("class") != "label" || label.Attributes().Count() != 2 ||
                !Regex.IsMatch((string?)label.Attribute("style") ?? "", @"\Aleft:[0-9.eE+-]+mm;top:[0-9.eE+-]+mm;width:[0-9.eE+-]+mm;height:[0-9.eE+-]+mm\z"))
                throw new InvalidOperationException("label_geometry_invalid");
            var items = label.Elements().ToArray();
            if (items.Count(e => e.Name == svg + "svg") != 1 ||
                items.Count(e => e.Name == "div" && (string?)e.Attribute("class") == "sku") != 1)
                throw new InvalidOperationException("label_content_invalid");
            foreach (var item in items)
            {
                if (item.Name == "div")
                {
                    if (item.Attributes().Count() != 1 || !new[] {"name","sku","price"}.Contains((string?)item.Attribute("class")) || item.HasElements)
                        throw new InvalidOperationException("label_text_invalid");
                    continue;
                }
                if (item.Name != svg + "svg") throw new InvalidOperationException("label_svg_invalid");
                foreach (var a in item.Attributes())
                {
                    if (a.IsNamespaceDeclaration && a.Value == svg.NamespaceName) continue;
                    if (a.Name.Namespace != XNamespace.None) throw new InvalidOperationException("label_svg_attribute_invalid");
                    bool allowed = a.Name.LocalName switch {
                        "viewBox" => Regex.IsMatch(a.Value, @"\A0 0 [0-9]+ 1\z"),
                        "preserveAspectRatio" => a.Value == "none",
                        "shape-rendering" => a.Value == "crispEdges",
                        "style" => Regex.IsMatch(a.Value, @"\Adisplay:block;width:[0-9.]+mm;height:[0-9.]+mm;margin:0 auto\z"),
                        _ => false
                    };
                    if (!allowed) throw new InvalidOperationException("label_svg_attribute_invalid");
                }
                foreach (var e in item.Descendants())
                {
                    if (e.Name == svg + "g" && e.Attributes().Count() == 1 && (string?)e.Attribute("fill") == "black") continue;
                    if (e.Name != svg + "rect" || e.HasElements || e.Attributes().Any(a =>
                        a.Name.Namespace != XNamespace.None ||
                        (a.Name.LocalName == "fill" ? a.Value != "white" :
                        !new[] {"x","y","width","height"}.Contains(a.Name.LocalName) || !Regex.IsMatch(a.Value, @"\A[0-9]+\z"))))
                        throw new InvalidOperationException("label_svg_content_invalid");
                }
            }
        }
        // Real page count, effective DPI and physical geometry still require QA.
    }

    public void Dispose() { _host.Close(); _host.Dispose(); }
}
