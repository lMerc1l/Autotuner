//go:build windows

// Autotuner for Windows: the web app from ../web in a window of its own.
// It uses the WebView2 runtime that comes with Windows 10 and 11, so the
// whole program is a single small .exe with nothing to install.
package main

import (
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"unsafe"

	"github.com/jchv/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	autotuner "github.com/lmerc1l/autotuner"
)

const (
	title = "Autotuner"
	// A fixed port keeps the saved settings: browsers store them per address.
	address  = "127.0.0.1:47411"
	edgePage = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"

	wmDestroy       = 0x0002
	wmMove          = 0x0003
	wmSize          = 0x0005
	wmSetFocus      = 0x0007
	wmGetMinMaxInfo = 0x0024
	wmDpiChanged    = 0x02E0
	wsOverlapped    = 0x00CF0000
	swShow          = 5
	swRestore       = 9
	mbIconError     = 0x10
	mbYesNo         = 0x04
	idYes           = 6

	dwmDarkTitleBar = 20
	dwmCaptionColor = 35
)

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")
	dwmapi   = windows.NewLazySystemDLL("dwmapi.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")

	registerClass   = user32.NewProc("RegisterClassExW")
	createWindow    = user32.NewProc("CreateWindowExW")
	defWindowProc   = user32.NewProc("DefWindowProcW")
	showWindow      = user32.NewProc("ShowWindow")
	setWindowPos    = user32.NewProc("SetWindowPos")
	findWindow      = user32.NewProc("FindWindowW")
	setForeground   = user32.NewProc("SetForegroundWindow")
	postQuit        = user32.NewProc("PostQuitMessage")
	getMessage      = user32.NewProc("GetMessageW")
	translate       = user32.NewProc("TranslateMessage")
	dispatch        = user32.NewProc("DispatchMessageW")
	loadIcon        = user32.NewProc("LoadIconW")
	loadCursor      = user32.NewProc("LoadCursorW")
	systemMetrics   = user32.NewProc("GetSystemMetrics")
	dpiForSystem    = user32.NewProc("GetDpiForSystem")
	solidBrush      = gdi32.NewProc("CreateSolidBrush")
	setWindowAttr   = dwmapi.NewProc("DwmSetWindowAttribute")
	getModuleHandle = kernel32.NewProc("GetModuleHandleW")
)

type wndClass struct {
	size, style                        uint32
	proc                               uintptr
	clsExtra, wndExtra                 int32
	instance, icon, cursor, background uintptr
	menu, name                         *uint16
	iconSmall                          uintptr
}

type point struct{ x, y int32 }

type message struct {
	hwnd           uintptr
	id             uint32
	wParam, lParam uintptr
	time           uint32
	at             point
	_              uint32
}

type minMaxInfo struct{ reserved, maxSize, maxPosition, minTrack, maxTrack point }

type rect struct{ left, top, right, bottom int32 }

var (
	view  *edge.Chromium
	ready bool
	scale = 1.0
)

func wide(s string) *uint16 { return windows.StringToUTF16Ptr(s) }

func ptr[T any](p *T) uintptr { return uintptr(unsafe.Pointer(p)) }

func windowProc(hwnd, msg, wParam, lParam uintptr) uintptr {
	switch msg {
	case wmDestroy:
		postQuit.Call(0)
		return 0
	case wmGetMinMaxInfo:
		info := *(**minMaxInfo)(unsafe.Pointer(&lParam))
		info.minTrack = point{int32(420 * scale), int32(620 * scale)}
		return 0
	case wmDpiChanged:
		// Moved to a screen with another zoom level: take the size Windows suggests.
		scale = float64(wParam&0xffff) / 96
		r := *(**rect)(unsafe.Pointer(&lParam))
		setWindowPos.Call(hwnd, 0, uintptr(r.left), uintptr(r.top), uintptr(r.right-r.left), uintptr(r.bottom-r.top), 0x14)
		return 0
	}
	if ready {
		switch msg {
		case wmSize:
			view.Resize()
		case wmMove:
			_ = view.NotifyParentWindowPositionChanged()
		case wmSetFocus:
			view.Focus()
		}
	}
	r, _, _ := defWindowProc.Call(hwnd, msg, wParam, lParam)
	return r
}

