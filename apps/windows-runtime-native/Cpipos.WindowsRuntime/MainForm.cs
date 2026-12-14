using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Drawing;
using System.Text.Json;
using System.Windows.Forms;

namespace Cpipos.WindowsRuntime;

internal sealed class MainForm : Form
{
    private const int WebViewInitTimeoutMs = 20000;

    private readonly RuntimeOptions _options;
    private readonly LocalPrintBridge _bridge;
    private readonly WebView2 _webView;
    private const string CameraPermissionOrigin = "https://pos.cuttingpointinnovation.com";
    private readonly ToolStripMenuItem _resetCameraPermission = new()
    {
        Text = "รีเซ็ตสิทธิ์กล้อง",
        ToolTipText = "Reset Camera Permission",
        Enabled = false
    };
    private bool _isFullscreen;
    private bool _initializing;
    private bool _coreWebView2Configured;
    private Panel? _initTimeoutPanel;
    private CoreWebView2Environment? _sharedWebEnvironment;
    private CustomerDisplayWindow? _customerDisplayWindow;
    private string? _customerDisplayMonitor;
    private bool _syncingCustomerDisplay;
    private readonly System.Windows.Forms.Timer _displaySyncTimer = new() { Interval = 2000 };

    public MainForm(RuntimeOptions options, LocalPrintBridge bridge)
    {
        _options = options;
        _bridge = bridge;

        Text = "CpIPOS";
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.White;
        KeyPreview = true;
        Width = 1280;
        Height = 800;
        MinimumSize = new Size(1024, 640);
        FormBorderStyle = FormBorderStyle.Sizable;
        WindowState = FormWindowState.Maximized;
        MaximizeBox = true;
        MinimizeBox = true;
        ControlBox = true;
        ShowIcon = true;
        ShowInTaskbar = true;

        TryLoadApplicationIcon();

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.White
        };

        Controls.Add(_webView);

        // Native control, not a web message: only a local operator can request reset.
        var cameraMenu = new MenuStrip { Dock = DockStyle.Top, ShowItemToolTips = true };
        cameraMenu.Items.Add(_resetCameraPermission);
        _resetCameraPermission.Click += async (_, _) => await ResetCameraPermissionAsync();
        MainMenuStrip = cameraMenu;
        Controls.Add(cameraMenu);
        cameraMenu.BringToFront();

        if (_options.Fullscreen)
        {
            EnterFullscreen();
        }

