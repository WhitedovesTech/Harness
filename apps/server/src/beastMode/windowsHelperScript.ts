// @effect-diagnostics nodeBuiltinImport:off -- Node process and hashing APIs are required at this boundary.
import * as NodeCrypto from "node:crypto";

/**
 * One PowerShell script over user32 and System.Drawing, so Ocean ships no native module.
 * Requests and replies are JSON lines over standard input and output.
 */
const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class Pc {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, IntPtr processId);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr handle);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr handle, int command);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr handle);
  [DllImport("user32.dll")] static extern short VkKeyScan(char character);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

  public static void Init() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch (Exception) {}
    SetProcessDPIAware();
  }
  public static int ScreenX() { return GetSystemMetrics(76); }
  public static int ScreenY() { return GetSystemMetrics(77); }
  public static int ScreenWidth() { return GetSystemMetrics(78); }
  public static int ScreenHeight() { return GetSystemMetrics(79); }

  public static string Screenshot(int maxEdge, out int imageWidth, out int imageHeight) {
    int width = ScreenWidth();
    int height = ScreenHeight();
    using (Bitmap full = new Bitmap(width, height, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(full)) { g.CopyFromScreen(ScreenX(), ScreenY(), 0, 0, new Size(width, height)); }
      double scale = Math.Min(1.0, (double)maxEdge / Math.Max(width, height));
      imageWidth = Math.Max(1, (int)Math.Round(width * scale));
      imageHeight = Math.Max(1, (int)Math.Round(height * scale));
      using (Bitmap small = new Bitmap(imageWidth, imageHeight, PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(small)) {
          g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g.DrawImage(full, 0, 0, imageWidth, imageHeight);
        }
        using (MemoryStream stream = new MemoryStream()) {
          small.Save(stream, ImageFormat.Png);
          return Convert.ToBase64String(stream.ToArray());
        }
      }
    }
  }

  public static void Click(int x, int y, string button, bool dbl) {
    SetCursorPos(x, y);
    uint down = 0x2, up = 0x4;
    if (button == "right") { down = 0x8; up = 0x10; }
    if (button == "middle") { down = 0x20; up = 0x40; }
    int times = dbl ? 2 : 1;
    for (int i = 0; i < times; i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(40);
    }
  }

  public static void Scroll(bool move, int x, int y, int dx, int dy) {
    if (move) SetCursorPos(x, y);
    if (dy != 0) mouse_event(0x800, 0, 0, -dy * 120, UIntPtr.Zero);
    if (dx != 0) mouse_event(0x1000, 0, 0, dx * 120, UIntPtr.Zero);
  }

  public static void TypeText(string text) {
    List<INPUT> inputs = new List<INPUT>();
    foreach (char c in text) {
      if (c == '\r') continue;
      ushort scan = (ushort)c;
      ushort vk = 0;
      uint flags = 0x4;
      if (c == '\n') { vk = 0x0D; scan = 0; flags = 0; }
      INPUT down = new INPUT(); down.type = 1; down.u.ki.wVk = vk; down.u.ki.wScan = scan; down.u.ki.dwFlags = flags;
      INPUT up = down; up.u.ki.dwFlags = flags | 0x2;
      inputs.Add(down); inputs.Add(up);
    }
    for (int i = 0; i < inputs.Count; i += 64) {
      int n = Math.Min(64, inputs.Count - i);
      INPUT[] batch = inputs.GetRange(i, n).ToArray();
      SendInput((uint)n, batch, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(10);
    }
  }

  static byte VirtualKey(string name) {
    switch (name) {
      case "ctrl": return 0x11; case "shift": return 0x10; case "alt": return 0x12; case "win": return 0x5B;
      case "enter": return 0x0D; case "tab": return 0x09; case "escape": return 0x1B; case "space": return 0x20;
      case "backspace": return 0x08; case "delete": return 0x2E; case "insert": return 0x2D;
      case "up": return 0x26; case "down": return 0x28; case "left": return 0x25; case "right": return 0x27;
      case "home": return 0x24; case "end": return 0x23; case "pageup": return 0x21; case "pagedown": return 0x22;
    }
    if (name.Length >= 2 && name[0] == 'f') {
      int n;
      if (int.TryParse(name.Substring(1), out n) && n >= 1 && n <= 12) return (byte)(0x70 + n - 1);
    }
    if (name.Length == 1) {
      short scan = VkKeyScan(name[0]);
      if (scan != -1) return (byte)(scan & 0xFF);
    }
    throw new ArgumentException("Unknown key: " + name);
  }

  static uint KeyFlags(byte vk) {
    bool extended = (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B;
    return extended ? 0x1u : 0u;
  }

  public static void Chord(string[] names) {
    byte[] codes = new byte[names.Length];
    for (int i = 0; i < names.Length; i++) codes[i] = VirtualKey(names[i]);
    for (int i = 0; i < codes.Length; i++) keybd_event(codes[i], 0, KeyFlags(codes[i]), UIntPtr.Zero);
    for (int i = codes.Length - 1; i >= 0; i--) keybd_event(codes[i], 0, KeyFlags(codes[i]) | 0x2, UIntPtr.Zero);
  }

  public static long Foreground() { return GetForegroundWindow().ToInt64(); }

  public static bool Focus(long handle) {
    IntPtr h = new IntPtr(handle);
    if (IsIconic(h)) ShowWindow(h, 9);
    uint fg = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    uint self = GetCurrentThreadId();
    bool attached = fg != 0 && fg != self && AttachThreadInput(self, fg, true);
    try { BringWindowToTop(h); return SetForegroundWindow(h); }
    finally { if (attached) AttachThreadInput(self, fg, false); }
  }
}
`;

const SCRIPT_BODY = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Done($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 5)) }
function Fail($message) { [Console]::Out.WriteLine((@{ ok = $false; error = [string]$message } | ConvertTo-Json -Compress)) }
try {
  if (-not (Test-Path -LiteralPath $assembly)) {
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $source -OutputAssembly $assembly
  }
  Add-Type -Path $assembly
  [Pc]::Init()
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
while ($null -ne ($line = [Console]::In.ReadLine())) {
try {
  $request = $line | ConvertFrom-Json
  $op = $request.op
  $a = $request.args
  function Describe($p) { @{ id = [string]$p.MainWindowHandle.ToInt64(); app = $p.ProcessName; title = $p.MainWindowTitle } }
  function Visible() { Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } }
  switch ($op) {
    'screenshot' {
      $w = 0; $h = 0
      $png = [Pc]::Screenshot([int]$a.maxEdge, [ref]$w, [ref]$h)
      Done @{ ok = $true; png = $png; imageWidth = $w; imageHeight = $h; screenX = [Pc]::ScreenX(); screenY = [Pc]::ScreenY(); screenWidth = [Pc]::ScreenWidth(); screenHeight = [Pc]::ScreenHeight() }
    }
    'windows' { Done @{ ok = $true; windows = @(Visible | Select-Object -First 60 | ForEach-Object { Describe $_ }) } }
    'foreground' {
      $handle = [Pc]::Foreground()
      $match = Visible | Where-Object { $_.MainWindowHandle.ToInt64() -eq $handle } | Select-Object -First 1
      if ($match) { Done @{ ok = $true; window = (Describe $match) } } else { Done @{ ok = $true; window = $null } }
    }
    'focus' {
      $target = [string]$a.target
      $all = @(Visible)
      $hit = $all | Where-Object { $_.MainWindowHandle.ToInt64().ToString() -eq $target } | Select-Object -First 1
      if (-not $hit) { $hit = $all | Where-Object { $_.ProcessName -ieq $target } | Select-Object -First 1 }
      if (-not $hit) { $hit = $all | Where-Object { $_.MainWindowTitle.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1 }
      if (-not $hit) { Fail 'not_found'; break }
      [void][Pc]::Focus($hit.MainWindowHandle.ToInt64())
      Done @{ ok = $true; window = (Describe $hit) }
    }
    'click' { [Pc]::Click([int]$a.x, [int]$a.y, [string]$a.button, [bool]$a.double); Done @{ ok = $true } }
    'type' { [Pc]::TypeText([string]$a.text); Done @{ ok = $true } }
    'keys' { [Pc]::Chord([string[]]@($a.keys)); Done @{ ok = $true } }
    'scroll' {
      $move = ($null -ne $a.x -and $null -ne $a.y)
      $sx = 0; $sy = 0
      if ($move) { $sx = [int]$a.x; $sy = [int]$a.y }
      [Pc]::Scroll($move, $sx, $sy, [int]$a.dx, [int]$a.dy)
      Done @{ ok = $true }
    }
    'launch' { Start-Process -FilePath ([string]$a.app); Done @{ ok = $true } }
    default { Fail ('Unknown operation ' + $op) }
  }
} catch {
  Fail $_.Exception.Message
}
}
`;

const hash = NodeCrypto.createHash("sha256").update(CSHARP).digest("hex").slice(0, 12);
export const WINDOWS_HELPER_SCRIPT = `$source = @'${CSHARP}'@\n$assembly = Join-Path $PSScriptRoot 'pc-helper-${hash}.dll'\n${SCRIPT_BODY}`;
