// Windows Script Host passes the selected path as one Unicode argument.
var action = WScript.Arguments.Item(0);
var path = WScript.Arguments.Item(1);
var shell = new ActiveXObject("Shell.Application");
if (/^P:\\/i.test(path)) {
    try {
        var http = new ActiveXObject("WinHttp.WinHttpRequest.5.1");
        http.Open("POST", "http://127.0.0.1:14501/choose", false);
        http.SetRequestHeader("Content-Type", "application/x-www-form-urlencoded");
        http.Send("action=" + action + "&path=" + encodeURIComponent(path.slice(3).replace(/\\/g, "/")));
        if (http.Status === 204) WScript.Quit(0);
    } catch (error) {}
}
if (action === "locate") {
    shell.ShellExecute("explorer.exe", '/select,"' + path + '"', "", "open", 1);
} else {
    shell.ShellExecute(path, "", "", "open", 1);
}
