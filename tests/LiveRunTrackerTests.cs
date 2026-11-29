using System;
using System.IO;
using System.Collections.Generic;
using System.Web.Script.Serialization;

internal static class LiveRunTrackerTests
{
    private sealed class Fixture
    {
        internal readonly LiveRunTracker Tracker = new LiveRunTracker(1000,1);
        internal readonly LiveRunContext Context = new LiveRunContext {account="account",build="build",version="1.3.2",petPool="1001"};
        internal readonly LiveGameFrame Frame = new LiveGameFrame {Connected=true,SessionId="session",StageKey=201409,StageClears=5,StageFails=2};
        internal long Milliseconds;
        internal DateTime Origin = new DateTime(2026,11,29,0,0,0,DateTimeKind.Utc);
        internal Fixture() { Step(0); }
        internal LiveRunRecord Step(long milliseconds = 250, long clears = 0, long fails = 0)
        {
            Milliseconds += milliseconds;
            if (Frame.StageClears.HasValue) Frame.StageClears += clears;
            if (Frame.StageFails.HasValue) Frame.StageFails += fails;
            return Tracker.Observe(Frame,Context,Milliseconds,Origin.AddMilliseconds(Milliseconds));
        }
        internal void FirstBoundary() { Equal(Step(250,1),null,"first boundary is partial"); }
    }

    private static void Equal<T>(T actual,T expected,string message)
    {
        if (!Object.Equals(actual,expected)) throw new Exception(message + ": " + actual + " != " + expected);
    }
    private static void Near(double actual,double expected,string message)
    {
        if (Math.Abs(actual-expected)>1e-8) throw new Exception(message + ": " + actual + " != " + expected);
    }
    private static void Check(bool condition,string message) { if (!condition) throw new Exception(message); }
    private static int count;
    private static void Test(string name,Action test)
    {
        test(); count++; Console.WriteLine("PASS " + name);
    }