        Shown += async (_, _) => await InitializeWebViewAsync();
        KeyDown += HandleKeyDown;
        _displaySyncTimer.Tick += async (_, _) => await SyncCustomerDisplayAsync();
        FormClosed += (_, _) =>
        {
            _displaySyncTimer.Stop();
            _displaySyncTimer.Dispose();
            _customerDisplayWindow?.Close();
            _customerDisplayWindow = null;
        };
    }

    private void TryLoadApplicationIcon()
    {
        var candidatePaths = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "assets", "cpipos.ico"),
            Path.Combine(AppContext.BaseDirectory, "cpipos.ico"),
            Path.Combine(Application.StartupPath, "assets", "cpipos.ico"),
            Path.Combine(Application.StartupPath, "cpipos.ico")
        };

        foreach (var candidatePath in candidatePaths)
        {
            try
            {
                if (!File.Exists(candidatePath)) continue;
                using var loadedIcon = new Icon(candidatePath);
                Icon = (Icon)loadedIcon.Clone();
                return;
            }
            catch
            {
                // Try the next candidate path.
            }
        }

        try
        {
            var associatedIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (associatedIcon != null)
            {
                Icon = associatedIcon;
            }
        }
        catch
        {
            // Keep the default Windows icon when a custom icon is not embedded or bundled.
        }
    }

    private async Task InitializeWebViewAsync()
    {
        if (_initializing) return;
        _initializing = true;
        try
        {
            var userDataFolder = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CpIPOS",
                "WindowsRuntime",
                "WebView2Profile");
            Directory.CreateDirectory(userDataFolder);

            var environment = await WithTimeoutAsync(
                CoreWebView2Environment.CreateAsync(userDataFolder: userDataFolder),
                WebViewInitTimeoutMs);
            await WithTimeoutAsync(_webView.EnsureCoreWebView2Async(environment), WebViewInitTimeoutMs);

            HideInitTimeoutFallback();
            await ConfigureCoreWebView2AndNavigateAsync();
            _sharedWebEnvironment = environment;
            await SyncCustomerDisplayAsync();
            _displaySyncTimer.Start();
        }
        catch (TimeoutException)
        {
            ShowInitTimeoutFallback("หมดเวลารอ WebView2 เริ่มการทำงาน");
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                this,
                "CpIPOS เปิดระบบไม่สำเร็จ\n\n" + ex.Message + "\n\nกรุณาตรวจสอบ Microsoft Edge WebView2 Runtime และอินเทอร์เน็ตของเครื่อง",
                "CpIPOS",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
        finally
        {
            _initializing = false;
        }
    }

    private async Task ConfigureCoreWebView2AndNavigateAsync()
    {
        if (_coreWebView2Configured)
        {
            NavigateToApp();
            return;
        }
        _coreWebView2Configured = true;

        _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = _options.EnableDevTools;
        _webView.CoreWebView2.Settings.AreDevToolsEnabled = _options.EnableDevTools;
        _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
        _webView.CoreWebView2.Settings.IsZoomControlEnabled = true;

        _webView.CoreWebView2.WebMessageReceived += async (_, eventArgs) =>
        {
            var message = eventArgs.TryGetWebMessageAsString();
            if (message == "customer-display-rescan" && IsCashierOrigin(eventArgs.Source))
            {
                await SyncCustomerDisplayAsync();
                return;
            }
            if (string.Equals(message, "retry", StringComparison.OrdinalIgnoreCase))
            {
                NavigateToApp();
                return;
            }

            if (string.Equals(message, "close", StringComparison.OrdinalIgnoreCase))
            {
                Close();
            }
        };

        _webView.CoreWebView2.NavigationCompleted += (_, eventArgs) =>
        {
            if (!eventArgs.IsSuccess)
            {
                ShowOfflinePage(eventArgs.WebErrorStatus.ToString());
            }
        };

        await _webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(BuildRuntimeBootstrapScript());
        _resetCameraPermission.Enabled = true;
        NavigateToApp();
    }

    private async Task ResetCameraPermissionAsync()
    {
        var core = _webView.CoreWebView2;
        if (core == null || !_resetCameraPermission.Enabled) return;

        // Fixed production origin only. Never grant camera, alter other permissions,
        // clear browsing data, or accept a target supplied by web content.
        if (!Uri.TryCreate(core.Source, UriKind.Absolute, out var current) ||
            !string.Equals(current.GetLeftPart(UriPartial.Authority), CameraPermissionOrigin,
                StringComparison.OrdinalIgnoreCase))
        {
            MessageBox.Show(this, "กรุณาเปิดหน้าระบบ CpiPOS ก่อนรีเซ็ตสิทธิ์กล้อง",
                "CpIPOS", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        if (MessageBox.Show(this,
            "รีเซ็ตเฉพาะสิทธิ์กล้องของ CpiPOS เพื่อให้ระบบถามอนุญาตใหม่หรือไม่?\n\nข้อมูลเข้าสู่ระบบและการตั้งค่าเครื่องพิมพ์จะไม่ถูกลบ",
            "Reset Camera Permission", MessageBoxButtons.YesNo, MessageBoxIcon.Question,
            MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;

        _resetCameraPermission.Enabled = false;
        try
        {
            await core.Profile.SetPermissionStateAsync(CoreWebView2PermissionKind.Camera,
                CameraPermissionOrigin, CoreWebView2PermissionState.Default);
            MessageBox.Show(this,
                "รีเซ็ตสิทธิ์กล้องแล้ว กรุณากดสแกนบาร์โค้ดด้วยกล้องอีกครั้ง แล้วเลือกอนุญาต\n\nหากยังไม่ได้ ให้ตรวจสิทธิ์กล้องใน Windows",
                "CpIPOS", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch (Exception)
        {
            MessageBox.Show(this,
                "รีเซ็ตสิทธิ์กล้องไม่สำเร็จ กรุณาตรวจสอบหรืออัปเดต Microsoft Edge WebView2 Runtime แล้วลองอีกครั้ง",
                "CpIPOS", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            if (!IsDisposed) _resetCameraPermission.Enabled = true;
        }
    }

    private bool IsCashierOrigin(string? source)
    {
        return Uri.TryCreate(source, UriKind.Absolute, out var from) &&
            Uri.TryCreate(_options.AppUrl, UriKind.Absolute, out var app) &&
            string.Equals(from.GetLeftPart(UriPartial.Authority), app.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase);
    }

    private async Task PublishDisplayStatusAsync()
    {
        if (IsDisposed || _webView.CoreWebView2 == null || !IsCashierOrigin(_webView.Source?.ToString())) return;
        var cashierScreen = Screen.FromControl(this);
        var status = JsonSerializer.Serialize(new {
            count = Screen.AllScreens.Length,
            available = Screen.AllScreens.Any(screen => screen.DeviceName != cashierScreen.DeviceName),
            active = _customerDisplayWindow is { IsDisposed: false, Visible: true }
        });
        try { await _webView.CoreWebView2.ExecuteScriptAsync("window.CpIPOSDisplayStatus = " + status + ";"); }
        catch { /* WebView is navigating or closing; next scan retries. */ }
    }

    private async Task SyncCustomerDisplayAsync()
    {
        if (!_options.UseLegacyWebPos || _syncingCustomerDisplay || IsDisposed) return;
        var environment = _sharedWebEnvironment;
        if (environment == null) return;

        _syncingCustomerDisplay = true;
        try
        {
            // Mirrored desktop modes expose only one Screen. Never attempt
            // to open a second cashier surface on an unverified monitor.
            var cashierScreen = Screen.FromControl(this);
            var externalScreen = Screen.AllScreens.FirstOrDefault(screen => screen.DeviceName != cashierScreen.DeviceName);
            if (externalScreen == null)
            {
                _customerDisplayWindow?.Close();
                _customerDisplayWindow = null;
                _customerDisplayMonitor = null;
                return;
            }
            if (_customerDisplayWindow is { IsDisposed: false } &&
                _customerDisplayMonitor == externalScreen.DeviceName)
            {
                if (_customerDisplayWindow.Bounds != externalScreen.Bounds)
                    _customerDisplayWindow.Bounds = externalScreen.Bounds;
                return;
            }
            _customerDisplayWindow?.Close();
            _customerDisplayWindow = null;
            _customerDisplayMonitor = null;
            if (!Uri.TryCreate(_options.AppUrl, UriKind.Absolute, out var appUri))
                return;

            var window = new CustomerDisplayWindow(externalScreen);
            try
            {
                window.Show(this);
                await WithTimeoutAsync(window.StartAsync(environment, appUri), WebViewInitTimeoutMs);
                if (IsDisposed || window.IsDisposed)
                {
                    window.Close();
                    return;
                }
                _customerDisplayWindow = window;
                _customerDisplayMonitor = externalScreen.DeviceName;
                Activate(); // Restore cashier keyboard focus after opening the customer screen.
            }
            catch (Exception error)
            {
                window.Close();
                // A secondary monitor failure must not interrupt sales/payment.
                System.Diagnostics.Debug.WriteLine("Customer Display V2 unavailable: " + error.Message);
            }
        }
        finally { _syncingCustomerDisplay = false; await PublishDisplayStatusAsync(); }
    }

    private static async Task<T> WithTimeoutAsync<T>(Task<T> task, int timeoutMs)
    {
        var timeoutTask = Task.Delay(timeoutMs);
        var completed = await Task.WhenAny(task, timeoutTask);
        if (completed == timeoutTask)
        {
            ObserveLateFailure(task);
            throw new TimeoutException();
        }
        return await task;
    }

    private static async Task WithTimeoutAsync(Task task, int timeoutMs)
    {
        var timeoutTask = Task.Delay(timeoutMs);
        var completed = await Task.WhenAny(task, timeoutTask);
        if (completed == timeoutTask)
        {
            ObserveLateFailure(task);
            throw new TimeoutException();
        }
        await task;
    }

    private static void ObserveLateFailure(Task task)
    {
        _ = task.ContinueWith(
            t => _ = t.Exception,
            CancellationToken.None,
            TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
    }

    private void ShowInitTimeoutFallback(string reason)
    {
        if (_initTimeoutPanel != null)
        {
            _initTimeoutPanel.BringToFront();
            return;
        }

        var overlay = new Panel
        {
            Dock = DockStyle.Fill,
            BackColor = Color.FromArgb(241, 245, 249)
        };

        var card = new Panel
        {
            Size = new Size(520, 240),
            BackColor = Color.White,
            Anchor = AnchorStyles.None
        };
        void RecenterCard()
        {
            card.Location = new Point(
                Math.Max(0, (overlay.Width - card.Width) / 2),
                Math.Max(0, (overlay.Height - card.Height) / 2));
        }
        overlay.Resize += (_, _) => RecenterCard();

        var title = new Label
        {
            Text = "CpIPOS",
            Font = new Font("Tahoma", 18, FontStyle.Bold),
            AutoSize = true,
            Location = new Point(24, 20)
        };
        var message = new Label
        {
            Text = "เปิดระบบไม่สำเร็จ: " + reason +
                   "\n\nกรุณาตรวจสอบ Microsoft Edge WebView2 Runtime และอินเทอร์เน็ตของเครื่อง แล้วลองใหม่",
            Font = new Font("Tahoma", 10),
            Size = new Size(470, 90),
            Location = new Point(24, 60)
        };
        var retryButton = new Button
        {
            Text = "ลองใหม่",
            Size = new Size(120, 36),
            Location = new Point(24, 170)
        };
        retryButton.Click += async (_, _) => await InitializeWebViewAsync();
        var closeButton = new Button
        {
            Text = "ปิดโปรแกรม",
            Size = new Size(120, 36),
            Location = new Point(160, 170)
        };
        closeButton.Click += (_, _) => Close();

        card.Controls.Add(title);
        card.Controls.Add(message);
        card.Controls.Add(retryButton);
        card.Controls.Add(closeButton);
        overlay.Controls.Add(card);

        Controls.Add(overlay);
        RecenterCard();
        overlay.BringToFront();
        _initTimeoutPanel = overlay;
    }

    private void HideInitTimeoutFallback()
    {
        if (_initTimeoutPanel == null) return;
        Controls.Remove(_initTimeoutPanel);
        _initTimeoutPanel.Dispose();
        _initTimeoutPanel = null;
    }

    private string BuildRuntimeBootstrapScript()
    {
        var payload = new
        {
            runtime = "windows_native_webview2",
            identity_anchor = "store_code",
            store_code = _options.StoreCode,
            app_url = _options.AppUrl,
            native_app_version = "0.2.6",
            native_bridge_version = _bridge.Version,
            native_bridge_available = _bridge.IsRunning,
            bridge_health_url = _options.BridgeHealthUrl,
            bridge_printers_url = _options.BridgePrintersUrl,
            bridge_print_url = _options.BridgePrintUrl,
            bridge_token = _options.BridgeToken,
            bridge_token_header = "X-CpIPOS-Bridge-Token",
            windows_printer = _options.WindowsPrinter,
            windows_runtime_bootstrap_url = _options.WindowsRuntimeBootstrapUrl,
            windows_runtime_entitlements_url = _options.WindowsRuntimeEntitlementsUrl,
            windows_runtime_sync_status_url = _options.WindowsRuntimeSyncStatusUrl,
            windows_runtime_device_heartbeat_url = BuildAppEndpointUrl("/api/pos/device-heartbeat")
        };
        var json = JsonSerializer.Serialize(payload);
        var bootstrapScript = $@"
(function() {{
  try {{
    var payload = {json};
    window.CpIPOSWindowsRuntime = payload;
    window.localStorage.setItem('cpi_windows_runtime_enabled_v1', '1');
    window.localStorage.setItem('cpi_windows_runtime_identity_anchor_v1', 'store_code');
    if (payload.store_code) {{
      window.localStorage.setItem('cpi_windows_runtime_store_code_v1', payload.store_code);
    }} else {{
      window.localStorage.removeItem('cpi_windows_runtime_store_code_v1');
    }}
    window.localStorage.setItem('cpi_windows_runtime_bootstrap_url_v1', payload.windows_runtime_bootstrap_url);
    window.localStorage.setItem('cpi_windows_runtime_entitlements_url_v1', payload.windows_runtime_entitlements_url);
    window.localStorage.setItem('cpi_windows_runtime_sync_status_url_v1', payload.windows_runtime_sync_status_url);
    window.localStorage.setItem('cpi_windows_runtime_device_heartbeat_url_v1', payload.windows_runtime_device_heartbeat_url);
    window.localStorage.setItem('cpi_print_adapter_mode_v1', 'LOCAL_BRIDGE_WINDOWS');
    window.localStorage.setItem('cpi_local_bridge_print_url_v1', payload.bridge_print_url);
    window.localStorage.setItem('cpi_local_bridge_health_url_v1', payload.bridge_health_url);
    window.localStorage.setItem('cpi_local_bridge_printers_url_v1', payload.bridge_printers_url);
    window.sessionStorage.setItem('cpi_local_bridge_token_v1', payload.bridge_token);
    window.sessionStorage.setItem('cpi_local_bridge_token_header_v1', payload.bridge_token_header);
    window.localStorage.removeItem('cpi_windows_runtime_dev_full_access_v1');
  }} catch (error) {{
    console.warn('CpIPOS Windows Runtime bootstrap failed', error);
  }}
}})();";
        return bootstrapScript;
    }

    private string BuildAppEndpointUrl(string path)
    {
        if (!Uri.TryCreate(_options.AppUrl, UriKind.Absolute, out var appUri)) return path;
        return new Uri(appUri, path).ToString();
    }

    private void NavigateToApp()
    {
        if (_webView.CoreWebView2 == null) return;
        _webView.CoreWebView2.Navigate(_options.AppUrl);
    }

    private void ShowOfflinePage(string reason)
    {
        _webView.NavigateToString(OfflinePage.Build(reason));
    }

    private void HandleKeyDown(object? sender, KeyEventArgs eventArgs)
    {
        if (eventArgs.KeyCode == Keys.F11)
        {
            ToggleFullscreen();
            eventArgs.Handled = true;
            return;
        }

        if (eventArgs.KeyCode == Keys.Escape && _isFullscreen)
        {
            ExitFullscreen();
            eventArgs.Handled = true;
            return;
        }

        if (eventArgs.Control && eventArgs.KeyCode == Keys.R)
        {
            NavigateToApp();
            eventArgs.Handled = true;
            return;
        }

        if (eventArgs.Control && eventArgs.KeyCode == Keys.Q)
        {
            Close();
            eventArgs.Handled = true;
            return;
        }

        if (_options.EnableDevTools && eventArgs.Control && eventArgs.Shift && eventArgs.KeyCode == Keys.D)
        {
            _webView.CoreWebView2?.OpenDevToolsWindow();
            eventArgs.Handled = true;
        }
    }

    private void ToggleFullscreen()
    {
        if (_isFullscreen)
        {
            ExitFullscreen();
        }
        else
        {
            EnterFullscreen();
        }
    }

    private void EnterFullscreen()
    {
        FormBorderStyle = FormBorderStyle.None;
        WindowState = FormWindowState.Maximized;
        _isFullscreen = true;
    }

    private void ExitFullscreen()
    {
        FormBorderStyle = FormBorderStyle.Sizable;
        WindowState = FormWindowState.Maximized;
        MaximizeBox = true;
        MinimizeBox = true;
        ControlBox = true;
        _isFullscreen = false;
    }
}

internal static class OfflinePage
{
    public static string Build(string reason)
    {
        var safeReason = System.Net.WebUtility.HtmlEncode(reason);
        return $$"""
<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CpIPOS Offline</title>
  <style>
    body { margin:0; font-family: Tahoma, Arial, sans-serif; background:#f1f5f9; color:#0f172a; display:flex; min-height:100vh; align-items:center; justify-content:center; }
    .card { width:min(720px, calc(100vw - 48px)); background:white; border:1px solid #dbe4f0; border-radius:20px; padding:28px; box-shadow:0 20px 70px rgba(15,23,42,.12); }
    h1 { margin:0 0 12px; font-size:28px; }
    p { color:#475569; line-height:1.65; }
    code { display:block; background:#f8fafc; border:1px solid #dbe4f0; border-radius:12px; padding:12px; color:#334155; overflow:auto; }
    button { border:0; border-radius:12px; padding:12px 18px; font-weight:700; background:#0ea5e9; color:white; cursor:pointer; margin-right:8px; }
    button.secondary { background:#334155; }
    .muted { color:#64748b; font-size:13px; }
  </style>
</head>
<body>
  <main class="card">
    <h1>CpIPOS</h1>
    <p>ยังเชื่อมต่อระบบออนไลน์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่อีกครั้ง</p>
    <code>สถานะ: {{safeReason}}</code>
    <p>ระบบขาย offline เต็มรูปแบบยังเป็นเฟสถัดไป ต้องมี local database, order queue, payment queue และ sync engine ก่อนใช้งานจริง</p>
    <button onclick="chrome.webview.postMessage('retry')">ลองใหม่</button>
    <button class="secondary" onclick="chrome.webview.postMessage('close')">ปิดโปรแกรม</button>
    <p class="muted">ปุ่มลัด: F11 เต็มจอ, Esc ออกจากเต็มจอ, Ctrl+R โหลดใหม่, Ctrl+Q ปิดโปรแกรม</p>
  </main>
</body>
</html>
""";
    }
}