func openWindow(className *uint16) uintptr {
	if dpiForSystem.Find() == nil {
		dpi, _, _ := dpiForSystem.Call()
		scale = float64(dpi) / 96
	}
	instance, _, _ := getModuleHandle.Call(0)
	icon, _, _ := loadIcon.Call(instance, 1)
	cursor, _, _ := loadCursor.Call(0, 32512)
	background, _, _ := solidBrush.Call(0x3a3010) // #10303a, as BGR
	class := wndClass{
		proc:     windows.NewCallback(windowProc),
		instance: instance, icon: icon, iconSmall: icon, cursor: cursor, background: background,
		name: className,
	}
	class.size = uint32(unsafe.Sizeof(class))
	registerClass.Call(ptr(&class))

	screenW, _, _ := systemMetrics.Call(0)
	screenH, _, _ := systemMetrics.Call(1)
	w := min(int(1000*scale), int(screenW)*9/10)
	h := min(int(720*scale), int(screenH)*9/10)
	hwnd, _, _ := createWindow.Call(0, ptr(className), ptr(wide(title)), wsOverlapped,
		uintptr((int(screenW)-w)/2), uintptr((int(screenH)-h)/2), uintptr(w), uintptr(h), 0, 0, instance, 0)

	if setWindowAttr.Find() == nil { // the title bar matches the app where Windows allows it
		dark, colour := uint32(1), uint32(0x3a3010)
		setWindowAttr.Call(hwnd, dwmDarkTitleBar, ptr(&dark), 4)
		setWindowAttr.Call(hwnd, dwmCaptionColor, ptr(&colour), 4)
	}
	return hwnd
}

func fail(text string) {
	windows.MessageBox(0, wide(text), wide(title), mbIconError)
	os.Exit(1)
}

// hasWebView2 looks where Microsoft documents that the runtime registers itself.
func hasWebView2() bool {
	const client = `Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`
	for _, place := range []struct {
		root registry.Key
		path string
	}{
		{registry.LOCAL_MACHINE, `SOFTWARE\WOW6432Node\` + client},
		{registry.LOCAL_MACHINE, `SOFTWARE\` + client},
		{registry.CURRENT_USER, `Software\` + client},
	} {
		key, err := registry.OpenKey(place.root, place.path, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		version, _, err := key.GetStringValue("pv")
		key.Close()
		if err == nil && version != "" && version != "0.0.0.0" {
			return true
		}
	}
	return false
}

func requireWebView2() {
	if hasWebView2() {
		return
	}
	answer, _ := windows.MessageBox(0, wide("Autotuner needs the free Microsoft WebView2 runtime, which this PC doesn't have.\n\nOpen Microsoft's download now?"), wide(title), mbYesNo)
	if answer == idYes {
		_ = windows.ShellExecute(0, wide("open"), wide(edgePage), nil, nil, swShow)
	}
	os.Exit(1)
}

// serve hands the embedded app to the window. Only this PC can reach it.
func serve() string {
	web, err := fs.Sub(autotuner.Web, "web")
	if err != nil {
		fail(err.Error())
	}
	listener, err := net.Listen("tcp", address)
	if err != nil {
		if listener, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
			fail("Autotuner could not start: " + err.Error())
		}
	}
	files := http.FileServerFS(web)
	go http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store") // a newer .exe must not show an older page
		if filepath.Ext(r.URL.Path) == ".js" {
			w.Header().Set("Content-Type", "text/javascript") // some PCs have this wrong in the registry
		}
		files.ServeHTTP(w, r)
	}))
	return "http://" + listener.Addr().String() + "/?desktop"
}

func main() {
	runtime.LockOSThread() // windows belong to the thread that made them

	className := wide("AutotunerWindow")
	if open, _, _ := findWindow.Call(ptr(className), 0); open != 0 {
		showWindow.Call(open, swRestore)
		setForeground.Call(open)
		return
	}
	requireWebView2()

	// Lets the tuner start listening without a click first.
	os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
		"--autoplay-policy=no-user-gesture-required "+os.Getenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"))

	hwnd := openWindow(className)
	showWindow.Call(hwnd, swShow)

	view = edge.NewChromium()
	view.DataPath = filepath.Join(os.Getenv("LOCALAPPDATA"), title)
	// Allows the microphone. The library's per-kind SetPermission never matches (it misreads
	// the kind), and this window only ever shows our own page, which asks for nothing else.
	view.SetGlobalPermission(edge.CoreWebView2PermissionStateAllow)
	if !view.Embed(hwnd) {
		fail("Autotuner could not open its window. Restart your PC and try again.")
	}
	ready = true
	view.Resize()
	if settings, err := view.GetSettings(); err == nil {
		_ = settings.PutAreDefaultContextMenusEnabled(false)
		_ = settings.PutAreDevToolsEnabled(false)
		_ = settings.PutIsZoomControlEnabled(false)
		_ = settings.PutIsStatusBarEnabled(false)
	}
	view.Navigate(serve())
	view.Focus()

	var msg message
	for {
		r, _, _ := getMessage.Call(ptr(&msg), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		translate.Call(ptr(&msg))
		dispatch.Call(ptr(&msg))
	}
}
