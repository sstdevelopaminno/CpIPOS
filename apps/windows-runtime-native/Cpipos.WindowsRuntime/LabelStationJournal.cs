using System.Text;
using System.Text.Json;

namespace Cpipos.WindowsRuntime;

// Local-only station journal. No API key, HTML, claim token or customer data on disk.
// Exclusive station file plus write-through markers. An unresolved marker is never
// cleared on timeout, crash, lost ACK or an unknown outcome.
internal sealed class LabelStationJournal : IDisposable
{
    private readonly string _directory;
    private readonly FileStream _lock;
    private string Pending => Path.Combine(_directory, "unresolved.json");
    private string PendingJob => Path.Combine(_directory, "unresolved.job");

    internal LabelStationJournal(string directory)
    {
        _directory = Path.GetFullPath(directory);
        Directory.CreateDirectory(_directory);
        _lock = new FileStream(Path.Combine(_directory, "station.lock"),
            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    internal void AssertCanClaim()
    {
        if (File.Exists(Pending) || File.Exists(PendingJob)) throw new InvalidOperationException("label_station_review_required");
    }

    internal void BeginClaim()
    {
        AssertCanClaim();
        WriteNew(Pending, JsonSerializer.Serialize(new { state = "claim_started", utc = DateTimeOffset.UtcNow }));
    }

    internal void RecordAttempt(Guid jobId)
    {
        if (!File.Exists(Pending) || jobId == Guid.Empty)
            throw new InvalidOperationException("label_journal_invalid");
        // Retain each attempt even after a successful ACK: a repeated job ID is
        // never authorized to spool again, including across process restarts.
        WriteNew(Path.Combine(_directory, jobId.ToString("N") + ".attempt"),
            JsonSerializer.Serialize(new { jobId, utc = DateTimeOffset.UtcNow }));
        WriteNew(PendingJob, jobId.ToString("D"));
    }

    internal Guid? RecoverableJob()
    {
        if (!File.Exists(PendingJob)) return null;
        if (!Guid.TryParseExact(File.ReadAllText(PendingJob), "D", out var id) || id == Guid.Empty ||
            !File.Exists(Path.Combine(_directory, id.ToString("N") + ".attempt"))) return null;
        return id;
    }

    internal void CompleteConfirmedClaim()
    {
        if (!File.Exists(Pending) && RecoverableJob() == null) throw new InvalidOperationException("label_journal_invalid");
        // Retain the exact job identity until pending is removed. If interrupted,
        // the surviving job marker still blocks claims and supports ACK recovery.
        File.Delete(Pending);
        File.Delete(PendingJob);
    }

    private static void WriteNew(string path, string content)
    {
        using var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write,
            FileShare.None, 4096, FileOptions.WriteThrough);
        file.Write(Encoding.UTF8.GetBytes(content));
        file.Flush(flushToDisk: true);
    }

    public void Dispose() => _lock.Dispose();
}
