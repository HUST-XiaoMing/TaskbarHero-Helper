using System;
using System.Globalization;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

// One context is replaced as a whole when a fresh save changes the loadout.
internal sealed class LiveRunContext
{
    public string account { get; set; }
    public string build { get; set; }
    public string version { get; set; }
    public string petPool { get; set; }
}

internal sealed class LiveRunRecord
{
    public int schema { get; set; }
    public string id { get; set; }
    public string account { get; set; }
    public string build { get; set; }
    public string version { get; set; }
    public string petPool { get; set; }
    public string key { get; set; }
    public string startedAt { get; set; }
    public string endedAt { get; set; }
    public double seconds { get; set; }
    public double secondsMin { get; set; }
    public double secondsMax { get; set; }
    public double uncertaintySeconds { get; set; }
    public string result { get; set; }
    public string source { get; set; }
    public string session { get; set; }
}

// Measures a complete settlement-to-settlement cycle. A settlement event lies
// between two polls; retain that interval instead of claiming an exact timestamp.
// No game hooks or writes are required, and partial first/last runs are excluded.
internal sealed class LiveRunTracker
{
    private sealed class Observation
    {
        internal string Identity, Session;
        internal int Key;
        internal long Clears, Fails;
        internal double Seconds, StartSeconds;
        internal DateTime Utc, StartUtc;
        internal LiveRunContext Context;
        internal bool Verified;
    }

    private sealed class Boundary
    {
        internal Observation Before, After;
        internal double Midpoint { get { return (Before.StartSeconds + After.Seconds) / 2; } }
        internal double Width { get { return After.Seconds - Before.StartSeconds; } }
        internal DateTime UtcMidpoint { get { return Before.StartUtc.AddTicks((After.Utc.Ticks - Before.StartUtc.Ticks) / 2); } }
    }

    private readonly double ticksPerSecond, maxGapSeconds;
    private Observation previous, verified;
    private Boundary boundary;
    private LiveRunRecord pending;
    private const double MaxTransitionSeconds = 5;

    internal LiveRunTracker(double ticksPerSecond, double maxGapSeconds = 1)
    {
        if (!(ticksPerSecond > 0) || Double.IsInfinity(ticksPerSecond) ||
            !(maxGapSeconds > 0) || Double.IsInfinity(maxGapSeconds)) throw new ArgumentOutOfRangeException();
        this.ticksPerSecond = ticksPerSecond;
        this.maxGapSeconds = maxGapSeconds;
    }

    internal bool HasBoundary { get { return boundary != null; } }

    internal void Reset() { previous = null; verified = null; boundary = null; pending = null; }

    private void StartSeries(Observation current)
    {
        Reset();
        if (current.Verified) previous = verified = current;
    }

