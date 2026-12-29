// Embedded Windows browser. The child HWND is owned by this STA thread.
// Only the parent process can send commands through the inherited pipes.
using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;

sealed class WebViewHost : Control {
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out RECT r);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint id);
    struct RECT { public int left,top,right,bottom; }

    public sealed class Command {
        public string action {get;set;}
        public string value {get;set;}
        public int id {get;set;}
    }
    readonly IntPtr owner;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)) {AutoFlush=true};
    CoreWebView2Controller controller;
    CoreWebView2 web;
    bool active,blocked,loading,stop,revealed,network,readable;
    ulong navigation;
    string requested="";
    static readonly Regex notice = new Regex(@"^(?:#\s*)?Unusual\s+Traffic\s+Detected\s*\(\s*Error\s+418\s*\)\s*$",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);

    WebViewHost(IntPtr hwnd) {owner=hwnd;}
    protected override CreateParams CreateParams {
        get {
            var cp=base.CreateParams;
            cp.Parent=owner;
            cp.Style=0x40000000|0x02000000|0x04000000; // WS_CHILD, clip siblings and children
            cp.Caption="Citeora WebView2";
            return cp;
        }
    }
    static bool Valid(string address) {
        Uri uri;
        return Uri.TryCreate(address,UriKind.Absolute,out uri) &&
            (uri.Scheme=="http"||uri.Scheme=="https") && uri.UserInfo.Length==0 && uri.Host.Length>0;
    }
    void Send(object data) {if(!stop)output.WriteLine(json.Serialize(data));}
    void LayoutPage() {
        if(controller==null||stop)return;
        RECT r;
        if(!GetClientRect(owner,out r)){Quit();return;}
        int y=(int)Math.Round(98.0*GetDpiForWindow(owner)/96);
        int w=r.right,h=Math.Max(0,r.bottom-y);
        bool show=active&&!blocked&&w>0&&h>0;
        SetWindowPos(Handle,IntPtr.Zero,0,y,w,h,0x0010u|(show?0x0040u:0x0080u));
        if(show) {
            controller.Bounds=new Rectangle(0,0,w,h);
            controller.NotifyParentWindowPositionChanged();
        }
        controller.IsVisible=show;
    }
    void UpdatePage() {
        if(stop||web==null)return;
        string url=(blocked||loading)&&Valid(requested)?requested:web.Source;
        Send(new {type="page",url=url,title=web.DocumentTitle,blocked=blocked,network=network,loading=loading,
            back=web.CanGoBack,forward=web.CanGoForward});
    }
    void SetBlocked(bool value){
        if(value==blocked)return;
        blocked=value;
        LayoutPage();
    }
    void Quit(){
        if(stop)return;
        stop=true;
        if(controller!=null)controller.Close();
        Application.ExitThread();
    }

    async void Initialize(string profile) {
        try {
            var environment=await CoreWebView2Environment.CreateAsync(null,profile);
            controller=await environment.CreateCoreWebView2ControllerAsync(Handle);
            controller.IsVisible=false;
            web=controller.CoreWebView2;
            web.Settings.AreHostObjectsAllowed=false;
            web.Settings.IsWebMessageEnabled=false;
            web.Settings.IsPasswordAutosaveEnabled=false;
            web.Settings.IsGeneralAutofillEnabled=false;
            web.Settings.AreDevToolsEnabled=false;
            web.Settings.AreDefaultContextMenusEnabled=false;
            web.Settings.AreBrowserAcceleratorKeysEnabled=false;
            web.Settings.IsStatusBarEnabled=true;
            controller.AllowExternalDrop=false;
            web.PermissionRequested+=(s,e)=>e.State=CoreWebView2PermissionState.Deny;
            web.DownloadStarting+=(s,e)=>e.Cancel=true;
            web.LaunchingExternalUriScheme+=(s,e)=>e.Cancel=true;
            web.NewWindowRequested+=(s,e)=>{
                e.Handled=true;
                if(e.IsUserInitiated&&Valid(e.Uri))web.Navigate(e.Uri);
            };
            web.NavigationStarting+=(s,e)=>{
                if(!Valid(e.Uri)){ e.Cancel=true;return; }
                if(!e.IsRedirected||navigation!=e.NavigationId)requested=e.Uri;
                navigation=e.NavigationId;
                loading=true;
                readable=false;
                network=false;
                revealed=false;
                SetBlocked(false);
                UpdatePage();
            };
            web.DocumentTitleChanged+=(s,e)=>{
                if(!loading&&!revealed&&notice.IsMatch(web.DocumentTitle))SetBlocked(true);
                UpdatePage();
            };
            web.HistoryChanged+=(s,e)=>UpdatePage();
            web.SourceChanged+=(s,e)=>UpdatePage();
            web.DOMContentLoaded+=(s,e)=>{if(e.NavigationId==navigation)readable=true;};
            web.NavigationCompleted+=Completed;
            web.ProcessFailed+=(s,e)=>{
                if(e.ProcessFailedKind==CoreWebView2ProcessFailedKind.BrowserProcessExited||
                    e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited)Quit();
            };
            Send(new {type="ready",version=environment.BrowserVersionString});
            await Task.Run((Action)ReadCommands);
        } catch(Exception e) {
            Send(new {type="failed",code=e.HResult});
            Quit();
        }
    }
    async void Completed(object sender,CoreWebView2NavigationCompletedEventArgs e) {
        if(stop||e.NavigationId!=navigation)return;
        loading=false;
        readable=e.IsSuccess;
        if(e.HttpStatusCode==418||notice.IsMatch(web.DocumentTitle))SetBlocked(true);
        else if(!e.IsSuccess&&e.HttpStatusCode<=0){
            // Do not show a stale document after a failed navigation.
            network=true;
            SetBlocked(true);
        }
        UpdatePage();
        if(blocked||revealed)return;
        ulong current=navigation;
        try{
            string result=await web.ExecuteScriptAsync(@"(() => {
              let first = document.querySelector('h1') || document.body?.firstChild;
              while(first && (first.nodeType===8 || (first.nodeType===3 && !first.data.trim()) ||
                    first.matches?.('script,style,link,meta,noscript,[hidden]'))) first=first.nextSibling;
              const text = first?.nodeType === 3 ? first.data : first?.innerText;
              return /^(?:#\s*)?Unusual\s+Traffic\s+Detected\s*\(\s*Error\s+418\s*\)\s*$/i.test(text?.trim().split(/\r?\n/,1)[0]||'')
            })()");
            if(!stop&&current==navigation&&!revealed&&result=="true"){SetBlocked(true);UpdatePage();}
        }catch{} // The document may already have been replaced.
    }

    async void Dispatch(string line) {
        if(stop)return;
        try{
            var cmd=json.Deserialize<Command>(line);
            switch(cmd.action) {
                case "open":
                    if(!Valid(cmd.value))return;
                    requested=cmd.value;
                    active=true;
                    web.Navigate(cmd.value);
                    LayoutPage();
                    break;
                case "hide":active=false;LayoutPage();break;
                case "show":active=true;LayoutPage();UpdatePage();break;
                case "resize":LayoutPage();break;
                case "original":revealed=true;SetBlocked(false);UpdatePage();break;
                case "back":if(web.CanGoBack)web.GoBack();break;
                case "forward":if(web.CanGoForward)web.GoForward();break;
                case "reload":
                    if(network&&Valid(requested))web.Navigate(requested);
                    else web.Reload();
                    break;
                case "text":
                    ulong before=navigation;
                    string value="";
                    if(!blocked&&readable){
                        var encoded=await web.ExecuteScriptAsync("String(window.getSelection()?.toString() || document.body?.innerText || '').slice(0,20000)");
                        if(!stop&&navigation==before&&encoded.Length<=130000)value=json.Deserialize<string>(encoded)??"";
                    }
                    Send(new {type="text",id=cmd.id,value=value});
                    break;
                case "close":Quit();break;
            }
        }catch{Quit();}
    }
    void ReadCommands(){
        try{
            using(var reader=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8)){
                string line;
                while((line=reader.ReadLine())!=null)BeginInvoke((Action<string>)Dispatch,line);
            }
        }catch{}
        try{BeginInvoke((Action)Quit);}catch{}
    }

    [STAThread]
    static void Main(string[] args) {
        long handle;
        uint expected,pid;
        if(args.Length!=3||!long.TryParse(args[0],out handle)||!uint.TryParse(args[1],out expected))return;
        var parent=new IntPtr(handle);
        if(GetWindowThreadProcessId(parent,out pid)==0||pid!=expected)return;
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        using(var host=new WebViewHost(parent)) {
            var hwnd=host.Handle;
            host.BeginInvoke((Action<string>)host.Initialize,args[2]);
            Application.Run();
        }
    }
}
