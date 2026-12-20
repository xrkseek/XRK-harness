/**
 * Windows UI Automation Provider — AX snapshot + Invoke/ValuePattern input.
 * Delivery is "uia" (not cua-driver background SPI). Opt-in via Settings →
 * Plugins → Computer use (mode=uia), or CI `XRK_COMPUTER_USE=uia`.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildCaptureResult, DEFAULT_MAX_ELEMENTS } from "./format.js";
import { escapeSendKeys, mapKeysToSendKeys } from "./keys.js";
import {
  ComputerUseError,
  type ComputerUseActRequest,
  type ComputerUseActResult,
  type ComputerUseCaptureRequest,
  type ComputerUseElement,
  type ComputerUseFindRequest,
  type ComputerUseService,
  type ComputerUseWindow,
} from "./types.js";

function matchesFindFilter(
  el: ComputerUseElement,
  request: ComputerUseFindRequest,
): boolean {
  const role = request.role?.trim().toLowerCase() ?? "";
  const name = request.name?.trim() ?? "";
  const text = request.text?.trim() ?? "";
  if (role && el.role.toLowerCase() !== role) return false;
  const hay = `${el.name} ${el.role}`;
  if (name) {
    if (request.exact === true) {
      if (el.name.toLowerCase() !== name.toLowerCase()) return false;
    } else if (!el.name.toLowerCase().includes(name.toLowerCase())) {
      return false;
    }
  }
  if (text) {
    if (request.exact === true) {
      if (hay.toLowerCase() !== text.toLowerCase()) return false;
    } else if (!hay.toLowerCase().includes(text.toLowerCase())) {
      return false;
    }
  }
  return Boolean(role || name || text);
}

export type PowerShellRunner = (
  script: string,
  signal?: AbortSignal,
) => Promise<string>;

/** UIA calls block forever when the target app stops pumping messages. */
export const DEFAULT_POWERSHELL_TIMEOUT_MS = 25_000;

/**
 * Windows PowerShell 5.1 writes stdout in the OEM codepage (GBK on zh-CN), which
 * mangles every CJK `Name` when decoded as UTF-8. The prelude pins both streams
 * to UTF-8 so the JSON payload survives round-trip.
 */
const PS_PRELUDE = `
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
try { [Console]::ErrorEncoding = [System.Text.Encoding]::UTF8 } catch {}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
function XrkSafeInt {
  param([double]$Value)
  if ([double]::IsNaN($Value) -or [double]::IsInfinity($Value)) { return $null }
  if ($Value -lt [int]::MinValue -or $Value -gt [int]::MaxValue) { return $null }
  return [int][Math]::Round($Value, [System.MidpointRounding]::AwayFromZero)
}
function XrkTopWindows {
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Window)
  return [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
    [System.Windows.Automation.TreeScope]::Children, $cond)
}
function XrkProcName([int]$targetPid) {
  try { return (Get-Process -Id $targetPid -ErrorAction SilentlyContinue).ProcessName } catch { return '' }
}
function XrkMatch([string]$hay, [string]$needle) {
  if ([string]::IsNullOrWhiteSpace($needle)) { return $true }
  if ([string]::IsNullOrEmpty($hay)) { return $false }
  return ($hay.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
}
`;

/**
 * `powershell.exe` is resolvable only when the parent process inherited the
 * WindowsPowerShell directory on PATH. A GUI/service parent (Desktop host, a
 * vitest worker) often has a trimmed PATH and the spawn then dies with ENOENT,
 * which reads to the model as "computer use is broken". Windows PowerShell 5.1
 * is deliberate: the UIAutomation client assemblies ship with it, `pwsh` 7 has
 * them only if the optional module is installed.
 */
function powerShellExe(): string {
  const root =
    process.env["SystemRoot"] ?? process.env["WINDIR"] ?? "C:\\Windows";
  const fixed = join(
    root,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return existsSync(fixed) ? fixed : "powershell.exe";
}

async function defaultRunPowerShell(
  script: string,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_POWERSHELL_TIMEOUT_MS,
): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn(
      powerShellExe(),
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(
        new ComputerUseError(
          `UIA script timed out after ${timeoutMs}ms (target app may be busy or not pumping UIA messages)`,
          "COMPUTER_USE_BACKEND",
        ),
      );
    }, Math.max(1_000, timeoutMs));
    const onAbort = () => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new ComputerUseError("aborted", "COMPUTER_USE_BACKEND"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(
        new ComputerUseError(
          `powershell failed: ${err.message}`,
          "COMPUTER_USE_BACKEND",
        ),
      );
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (code !== 0) {
        const detail = (stderr.trim() || stdout.trim() || "no output").slice(-600);
        reject(
          new ComputerUseError(
            `powershell exit ${code}: ${detail}`,
            "COMPUTER_USE_BACKEND",
          ),
        );
        return;
      }
      resolve(stdout.trim());
    });
  });
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    const snippet = raw.trim().slice(0, 240) || "(empty stdout)";
    throw new ComputerUseError(
      `invalid ${label} JSON from UIA backend: ${snippet}`,
      "COMPUTER_USE_BACKEND",
    );
  }
}

/**
 * Embed a string as a PowerShell single-quoted literal. `JSON.stringify` emits
 * double quotes, where PowerShell expands `$` and a stray `'` breaks the script.
 */
