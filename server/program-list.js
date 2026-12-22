import { spawn } from 'node:child_process';

// Answers each input line with one line:
//   (empty)     the names of all running programs
//   p 12,34     name, path, start time and session of these processes
//   t           the programs using the most memory
//   v <path>    the version written in a program file
//   w <name>    yes or no: does this program have a visible window?
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object Text.UTF8Encoding $false
$systems = @{}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $answer = ''
  if ($line -match '^p ([0-9,]+)$') {
    $list = foreach ($id in $Matches[1].Split(',')) {
      $p = $null; $path = $null; $started = $null
      try { $p = [Diagnostics.Process]::GetProcessById([int]$id) } catch { continue }
      try { $path = $p.MainModule.FileName } catch {}
      try { $started = [string]$p.StartTime.ToUniversalTime().Ticks } catch {}
      @{ pid = $p.Id; name = $p.ProcessName; path = $path; started = $started; session = $p.SessionId }
    }
    $answer = ConvertTo-Json -Compress -InputObject @($list)
  } elseif ($line -eq 't') {
    $use = @{}
    foreach ($p in [Diagnostics.Process]::GetProcesses()) {
      if ($p.Id -le 4 -or $p.ProcessName -eq 'Memory Compression') { continue }
      if (-not $use.ContainsKey($p.ProcessName)) { $use[$p.ProcessName] = @{ name = $p.ProcessName; bytes = [long]0; count = 0 } }
      $use[$p.ProcessName].bytes += $p.WorkingSet64
      $use[$p.ProcessName].count++
    }
    $list = $use.Values | Sort-Object { -$_.bytes } | Select-Object -First 8
    foreach ($use in $list) {
      if (-not $systems.ContainsKey($use.name)) {
        $p = @([Diagnostics.Process]::GetProcessesByName($use.name))[0]; $path = $null
        try { $path = $p.MainModule.FileName } catch {}
        $systems[$use.name] = ($p -and $p.SessionId -eq 0) -or ($path -and $path.StartsWith($env:SystemRoot + '\\', 'OrdinalIgnoreCase'))
      }
      $use.system = $systems[$use.name]
    }
    $answer = ConvertTo-Json -Compress -InputObject @($list)
  } elseif ($line.StartsWith('v ')) {
    $answer = [string][Diagnostics.FileVersionInfo]::GetVersionInfo($line.Substring(2)).ProductVersion
  } elseif ($line.StartsWith('w ')) {
    $answer = 'no'
    foreach ($p in [Diagnostics.Process]::GetProcessesByName($line.Substring(2))) { if ($p.MainWindowHandle -ne 0) { $answer = 'yes' } }
  } else {
    $answer = ([Diagnostics.Process]::GetProcesses() | ForEach-Object { $_.ProcessName } | Sort-Object -Unique) -join '|'
  }
  [Console]::Out.WriteLine($answer)
}`;

/**
 * Answers questions about running programs through one helper that stays open. Asking it
 * takes about 20 ms, against more than a second for tasklist.exe. It ends by itself when
 * the panel does, because its input closes.
 */
export function createProgramList({ script = SCRIPT, timeoutMs = 5000, startMs = 25000 } = {}) {
  let helper = null;
  let queue = Promise.resolve();

  function open() {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    const opened = { child, text: '', answer: null, answered: false };
    const end = () => {
      if (helper === opened) helper = null;
      opened.answer?.(null);
    };
    child.once('error', end);
    child.once('exit', end);
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      opened.text += chunk;
      const newline = opened.text.indexOf('\n');
      if (newline < 0) return;
      const line = opened.text.slice(0, newline).trim();
      opened.text = opened.text.slice(newline + 1);
      opened.answered = true;
      opened.answer?.(line);
    });
    return opened;
  }

  async function send(question) {
    helper ??= open();
    const asked = helper;
    let timer;
    const line = await new Promise((resolve) => {
      asked.answer = resolve;
      timer = setTimeout(() => {
        asked.child.kill();
        // A new helper is needed: this one's late answer would be taken for the next one.
        if (helper === asked) helper = null;
        resolve(null);
      }, asked.answered ? timeoutMs : startMs); // PowerShell can take long to start on a busy PC
      asked.child.stdin.write(`${question}\n`);
    });
    clearTimeout(timer);
    asked.answer = null;
    return line;
  }

  /** One question at a time. Answers null if Windows did not reply. */
  function ask(question, read) {
    const result = queue.then(() => send(question)).then((line) => {
      if (line === null) return null;
      try { return read(line); } catch { return null; }
    });
    queue = result.catch(() => {});
    return result;
  }

  return {
    /** Lower-case names without ".exe". */
    names: () => ask('', (line) => new Set(line.toLowerCase().split('|'))),
    /** pid -> { name, path, started, session } */
    details: (pids) => (pids.length ? ask(`p ${pids.filter(Number.isInteger).join(',')}`, (line) => new Map(JSON.parse(line).map((p) => [p.pid, p]))) : Promise.resolve(new Map())),
    heaviest: () => ask('t', JSON.parse),
    fileVersion: (path) => ask(`v ${path.replace(/[\r\n]/g, '')}`, (line) => line || null),
    /** `name` is without ".exe". Answers null if Windows did not say. */
    hasWindow: (name) => ask(`w ${name.replace(/[\r\n]/g, '')}`, (line) => ({ yes: true, no: false })[line] ?? null),
    pid: () => helper?.child.pid,
    close() {
      helper?.child.kill();
      helper = null;
    },
  };
}