    public static int Main()
    {
        try {
            Test("mid-run startup waits for two observed settlements",delegate {
                var f = new Fixture();
                f.FirstBoundary();
                for(int i=0;i<39;i++) Equal(f.Step(),null,"no settlement");
                var r=f.Step(250,1);
                Check(r!=null,"complete run"); Near(r.seconds,10,"cycle duration");
                Near(r.secondsMin,9.75,"lower bound"); Near(r.secondsMax,10.25,"upper bound");
                Near(r.uncertaintySeconds,.25,"two boundary errors");
                Equal(r.result,"success","outcome"); Equal(r.source,"live-boundary","source");
                Equal(r.startedAt,"2026-11-29T00:00:00.1250000Z","start midpoint");
                Equal(r.endedAt,"2026-11-29T00:00:10.1250000Z","end midpoint");
            });
            Test("failures are complete cycles and subsequent recovery stays in time",delegate {
                var f=new Fixture(); f.FirstBoundary();
                for(int i=0;i<7;i++) f.Step();
                var failed=f.Step(250,0,1);
                Equal(failed.result,"failure","failure result"); Near(failed.seconds,2,"failed cycle");
                for(int i=0;i<11;i++) f.Step();
                var recovered=f.Step(250,1);
                Equal(recovered.result,"success","recovery result"); Near(recovered.seconds,3,"recovery interval retained");
            });
            Test("jitter produces honest uncertainty bounds",delegate {
                var f=new Fixture(); f.FirstBoundary();
                f.Step(500); var r=f.Step(500,1);
                Near(r.seconds,.875,"midpoint duration"); Near(r.uncertaintySeconds,.375,"jitter uncertainty");
                Near(r.secondsMin,.5,"jitter minimum"); Near(r.secondsMax,1.25,"jitter maximum");
            });
            Test("memory-read duration is included in both event brackets",delegate {
                var f=new Fixture();
                LiveRunRecord result=null;
                for(int i=1;i<=6;i++) {
                    f.Frame.SamplingStartedTicks=i*250-20;
                    f.Frame.SamplingFinishedTicks=i*250;
                    result=f.Step(250,i==2 || i==6 ? 1 : 0);
                }
                Check(result!=null,"completed read-bracket cycle");
                Near(result.seconds,1,"cycle midpoint"); Near(result.uncertaintySeconds,.27,"read latency included");
                Near(result.secondsMin,.73,"conservative lower bound"); Near(result.secondsMax,1.27,"conservative upper bound");
            });
            Test("a settlement in a scene transition is committed only after the same scene returns",delegate {
                var f=new Fixture(); f.FirstBoundary();
                for(int i=0;i<7;i++) f.Step();
                f.Frame.StageVerified=false; f.Frame.Transition=true;
                Equal(f.Step(250,1),null,"provisional settlement");
                for(int i=0;i<11;i++) Equal(f.Step(),null,"not confirmed yet");
                f.Frame.StageVerified=true; f.Frame.Transition=false;
                var complete=f.Step(); Check(complete!=null,"same scene confirmed");
                Near(complete.seconds,2,"timestamp is the counter event, not late scene recovery");
                Near(complete.uncertaintySeconds,.25,"short poll precision retained");
                Equal(f.Step(),null,"commit once");
            });
            Test("the initial settlement may be observed during a verified scene transition",delegate {
                var f=new Fixture(); f.Frame.StageVerified=false; f.Frame.Transition=true;
                f.FirstBoundary();
                for(int i=0;i<11;i++) f.Step();
                f.Frame.StageVerified=true; f.Frame.Transition=false;
                Equal(f.Step(),null,"first boundary is still partial");
                Check(f.Step(250,1)!=null,"next complete cycle is retained");
            });
            Test("a provisional cycle is discarded after a stage session or configuration change",delegate {
                for(int scenario=0;scenario<3;scenario++) {
                    var f=new Fixture(); f.FirstBoundary(); f.Frame.StageVerified=false; f.Frame.Transition=true;
                    Equal(f.Step(250,1),null,"pending cycle");
                    if(scenario==0) f.Frame.StageKey=201408;
                    if(scenario==1) f.Frame.SessionId="new-session";
                    if(scenario==2) f.Context.build="changed";
                    f.Frame.StageVerified=true; f.Frame.Transition=false;
                    Equal(f.Step(),null,"unverified cycle dropped"); Equal(f.Tracker.HasBoundary,false,"new series");
                }
            });
            Test("a long unconfirmed scene cannot retain a provisional cycle",delegate {
                var f=new Fixture(); f.FirstBoundary(); f.Frame.StageVerified=false; f.Frame.Transition=true;
                Equal(f.Step(250,1),null,"pending cycle");
                for(int i=0;i<24;i++) Equal(f.Step(),null,"transition wait");
                f.Frame.StageVerified=true; f.Frame.Transition=false;
                Equal(f.Step(),null,"long transition dropped"); Equal(f.Tracker.HasBoundary,false,"needs fresh boundaries");
            });
            Test("polling interruption drops the partial cycle",delegate {
                var f=new Fixture(); f.FirstBoundary();
                Equal(f.Step(1250,1),null,"gap cannot complete a cycle");
                f.FirstBoundary(); Check(f.Step(250,1)!=null,"resumes after new complete interval");
            });
            Test("stage and process changes cannot join cycles",delegate {
                foreach(bool process in new [] {false,true}) {
                    var f=new Fixture(); f.FirstBoundary();
                    if(process) f.Frame.SessionId="new-session"; else f.Frame.StageKey=201408;
                    Equal(f.Step(250,1),null,"changed identity");
                    f.FirstBoundary(); Check(f.Step(250,1)!=null,"new series");
                }
            });
            Test("account build version and pet changes isolate samples",delegate {
                for(int field=0;field<4;field++) {
                    var f=new Fixture(); f.FirstBoundary();
                    if(field==0) f.Context.account="other";
                    if(field==1) f.Context.build="other";
                    if(field==2) f.Context.version="other";
                    if(field==3) f.Context.petPool="1001,1002";
                    Equal(f.Step(250,1),null,"configuration changed");
                    f.FirstBoundary(); Check(f.Step(250,1)!=null,"configuration stabilized");
                }
            });
            Test("counter rollback or multiple settlements invalidate the interval",delegate {
                for(int scenario=0;scenario<3;scenario++) {
                    var f=new Fixture(); f.FirstBoundary();
                    var r = scenario==0 ? f.Step(250,-1) : scenario==1 ? f.Step(250,2) : f.Step(250,1,1);
                    Equal(r,null,"ambiguous counters");
                    f.FirstBoundary(); Check(f.Step(250,1)!=null,"fresh complete interval");
                }
            });
            Test("missing counters and disconnection require new boundaries",delegate {
                for(int scenario=0;scenario<3;scenario++) {
                    var f=new Fixture(); f.FirstBoundary();
                    if(scenario==0) f.Frame.StageFails=null;
                    if(scenario==1) f.Frame.Connected=false;
                    if(scenario==2) f.Context.petPool=null;
                    Equal(f.Step(250,1),null,"invalid observation");
                    f.Frame.StageFails=2; f.Frame.Connected=true; f.Context.petPool="1001";
                    Equal(f.Step(),null,"baseline after interruption");
                    f.FirstBoundary(); Check(f.Step(250,1)!=null,"fresh complete interval");
                }
            });
            Test("clock reversal and large wall-clock jumps invalidate the interval",delegate {
                foreach(bool wall in new [] {false,true}) {
                    var f=new Fixture(); f.FirstBoundary();
                    if(wall) f.Origin=f.Origin.AddSeconds(30);
                    Equal(f.Step(wall?250:-100,1),null,"clock change");
                    f.FirstBoundary(); Check(f.Step(250,1)!=null,"fresh complete interval");
                }
            });
            Test("journal round-trips complete records without a byte-order mark",delegate {
                var f=new Fixture(); f.FirstBoundary();
                var r=f.Step(250,1);
                string path=Path.Combine(Path.GetTempPath(),"tbh-live-run-test-"+Guid.NewGuid().ToString("N")+".jsonl");
                try {
                    LiveRunJournal.Append(path,r); LiveRunJournal.Append(path,null);
                    string[] lines=File.ReadAllLines(path);
                    Equal(lines.Length,1,"one complete record");
                    Check(File.ReadAllBytes(path)[0]==(byte)'{',"no BOM");
                    var parsed=new JavaScriptSerializer().Deserialize<LiveRunRecord>(lines[0]);
                    Equal(parsed.id,r.id,"identity preserved"); Near(parsed.seconds,r.seconds,"duration preserved");
                    Equal(parsed.schema,1,"schema");
                } finally { if(File.Exists(path)) File.Delete(path); }
            });
            Console.WriteLine(count+" tests passed"); return 0;
        } catch(Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