    internal LiveRunRecord Observe(LiveGameFrame frame, LiveRunContext context, long monotonicTicks, DateTime utcNow)
    {
        if (frame == null || !frame.Connected || frame.StageKey <= 0 || String.IsNullOrEmpty(frame.SessionId) ||
            !frame.StageClears.HasValue || !frame.StageFails.HasValue || frame.StageClears < 0 || frame.StageFails < 0 ||
            (!frame.StageVerified && !frame.Transition) ||
            context == null || String.IsNullOrEmpty(context.account) || String.IsNullOrEmpty(context.build) ||
            String.IsNullOrEmpty(context.version) || context.petPool == null || monotonicTicks < 0) {
            Reset(); return null;
        }
        long startTick = frame.SamplingStartedTicks ?? monotonicTicks;
        long finishTick = frame.SamplingFinishedTicks ?? monotonicTicks;
        if (startTick < 0 || finishTick < startTick || finishTick > monotonicTicks ||
            (finishTick-startTick) / ticksPerSecond > maxGapSeconds) { Reset(); return null; }
        DateTime utc = utcNow.ToUniversalTime();
        // Copy values so a caller mutating its context cannot re-label old cycles.
        var copy = new LiveRunContext {account=context.account, build=context.build, version=context.version, petPool=context.petPool};
        var current = new Observation {
            Identity=String.Join("|",new [] {copy.account,copy.build,copy.version,copy.petPool,frame.SessionId,
                frame.StageKey.ToString(CultureInfo.InvariantCulture)}),
            Session=frame.SessionId, Key=frame.StageKey, Clears=frame.StageClears.Value, Fails=frame.StageFails.Value,
            Seconds=finishTick / ticksPerSecond, StartSeconds=startTick / ticksPerSecond,
            Utc=utc.AddSeconds((finishTick-monotonicTicks) / ticksPerSecond),
            StartUtc=utc.AddSeconds((startTick-monotonicTicks) / ticksPerSecond), Context=copy,Verified=frame.StageVerified
        };
        var last = previous;
        previous = current;
        double gap = last == null ? 0 : current.Seconds - last.Seconds;
        if (last == null || last.Identity != current.Identity || gap <= 0 || gap > maxGapSeconds ||
            Math.Abs((current.Utc - last.Utc).TotalSeconds - gap) > 2 ||
            current.Clears < last.Clears || current.Fails < last.Fails) {
            StartSeries(current); return null;
        }
        // During the brief StageCache transition, independent counters remain
        // observable. No provisional result leaves this tracker until the scene
        // is confirmed again with the same session, key and configuration.
        if (!current.Verified && (verified == null || verified.Identity != current.Identity ||
            current.Seconds-verified.Seconds > MaxTransitionSeconds)) { Reset(); return null; }
        if (current.Verified) verified = current;
        long clears = current.Clears - last.Clears, fails = current.Fails - last.Fails;
        if (clears == 0 && fails == 0) {
            if (!current.Verified) return null;
            var confirmed = pending;
            pending = null;
            return confirmed;
        }
        // A missed or ambiguous settlement cannot be split into invented laps.
        if (clears > 1 || fails > 1 || clears + fails != 1 || pending != null) {
            StartSeries(current); return null;
        }
        var end = new Boundary {Before=last, After=current};
        var start = boundary;
        boundary = end;
        if (start == null) return null;
        double duration = end.Midpoint - start.Midpoint;
        if (!(duration > 0)) return null;
        var record = new LiveRunRecord {
            schema=1, id=current.Session + ":" + current.Key.ToString(CultureInfo.InvariantCulture) + ":" +
                current.Clears.ToString(CultureInfo.InvariantCulture) + ":" + current.Fails.ToString(CultureInfo.InvariantCulture),
            account=copy.account, build=copy.build, version=copy.version, petPool=copy.petPool,
            key=current.Key.ToString(CultureInfo.InvariantCulture),
            startedAt=start.UtcMidpoint.ToString("o",CultureInfo.InvariantCulture),
            endedAt=end.UtcMidpoint.ToString("o",CultureInfo.InvariantCulture),
            seconds=duration, secondsMin=Math.Max(0,end.Before.StartSeconds - start.After.Seconds),
            secondsMax=end.After.Seconds - start.Before.StartSeconds,
            uncertaintySeconds=(start.Width + end.Width) / 2,
            result=fails == 1 ? "failure" : "success", source="live-boundary", session=current.Session
        };
        if (current.Verified) return record;
        pending = record;
        return null;
    }
}

internal static class LiveRunJournal
{
    internal static void Append(string path, LiveRunRecord record)
    {
        if (record == null) return;
        string destination = Path.GetFullPath(path);
        Directory.CreateDirectory(Path.GetDirectoryName(destination));
        string line = new JavaScriptSerializer().Serialize(record) + Environment.NewLine;
        byte[] bytes = new UTF8Encoding(false).GetBytes(line);
        // One short append, closed immediately. Readers ignore any trailing partial
        // line if a crash interrupted the write; a failed append is surfaced by caller.
        using (var output = new FileStream(destination,FileMode.Append,FileAccess.Write,FileShare.Read)) {
            output.Write(bytes,0,bytes.Length);
            output.Flush();
        }
    }
}
