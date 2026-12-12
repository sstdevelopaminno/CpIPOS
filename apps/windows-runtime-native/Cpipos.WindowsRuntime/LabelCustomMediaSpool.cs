using System.Drawing.Printing;
using Microsoft.Web.WebView2.Core;

namespace Cpipos.WindowsRuntime;

/// <summary>Dedicated label-only custom media settings. Requires a separately enrolled
/// printer and a dedicated, offline WebView2 with a validated single sheet already rendered.
/// Not wired into receipt bridge or queue polling; no fallback and no automatic retry.</summary>
internal static class LabelCustomMediaSpool
{
    internal static void ValidateDriver(string enrolledPrinterName,
        double widthMm, double heightMm, int dpi)
    {
        if (string.IsNullOrWhiteSpace(enrolledPrinterName) ||
            !double.IsFinite(widthMm) || !double.IsFinite(heightMm) ||
            widthMm < 10 || widthMm > 500 || heightMm < 10 || heightMm > 500 ||
            (dpi != 203 && dpi != 300))
            throw new InvalidOperationException("label_media_invalid");
        if (!PrinterSettings.InstalledPrinters.Cast<string>()
            .Contains(enrolledPrinterName, StringComparer.OrdinalIgnoreCase))
            throw new InvalidOperationException("label_printer_unavailable");
        var driver = new PrinterSettings { PrinterName = enrolledPrinterName };
        if (!driver.IsValid) throw new InvalidOperationException("label_printer_unavailable");
        // Require the driver to expose the exact enrolled media (within driver rounding).
        // Do not change global driver defaults, rotate silently or substitute receipt paper.
        var media = driver.PaperSizes.Cast<PaperSize>().Any(p =>
            Math.Abs(p.Width * 0.254 - widthMm) <= 0.3 &&
            Math.Abs(p.Height * 0.254 - heightMm) <= 0.3);
        if (!media) throw new InvalidOperationException("label_media_not_in_driver");
        var resolutions = driver.PrinterResolutions.Cast<PrinterResolution>();
        if (!resolutions.Any(p => p.X == dpi && p.Y == dpi))
            throw new InvalidOperationException("label_dpi_not_in_driver");
        // WebView2 does not expose a DPI override. Fail closed unless the driver's
        // effective default resolution already matches the enrolled profile.
        var effective = driver.DefaultPageSettings.PrinterResolution;
        if (effective.X != dpi || effective.Y != dpi)
            throw new InvalidOperationException("label_driver_default_dpi_mismatch");
    }

    internal static CoreWebView2PrintSettings CreateSettings(
        CoreWebView2Environment environment, string enrolledPrinterName,
        double widthMm, double heightMm, int dpi)
    {
        ValidateDriver(enrolledPrinterName, widthMm, heightMm, dpi);
        var settings = environment.CreatePrintSettings();
        settings.PrinterName = enrolledPrinterName;
        settings.MediaSize = CoreWebView2PrintMediaSize.Custom;
        settings.PageWidth = widthMm / 25.4;
        settings.PageHeight = heightMm / 25.4;
        settings.ScaleFactor = 1;
        settings.ShouldPrintBackgrounds = true;
        settings.ShouldPrintHeaderAndFooter = false;
        settings.MarginTop = settings.MarginBottom = settings.MarginLeft = settings.MarginRight = 0;
        return settings;
    }

    // Caller owns STA, offline rendering, exact page validation, durable claim and exclusive device lock.
    // A successful return is spool acceptance only; timeout/exception must become manual review.
    internal static async Task SubmitRenderedSheetAsync(
        CoreWebView2 dedicatedBrowser, string enrolledPrinterName, double widthMm,
        double heightMm, int dpi, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var settings = CreateSettings(dedicatedBrowser.Environment, enrolledPrinterName, widthMm, heightMm, dpi);
        cancellationToken.ThrowIfCancellationRequested();
        // A deadline is not cancellation of the physical print. Never submit
        // again or promote a later driver completion to a positive ACK.
        await AwaitSpoolAsync(dedicatedBrowser.PrintAsync(settings),
            TimeSpan.FromSeconds(20), cancellationToken);
    }

    internal static async Task AwaitSpoolAsync(Task<CoreWebView2PrintStatus> submission,
        TimeSpan deadline, CancellationToken cancellationToken)
    {
        try
        {
            var status = await submission.WaitAsync(deadline, cancellationToken);
            if (status != CoreWebView2PrintStatus.Succeeded)
                throw new InvalidOperationException("label_spool_outcome_unknown");
        }
        catch (Exception error) when (error is TimeoutException or OperationCanceledException)
        {
            // Observe eventual faults without waiting, touching the browser,
            // acknowledging success, or restarting the operation.
            _ = submission.ContinueWith(t => { _ = t.Exception; },
                CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted |
                TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            throw new InvalidOperationException("label_spool_outcome_unknown_do_not_reprint", error);
        }
    }
}