function psStr(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export interface CaptureScriptOptions {
  readonly app?: string;
  readonly maxElements?: number;
  /** Keep elements whose BoundingRectangle is empty (offscreen / unrendered). */
  readonly includeOffscreen?: boolean;
  /** Capture a PNG of the target window (Hermes mode=vision|som). */
  readonly includeScreenshot?: boolean;
  /** Draw 1-based element indices onto the screenshot (mode=som). */
  readonly annotateSom?: boolean;
}

/**
 * Walk one top-level window (by app/title match, else the focused window) and
 * emit ControlType+Name elements as JSON.
 */
export function captureScript(options: CaptureScriptOptions = {}): string {
  const appLit = psStr(options.app?.trim() ?? "");
  const max = Math.max(1, Math.floor(options.maxElements ?? DEFAULT_MAX_ELEMENTS));
  const keepOffscreen = options.includeOffscreen ? "$true" : "$false";
  const includeShot = options.includeScreenshot ? "$true" : "$false";
  const annotateSom = options.annotateSom ? "$true" : "$false";
  return `${PS_PRELUDE}
$appFilter = ${appLit}
$max = ${max}
$keepOffscreen = ${keepOffscreen}
$includeScreenshot = ${includeShot}
$annotateSom = ${annotateSom}
$maxDepth = 60
# Cross-process UIA calls are expensive; bound the walk so a giant browser tree
# cannot outrun the PowerShell timeout.
$visitCap = [Math]::Max(300, $max * 12 + 200)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

$focusedWin = $null
try {
  $fe = [System.Windows.Automation.AutomationElement]::FocusedElement
  $cur = $fe
  while ($cur -and $cur.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) {
    $p = $walker.GetParent($cur)
    if (-not $p) { break }
    $cur = $p
  }
  if ($cur) { $focusedWin = $cur }
} catch {}

$all = XrkTopWindows
$win = $null
$byProc = $null
$byTitle = $null
$candidates = New-Object System.Collections.Generic.List[string]
foreach ($w in $all) {
  $t = ''
  try { $t = $w.Current.Name } catch {}
  $pn = XrkProcName $w.Current.ProcessId
  $cn = ''
  try { $cn = $w.Current.ClassName } catch {}
  if (-not [string]::IsNullOrWhiteSpace($t)) { $candidates.Add($t + ' [' + $pn + ']') }
  if ($appFilter -eq '') {
    if (-not $win -and $focusedWin -and $w.Current.NativeWindowHandle -eq $focusedWin.Current.NativeWindowHandle) {
      $win = $w
    } elseif (-not $win -and -not [string]::IsNullOrWhiteSpace($t)) {
      $win = $w
    }
    continue
  }
  # A process/class hit beats a title that merely mentions the app (a browser tab
  # titled "...QQ..." must not shadow the real QQ window).
  if (-not $byProc -and ((XrkMatch $pn $appFilter) -or (XrkMatch $cn $appFilter))) { $byProc = $w }
  if (-not $byTitle -and (XrkMatch $t $appFilter)) { $byTitle = $w }
}
if ($appFilter -ne '' -and -not $win) {
  if ($focusedWin) {
    $ft = ''
    try { $ft = $focusedWin.Current.Name } catch {}
    $fpn = XrkProcName $focusedWin.Current.ProcessId
    if ((XrkMatch $fpn $appFilter) -or (XrkMatch $ft $appFilter)) { $win = $focusedWin }
  }
  if (-not $win) { $win = $byProc }
  if (-not $win) { $win = $byTitle }
}
if (-not $win) {
  @{ error = 'app-not-found'; app = ''; windowTitle = ''; elements = @(); candidates = $candidates } | ConvertTo-Json -Depth 6 -Compress
  return
}

$title = ''
try { $title = $win.Current.Name } catch {}
$targetPid = $win.Current.ProcessId
$appLabel = XrkProcName $targetPid
if ([string]::IsNullOrWhiteSpace($appLabel)) { $appLabel = $title }

$elements = New-Object System.Collections.Generic.List[object]
$seen = New-Object System.Collections.Generic.HashSet[string]
$queue = New-Object System.Collections.Generic.Queue[object]
$queue.Enqueue(@{ el = $win; d = 0 })
$idx = 0
$visited = 0
$dropped = 0
$exhausted = $true
while ($queue.Count -gt 0 -and $idx -lt $max -and $visited -lt $visitCap) {
  $item = $queue.Dequeue()
  $el = $item.el
  $depth = $item.d
  $visited++
  $rid = ''
  try { $rid = ($el.GetRuntimeId() -join ',') } catch {}
  if ($rid -ne '' -and -not $seen.Add($rid)) { continue }
  $ct = ''
  try { $ct = $el.Current.ControlType.ProgrammaticName } catch {}
  $name = ''
  try { $name = $el.Current.Name } catch {}
  # Always expand (bounded by depth): gating expansion on $depth -gt 0 meant the
  # root window never yielded children and every capture came back empty.
  if ($depth -lt $maxDepth) {
    try {
      $child = $walker.GetFirstChild($el)
      $guard = 0
      while ($child -and $guard -lt 500 -and ($visited + $guard) -lt $visitCap) {
        $queue.Enqueue(@{ el = $child; d = ($depth + 1) })
        $guard++
        $child = $walker.GetNextSibling($child)
      }
    } catch { $dropped++ }
  }
  try {
    if ($el.Current.ProcessId -ne $targetPid) { continue }
    $role = ($ct -replace '^ControlType\\.','')
    if ($depth -eq 0) { continue }
    if (($role -eq 'Window' -or $role -eq 'Pane') -and [string]::IsNullOrWhiteSpace($name)) { continue }
    $r = $el.Current.BoundingRectangle
    $x = XrkSafeInt $r.X
    $y = XrkSafeInt $r.Y
    $wd = XrkSafeInt $r.Width
    $ht = XrkSafeInt $r.Height
    $offscreen = ($null -eq $x -or $null -eq $y -or $null -eq $wd -or $null -eq $ht -or $wd -le 0 -or $ht -le 0)
    if ($offscreen -and -not $keepOffscreen) { continue }
    if ([string]::IsNullOrWhiteSpace($name) -and [string]::IsNullOrWhiteSpace($role)) { continue }
    $idx++
    $display = $name
    if ([string]::IsNullOrWhiteSpace($display)) { $display = $ct }
    $elements.Add([pscustomobject]@{
      index = $idx
      role = $role
      name = $display
      x = $x; y = $y; width = $wd; height = $ht
      runtimeId = $rid
    })
  } catch { $dropped++ }
}
if ($queue.Count -gt 0 -and $visited -ge $visitCap) { $exhausted = $false }

$screenshotBase64 = ''
$screenshotError = ''
if ($includeScreenshot) {
  try {
    Add-Type -AssemblyName System.Drawing
    $br = $win.Current.BoundingRectangle
    $sx = XrkSafeInt $br.X
    $sy = XrkSafeInt $br.Y
    $sw = XrkSafeInt $br.Width
    $sh = XrkSafeInt $br.Height
    if ($null -eq $sx -or $null -eq $sy -or $null -eq $sw -or $null -eq $sh -or $sw -le 0 -or $sh -le 0) {
      $screenshotError = 'window has no on-screen bounds for screenshot'
    } else {
      $maxW = 1280; $maxH = 720
      $scale = [Math]::Min(1.0, [Math]::Min(($maxW / [double]$sw), ($maxH / [double]$sh)))
      $dw = [Math]::Max(1, [int][Math]::Round($sw * $scale))
      $dh = [Math]::Max(1, [int][Math]::Round($sh * $scale))
      $src = New-Object System.Drawing.Bitmap $sw, $sh
      $gs = [System.Drawing.Graphics]::FromImage($src)
      $gs.CopyFromScreen($sx, $sy, 0, 0, (New-Object System.Drawing.Size($sw, $sh)))
      $gs.Dispose()
      $bmp = $src
      if ($scale -lt 1.0) {
        $bmp = New-Object System.Drawing.Bitmap $dw, $dh
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.DrawImage($src, 0, 0, $dw, $dh)
        $g.Dispose()
        $src.Dispose()
      }
      if ($annotateSom) {
        $g2 = [System.Drawing.Graphics]::FromImage($bmp)
        $font = New-Object System.Drawing.Font 'Consolas', 10, ([System.Drawing.FontStyle]::Bold)
        $fill = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(220, 255, 220, 0))
        $ink = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::Black)
        foreach ($e in $elements) {
          if ($null -eq $e.x -or $null -eq $e.y) { continue }
          $lx = [int][Math]::Round(($e.x - $sx) * $scale)
          $ly = [int][Math]::Round(($e.y - $sy) * $scale)
          if ($lx -lt 0 -or $ly -lt 0 -or $lx -gt $dw -or $ly -gt $dh) { continue }
          $label = [string]$e.index
          $g2.FillRectangle($fill, $lx, $ly, 18, 14)
          $g2.DrawString($label, $font, $ink, $lx, $ly)
        }
        $g2.Dispose(); $font.Dispose(); $fill.Dispose(); $ink.Dispose()
      }
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $screenshotBase64 = [Convert]::ToBase64String($ms.ToArray())
      $ms.Dispose(); $bmp.Dispose()
    }
  } catch {
    $screenshotError = $_.Exception.Message
  }
}

@{
  app = $appLabel
  windowTitle = $title
  elements = $elements
  visited = $visited
  dropped = $dropped
  exhausted = $exhausted
  screenshotBase64 = $screenshotBase64
  screenshotError = $screenshotError
} | ConvertTo-Json -Depth 6 -Compress
`.trim();
}

/**
 * Re-resolve by runtime id; Invoke → Select.
 * Physical mouse (`SetCursorPos`) only when `$allowPhysical` is true (headed).
 */
function clickScript(runtimeId: string, allowPhysical: boolean): string {
  const idLit = psStr(runtimeId);
  const allow = allowPhysical ? "$true" : "$false";
  return `${PS_PRELUDE}
$ids = @((${idLit}) -split ',' | ForEach-Object { [int]$_ })
$el = [System.Windows.Automation.AutomationElement]::FromRuntimeId($ids)
if (-not $el) { throw 'element not found (window changed? capture again)' }
$inv = $null
if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
  $inv.Invoke()
  'clicked-invoke'
  return
}
$sel = $null
if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sel)) {
  $sel.Select()
  'clicked-select'
  return
}
$allowPhysical = ${allow}
if (-not $allowPhysical) {
  throw 'element is not invokable via UIA (no Invoke/Select). Pass headed=true to allow a physical mouse click that moves the real cursor, or use agent-desktop AX refs.'
}
$box = $el.Current.BoundingRectangle
if ($null -eq (XrkSafeInt $box.X) -or $null -eq (XrkSafeInt $box.Y)) {
  throw 'element is not invokable via UIA and has no on-screen bounds to click'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class XrkClick {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP = 0x0004;
}
"@
try { $el.SetFocus() } catch {}
Start-Sleep -Milliseconds 40
$r = $el.Current.BoundingRectangle
$x = XrkSafeInt ($r.X + $r.Width / 2)
$y = XrkSafeInt ($r.Y + $r.Height / 2)
[void][XrkClick]::SetCursorPos($x, $y)
[void][XrkClick]::mouse_event([XrkClick]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 30
[void][XrkClick]::mouse_event([XrkClick]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
'clicked-point'
`.trim();
}

/** Absolute screen-pixel click (Codex vision path when no AX element). */
function clickCoordinateScript(x: number, y: number): string {
  return `${PS_PRELUDE}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class XrkClickAt {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP = 0x0004;
}
"@
$x = ${Math.trunc(x)}
$y = ${Math.trunc(y)}
[void][XrkClickAt]::SetCursorPos($x, $y)
[void][XrkClickAt]::mouse_event([XrkClickAt]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 30
[void][XrkClickAt]::mouse_event([XrkClickAt]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
"clicked-coordinate:$x,$y"
`.trim();
}

/**
 * Bring a top-level window forward by process name and/or title substring.
 * Custom-drawn apps (WeChat) expose almost no AX children — focus still works.
 */
export function focusWindowScript(options: {
  readonly app?: string;
  readonly title?: string;
}): string {
  const appLit = psStr(options.app?.trim() ?? "");
  const titleLit = psStr(options.title?.trim() ?? "");
  return `${PS_PRELUDE}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class XrkFocusWin {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  public const int SW_RESTORE = 9;
}
"@
$appFilter = ${appLit}
$titleFilter = ${titleLit}
if ([string]::IsNullOrWhiteSpace($appFilter) -and [string]::IsNullOrWhiteSpace($titleFilter)) {
  throw 'focus_window needs app=… and/or text=… (window title)'
}
$wins = XrkTopWindows
$match = $null
$candidates = New-Object System.Collections.Generic.List[string]
foreach ($w in $wins) {
  $n = ''
  try { $n = $w.Current.Name } catch {}
  $proc = XrkProcName $w.Current.ProcessId
  if (-not [string]::IsNullOrWhiteSpace($n) -or -not [string]::IsNullOrWhiteSpace($proc)) {
    $candidates.Add(("$proc|$n").Trim('|'))
  }
  $appOk = [string]::IsNullOrWhiteSpace($appFilter) -or (XrkMatch $proc $appFilter) -or (XrkMatch $n $appFilter)
  $titleOk = [string]::IsNullOrWhiteSpace($titleFilter) -or (XrkMatch $n $titleFilter)
  if ($appOk -and $titleOk) { $match = $w; break }
}
if (-not $match) {
  $hint = ($candidates | Select-Object -First 8) -join '; '
  throw ("no window matches app=$appFilter title=$titleFilter" + $(if ($hint) { " — open: $hint" } else { '' }))
}
$hwnd = [IntPtr]$match.Current.NativeWindowHandle
if ($hwnd -eq [IntPtr]::Zero) { throw 'matched window has no HWND' }
if ([XrkFocusWin]::IsIconic($hwnd)) { [void][XrkFocusWin]::ShowWindow($hwnd, [XrkFocusWin]::SW_RESTORE) }
[void][XrkFocusWin]::SetForegroundWindow($hwnd)
try { $match.SetFocus() } catch {}
$outTitle = ''
try { $outTitle = $match.Current.Name } catch {}
$outApp = XrkProcName $match.Current.ProcessId
"focused:$outApp|$outTitle"
`.trim();
}

/** Monitor list for Models that call list_displays on the UIA path. */
function listDisplaysScript(): string {
  return `${PS_PRELUDE}
Add-Type -AssemblyName System.Windows.Forms
$list = New-Object System.Collections.Generic.List[object]
$i = 0
foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
  $b = $s.Bounds
  $list.Add([pscustomobject]@{
    index = $i
    primary = [bool]$s.Primary
    x = $b.X
    y = $b.Y
    width = $b.Width
    height = $b.Height
    device = $s.DeviceName
  })
  $i++
}
@{ displays = $list } | ConvertTo-Json -Depth 5 -Compress
`.trim();
}

/**
 * ValuePattern first, then clipboard paste (CJK-safe), then escaped SendKeys.
 * Raw SendKeys mangles `+^%~()` and drops non-ASCII, so the caller passes both
 * the literal text and a SendKeys-escaped copy.
 */
function typeScript(runtimeId: string, text: string): string {
  const idLit = psStr(runtimeId);
  const textLit = psStr(text);
  const keysLit = psStr(escapeSendKeys(text));
  return `${PS_PRELUDE}
Add-Type -AssemblyName System.Windows.Forms
$text = ${textLit}
$escaped = ${keysLit}
$ids = @((${idLit}) -split ',' | ForEach-Object { [int]$_ })
$el = [System.Windows.Automation.AutomationElement]::FromRuntimeId($ids)
if (-not $el) { throw 'element not found (window changed? capture again)' }
$val = $null
if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$val)) {
  try {
    if (-not $val.Current.IsReadOnly) {
      $val.SetValue($text)
      'typed-value'
      return
    }
  } catch {}
}
try { $el.SetFocus() } catch {}
Start-Sleep -Milliseconds 40
$pasted = $false
$old = $null
$clipReadable = $false
try { $old = Get-Clipboard -ErrorAction Stop; $clipReadable = $true } catch {
  try { $old = Get-Clipboard -Raw -ErrorAction Stop; $clipReadable = $true } catch {}
}
try {
  Set-Clipboard -Value $text
  [System.Windows.Forms.SendKeys]::SendWait('^v')
  Start-Sleep -Milliseconds 30
  $pasted = $true
} catch {}
if ($pasted -and $clipReadable) {
  try {
    if ($null -ne $old) { Set-Clipboard -Value ($old -join [Environment]::NewLine) } else { Set-Clipboard -Value '' }
  } catch {}
}
if ($pasted) { 'typed-paste' } else {
  [System.Windows.Forms.SendKeys]::SendWait($escaped)
  'typed-sendkeys'
}
`.trim();
}

function keyScript(keysSendWait: string, runtimeId?: string): string {
  const keysLit = psStr(keysSendWait);
  const focusBlock = runtimeId
    ? `
$ids = @((${psStr(runtimeId)}) -split ',' | ForEach-Object { [int]$_ })
$el = [System.Windows.Automation.AutomationElement]::FromRuntimeId($ids)
if (-not $el) { throw 'element not found (window changed? capture again)' }
try { $el.SetFocus() } catch {}
Start-Sleep -Milliseconds 40
`
    : "";
  return `${PS_PRELUDE}${focusBlock}Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait(${keysLit})
'keyed'
`.trim();
}

function scrollScript(options: {
  readonly runtimeId?: string;
  readonly direction: "up" | "down" | "left" | "right";
  readonly amount: number;
}): string {
  const amount = Math.max(1, Math.min(50, Math.floor(options.amount)));
  const dir = options.direction;
  const idLit = options.runtimeId ? psStr(options.runtimeId) : "''";
  return `${PS_PRELUDE}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$dir = ${psStr(dir)}
$amount = ${amount}
$runtimeId = ${idLit}
$el = $null
if ($runtimeId -ne '') {
  $ids = @(($runtimeId) -split ',' | ForEach-Object { [int]$_ })
  $el = [System.Windows.Automation.AutomationElement]::FromRuntimeId($ids)
  if (-not $el) { throw 'element not found (window changed? capture again)' }
}
if ($el) {
  $scroll = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$scroll)) {
    $horiz = [System.Windows.Automation.ScrollAmount]::NoAmount
    $vert = [System.Windows.Automation.ScrollAmount]::NoAmount
    $large = [System.Windows.Automation.ScrollAmount]::LargeIncrement
    $largeNeg = [System.Windows.Automation.ScrollAmount]::LargeDecrement
    $small = [System.Windows.Automation.ScrollAmount]::SmallIncrement
    $smallNeg = [System.Windows.Automation.ScrollAmount]::SmallDecrement
    for ($i = 0; $i -lt $amount; $i++) {
      if ($dir -eq 'down') { $vert = $large }
      elseif ($dir -eq 'up') { $vert = $largeNeg }
      elseif ($dir -eq 'right') { $horiz = $small }
      elseif ($dir -eq 'left') { $horiz = $smallNeg }
      $scroll.Scroll($horiz, $vert)
    }
    'scrolled-pattern'
    return
  }
  try { $el.SetFocus() } catch {}
  Start-Sleep -Milliseconds 40
  $r = $el.Current.BoundingRectangle
  $x = XrkSafeInt ($r.X + $r.Width / 2)
  $y = XrkSafeInt ($r.Y + $r.Height / 2)
  if ($null -ne $x -and $null -ne $y) {
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($x, $y)
  }
}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class XrkMouseWheel {
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
  public const uint MOUSEEVENTF_HWHEEL = 0x01000;
}
"@
$delta = 120 * $amount
if ($dir -eq 'down' -or $dir -eq 'right') { $delta = -$delta }
$flags = [XrkMouseWheel]::MOUSEEVENTF_WHEEL
if ($dir -eq 'left' -or $dir -eq 'right') { $flags = [XrkMouseWheel]::MOUSEEVENTF_HWHEEL }
[XrkMouseWheel]::mouse_event($flags, 0, 0, $delta, [UIntPtr]::Zero)
'scrolled-wheel'
`.trim();
}

/**
 * Wrap the list in an object and hand the `List` straight to ConvertTo-Json:
 * a bare piped array serializes as `{"value":[…],"Count":n}` (which reads back as
 * one window), and `@($list)` around a Generic List makes ConvertTo-Json throw
 * "Argument types do not match".
 */
function listWindowsScript(): string {
  return `${PS_PRELUDE}
$root = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window)
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
$list = New-Object System.Collections.Generic.List[object]
foreach ($w in $wins) {
  $n = ''
  try { $n = $w.Current.Name } catch {}
  $proc = XrkProcName $w.Current.ProcessId
  if ([string]::IsNullOrWhiteSpace($n) -and [string]::IsNullOrWhiteSpace($proc)) { continue }
  $list.Add([pscustomobject]@{ title = $n; pid = $w.Current.ProcessId; app = $proc })
}
@{ windows = $list } | ConvertTo-Json -Depth 5 -Compress
`.trim();
}

export interface WindowsUiAutomationOptions {
  readonly runPowerShell?: PowerShellRunner;
  /** Hard kill for one UIA script; guards against a wedged target app. */
  readonly timeoutMs?: number;
}

interface CaptureElementPayload {
  readonly index: number;
  readonly role: string;
  readonly name: string;
  readonly x?: number | null;
  readonly y?: number | null;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly runtimeId?: string;
}

interface CapturePayload {
  readonly error?: string;
  readonly app?: string;
  readonly windowTitle?: string;
  readonly elements?: ReadonlyArray<CaptureElementPayload>;
  readonly candidates?: ReadonlyArray<string>;
  readonly visited?: number;
  readonly dropped?: number;
  /** False when the visit budget ended with nodes still queued. */
  readonly exhausted?: boolean;
  readonly screenshotBase64?: string;
  readonly screenshotError?: string;
}

interface ListWindowsPayload {
  readonly windows?: ReadonlyArray<ComputerUseWindow>;
}

function finite(...values: ReadonlyArray<number | undefined | null>): boolean {
  return values.every((v) => typeof v === "number" && Number.isFinite(v));
}

/** PowerShell can emit `{}` or `{"value":…}` where an array was expected. */
function payloadList<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * Windows UI Automation Provider. Requires a desktop session; opt-in via Settings mode=uia.
 */
export function createWindowsUiAutomationProvider(
  options: WindowsUiAutomationOptions = {},
): ComputerUseService {
  const run =
    options.runPowerShell ??
    ((script, signal) =>
      defaultRunPowerShell(script, signal, options.timeoutMs));
  let tokens = new Map<number, string>();
  let lastElements: ComputerUseElement[] = [];
  let lastApp = "";
  let lastWindowTitle = "";

  async function runCapture(
    request: ComputerUseCaptureRequest | undefined,
    signal: AbortSignal | undefined,
    includeOffscreen: boolean,
  ): Promise<CapturePayload> {
    const max = request?.maxElements ?? DEFAULT_MAX_ELEMENTS;
    const mode = request?.mode ?? "ax";
    const wantShot = mode === "vision" || mode === "som";
    const raw = await run(
      captureScript({
        ...(request?.app !== undefined ? { app: request.app } : {}),
        maxElements: max,
        includeOffscreen,
        includeScreenshot: wantShot,
        annotateSom: mode === "som",
      }),
      signal,
    );
    return parseJson<CapturePayload>(raw, "capture");
  }

  return {
    providerId: "windows-uia",
    delivery: "uia",
    async capture(request?: ComputerUseCaptureRequest, signal?: AbortSignal) {
      let payload = await runCapture(request, signal, false);
      // Chromium / Electron builds its UIA tree lazily and many widgets report an
      // empty BoundingRectangle on the first pass — retry once keeping offscreen
      // nodes instead of handing the model a 0-element snapshot.
      if (!payload.error && payloadList<CaptureElementPayload>(payload.elements).length === 0) {
        const retry = await runCapture(request, signal, true);
        if (!retry.error) payload = retry;
      }
      if (payload.error === "app-not-found") {
        const wanted = String(request?.app ?? "").trim();
        const candidates = payloadList<string>(payload.candidates).slice(0, 8).join("; ");
        throw new ComputerUseError(
          `no window matches "${wanted}"${candidates ? ` — open windows: ${candidates}` : ""}`,
          "COMPUTER_USE_BAD_ARGS",
        );
      }
      tokens = new Map();
      const elements: ComputerUseElement[] = payloadList<CaptureElementPayload>(
        payload.elements,
      ).map((e) => {
        if (e.runtimeId) tokens.set(e.index, e.runtimeId);
        const hasBounds = finite(e.x, e.y, e.width, e.height);
        return {
          index: e.index,
          role: e.role || "unknown",
          name: e.name || "",
          ...(hasBounds
            ? {
                bounds: {
                  x: e.x as number,
                  y: e.y as number,
                  width: e.width as number,
                  height: e.height as number,
                },
              }
            : {}),
          ...(e.runtimeId
            ? { elementToken: `uia-${e.runtimeId}` }
            : {}),
        };
      });
      const mode = request?.mode ?? "ax";
      const wantShot = mode === "vision" || mode === "som";
      let screenshotPng: Uint8Array | undefined;
      const shotB64 = String(payload.screenshotBase64 ?? "").trim();
      if (wantShot && shotB64) {
        try {
          screenshotPng = Uint8Array.from(Buffer.from(shotB64, "base64"));
        } catch {
          screenshotPng = undefined;
        }
      }
      const notes: string[] = [
        "delivery=uia (UI Automation; not cua-driver background SPI)",
      ];
      if (wantShot) {
        if (screenshotPng && screenshotPng.byteLength > 0) {
          notes.push(
            mode === "som"
              ? "screenshot=png with SOM index labels"
              : "screenshot=png (vision)",
          );
        } else {
          const detail = String(payload.screenshotError ?? "").trim();
          notes.push(
            detail
              ? `screenshot unavailable: ${detail}`
              : "screenshot unavailable; AX elements only",
          );
        }
      }
      if (elements.length === 0) {
        notes.push(
          payload.exhausted === false
            ? "visit budget ran out before any matching node — raise maxElements (the window is large, not empty)"
            : "this window exposed no usable UIA elements (custom-drawn / accessibility-disabled) — " +
                "keyboard first (focus_window → press / clipboard_set); " +
                "Settings → Computer use → agent-desktop for custom-drawn apps",
        );
      } else if (elements.length <= 2) {
        notes.push(
          "AX tree looks hollow (≤2 nodes — custom-drawn / accessibility-light UIs): " +
            "keyboard first — focus_window → press / clipboard_set+ctrl+v → return; " +
            "headed=true coordinate click only with user consent after keyboard fails; " +
            "Settings → Computer use → agent-desktop for hollow apps",
        );
      } else if (payload.exhausted === false) {
        notes.push(`tree truncated at ${elements.length} of more nodes; raise maxElements for more`);
      }
      lastElements = elements;
      lastApp = payload.app ?? "";
      lastWindowTitle = payload.windowTitle ?? "";
      return buildCaptureResult({
        mode,
        app: payload.app ?? "",
        windowTitle: payload.windowTitle ?? "",
        elements,
        note: notes.join(" | "),
        ...(screenshotPng && screenshotPng.byteLength > 0
          ? { screenshotPng }
          : {}),
      });
    },
    async find(request: ComputerUseFindRequest, signal?: AbortSignal) {
      const role = request.role?.trim() ?? "";
      const name = request.name?.trim() ?? "";
      const text = request.text?.trim() ?? "";
      if (!role && !name && !text) {
        throw new ComputerUseError(
          "find needs role, name, and/or text",
          "COMPUTER_USE_BAD_ARGS",
        );
      }
      if (lastElements.length === 0 || request.app?.trim()) {
        await this.capture(
          {
            mode: "ax",
            ...(request.app?.trim() ? { app: request.app.trim() } : {}),
          },
          signal,
        );
      }
      let matched = lastElements.filter((el) =>
        matchesFindFilter(el, request),
      );
      if (request.first === true) matched = matched.slice(0, 1);
      const max =
        typeof request.limit === "number" &&
        Number.isFinite(request.limit) &&
        request.limit > 0
          ? Math.floor(request.limit)
          : 80;
      const nextTokens = new Map<number, string>();
      const elements = matched.slice(0, max).map((el, i) => {
        const index = i + 1;
        const runtimeId =
          tokens.get(el.index) ??
          (el.elementToken?.startsWith("uia-")
            ? el.elementToken.slice(4)
            : undefined);
        if (runtimeId) nextTokens.set(index, runtimeId);
        return {
          index,
          role: el.role,
          name: el.name,
          ...(el.bounds ? { bounds: el.bounds } : {}),
          ...(runtimeId ? { elementToken: `uia-${runtimeId}` } : {}),
        };
      });
      tokens = nextTokens;
      lastElements = elements;
      return buildCaptureResult({
        mode: "ax",
        app: lastApp,
        windowTitle: lastWindowTitle,
        elements,
        note: "delivery=uia find (filtered last capture; indices replaced)",
      });
    },
    async act(
      request: ComputerUseActRequest,
      signal?: AbortSignal,
    ): Promise<ComputerUseActResult> {
      if (request.action === "key") {
        const keysRaw = String(request.keys ?? "").trim();
        if (!keysRaw) {
          throw new ComputerUseError("keys is required", "COMPUTER_USE_BAD_ARGS");
        }
        let sendKeys: string;
        try {
          sendKeys = mapKeysToSendKeys(keysRaw);
        } catch (err) {
          throw new ComputerUseError(
            err instanceof Error ? err.message : String(err),
            "COMPUTER_USE_BAD_ARGS",
          );
        }
        const runtimeId =
          request.element !== undefined
            ? tokens.get(request.element)
            : undefined;
        if (request.element !== undefined && !runtimeId) {
          throw new ComputerUseError(
            `stale or unknown element [${request.element}] — capture again`,
            "COMPUTER_USE_STALE_ELEMENT",
          );
        }
        const out = await run(keyScript(sendKeys, runtimeId), signal);
        return {
          ok: true,
          action: "key",
          message: out || `pressed ${keysRaw}`,
          delivery: "uia",
        };
      }
      if (request.action === "scroll") {
        const direction = request.direction ?? "down";
        if (
          direction !== "up" &&
          direction !== "down" &&
          direction !== "left" &&
          direction !== "right"
        ) {
          throw new ComputerUseError(
            "direction must be up|down|left|right",
            "COMPUTER_USE_BAD_ARGS",
          );
        }
        const amount = request.amount ?? 3;
        const runtimeId =
          request.element !== undefined
            ? tokens.get(request.element)
            : undefined;
        if (request.element !== undefined && !runtimeId) {
          throw new ComputerUseError(
            `stale or unknown element [${request.element}] — capture again`,
            "COMPUTER_USE_STALE_ELEMENT",
          );
        }
        const out = await run(
          scrollScript({
            ...(runtimeId !== undefined ? { runtimeId } : {}),
            direction,
            amount,
          }),
          signal,
        );
        return {
          ok: true,
          action: "scroll",
          message: out || `scrolled ${direction}`,
          delivery: "uia",
        };
      }
      if (request.action === "clipboard_set") {
        const text = request.text ?? "";
        const out = await run(
          `${PS_PRELUDE}
Add-Type -AssemblyName System.Windows.Forms
Set-Clipboard -Value ${psStr(text)}
'clipboard-set'
`.trim(),
          signal,
        );
        return {
          ok: true,
          action: "clipboard_set",
          message: out || "clipboard-set",
          delivery: "uia",
        };
      }
      if (request.action === "clipboard_get") {
        const out = await run(
          `${PS_PRELUDE}
try { Get-Clipboard -Raw } catch { Get-Clipboard }
`.trim(),
          signal,
        );
        return {
          ok: true,
          action: "clipboard_get",
          message: out,
          delivery: "uia",
        };
      }
      if (request.action === "focus_window") {
        const appName = request.app?.trim() || lastApp;
        const title = request.text?.trim();
        if (!appName && !title) {
          throw new ComputerUseError(
            "focus_window needs app=… and/or text=… (window title)",
            "COMPUTER_USE_BAD_ARGS",
          );
        }
        const out = await run(
          focusWindowScript({
            ...(appName ? { app: appName } : {}),
            ...(title ? { title } : {}),
          }),
          signal,
        );
        if (appName) lastApp = appName;
        return {
          ok: true,
          action: "focus_window",
          message: out || `focused:${appName || title || ""}`,
          delivery: "uia",
        };
      }
      if (request.action === "status") {
        return {
          ok: true,
          action: "status",
          message: JSON.stringify({
            provider: "windows-uia",
            delivery: "uia",
            lastApp,
            lastWindowTitle,
            elementCount: lastElements.length,
          }),
          delivery: "uia",
        };
      }
      if (request.action === "list_displays") {
        const raw = await run(listDisplaysScript(), signal);
        const parsed = parseJson<{ displays?: unknown }>(raw, "displays");
        const displays = payloadList(parsed.displays);
        return {
          ok: true,
          action: "list_displays",
          message: JSON.stringify(displays),
          delivery: "uia",
        };
      }
      if (
        request.action === "click" &&
        request.coordinate !== undefined &&
        request.element === undefined
      ) {
        if (request.headed !== true) {
          throw new ComputerUseError(
            "coordinate click moves the real mouse. Pass headed=true only when the user accepts that, or click by element index (AX / Invoke).",
            "COMPUTER_USE_BAD_ARGS",
          );
        }
        const [x, y] = request.coordinate;
        const out = await run(clickCoordinateScript(x, y), signal);
        return {
          ok: true,
          action: "click",
          message: out || `clicked-coordinate:${x},${y}`,
          delivery: "uia",
        };
      }
      if (request.action === "type" && request.element === undefined) {
        // Hollow / no AX target — paste into whatever holds keyboard focus.
        const text = request.text ?? "";
        await run(
          `${PS_PRELUDE}
Add-Type -AssemblyName System.Windows.Forms
Set-Clipboard -Value ${psStr(text)}
'clipboard-set'
`.trim(),
          signal,
        );
        const out = await run(keyScript("^v", undefined), signal);
        return {
          ok: true,
          action: "type",
          message: out || "typed-focused-clipboard-paste",
          delivery: "uia",
        };
      }
      if (request.element === undefined) {
        throw new ComputerUseError(
          `action=${request.action} needs element index (or coordinate=[x,y] with headed=true). ` +
            "Window-level actions without an element: focus_window, status, list_displays, key, scroll, clipboard_*, type.",
          "COMPUTER_USE_BAD_ARGS",
        );
      }
      const runtimeId = tokens.get(request.element);
      if (!runtimeId) {
        throw new ComputerUseError(
          `stale or unknown element [${request.element}] — capture again (elements with no runtime id cannot be targeted)`,
          "COMPUTER_USE_STALE_ELEMENT",
        );
      }
      if (request.action === "click") {
        const out = await run(
          clickScript(runtimeId, request.headed === true),
          signal,
        );
        return {
          ok: true,
          action: "click",
          message: out || "clicked",
          delivery: "uia",
        };
      }
      if (request.action === "type") {
        const out = await run(typeScript(runtimeId, request.text ?? ""), signal);
        return {
          ok: true,
          action: "type",
          message: out || "typed",
          delivery: "uia",
        };
      }
      throw new ComputerUseError(
        `unsupported action=${request.action} on UIA element path (supported with element: click, type; without: focus_window, status, list_displays, key, scroll, clipboard_*)`,
        "COMPUTER_USE_BAD_ARGS",
      );
    },
    async listWindows(signal?: AbortSignal) {
      const raw = await run(listWindowsScript(), signal);
      const parsed = parseJson<ListWindowsPayload | ComputerUseWindow[]>(
        raw,
        "windows",
      );
      const list = Array.isArray(parsed)
        ? parsed
        : payloadList<ComputerUseWindow>(
            (parsed as ListWindowsPayload | undefined)?.windows,
          );
      return list.map((w) => ({
        title: String(w.title ?? ""),
        ...(w.pid !== undefined ? { pid: w.pid } : {}),
        ...(w.app ? { app: w.app } : {}),
      }));
    },
  };
}
