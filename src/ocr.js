// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - text inside pictures and scanned PDF pages, with what the computer already has:
// Tesseract when installed (Windows, macOS, Linux), else the OCR built into Windows 10/11.
// Everything read here is untrusted: fixed file names in a private temporary folder, child
// processes started with argument arrays (never a shell), a constant PowerShell script fed
// through environment variables, and hard limits on bytes, pixels, pages and time.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WecrawlError } from './errors.js';

export const OCR_LIMITS = Object.freeze({
  imageBytes: 30 * 1024 * 1024,
  pdfBytes: 100 * 1024 * 1024,
  pixels: 60e6,
  side: 30000,
  pages: 20,
  maxPages: 200,
  imageTimeout: 60000,
  pdfTimeout: 180000,
  maxTimeout: 600000,
  output: 32 * 1024 * 1024,
});

const WIN = process.platform === 'win32';
const INSTALL = process.platform === 'android'
  ? 'Install Tesseract: pkg install tesseract poppler.'
  : WIN
  ? 'Install Tesseract (winget install UB-Mannheim.TesseractOCR), or add a Windows OCR language (Settings > Time & language > Language).'
  : process.platform === 'darwin'
    ? 'Install Tesseract: brew install tesseract tesseract-lang (and brew install poppler for scanned PDF files).'
    : 'Install Tesseract with the package manager of your system. On Ubuntu or Debian: sudo apt install tesseract-ocr tesseract-ocr-fra tesseract-ocr-nld poppler-utils.';

// ---------------------------------------------------------------------------------------------
// Child processes
// ---------------------------------------------------------------------------------------------

function abortError() { return new WecrawlError('aborted', 'Reading the picture was cancelled.'); }
function timeoutError() { return new WecrawlError('timeout', 'Reading the text in the picture took too long; ask for fewer pages or a larger timeout.'); }

// Resolves { code, stdout, stderr, stopped } where stopped is 'timeout', 'abort', 'output' or ''.
// It only rejects when the program cannot be started.
function run(file, args, { timeout, signal, env } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { resolve({ code: null, stdout: '', stderr: '', stopped: 'abort' }); return; }
    let child;
    try {
      child = spawn(file, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: env || process.env });
    } catch (e) { reject(e); return; }
    const out = [];
    let size = 0;
    let err = '';
    let stopped = '';
    const stop = (why) => { if (!stopped) { stopped = why; child.kill('SIGKILL'); } };
    const timer = setTimeout(() => stop('timeout'), Math.max(1, timeout || OCR_LIMITS.imageTimeout));
    const onAbort = () => stop('abort');
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    child.stdout.on('data', (d) => { size += d.length; if (size > OCR_LIMITS.output) stop('output'); else out.push(d); });
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d.toString('utf8'); });
    child.on('error', (e) => { done(); reject(e); });
    child.on('close', (code) => { done(); resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: err, stopped }); });
  });
}

// ---------------------------------------------------------------------------------------------
// Finding the engines
// ---------------------------------------------------------------------------------------------

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

// PATH first, then the usual install folders. Relative PATH entries are ignored: a program must
// never be picked up from the current folder.
export function findProgram(name, env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const exe = win ? `${name}.exe` : name;
  const dirs = String(env.PATH || env.Path || '').split(win ? ';' : ':')
    .map((d) => d.replace(/^"|"$/g, '')).filter((d) => d && path.isAbsolute(d));
  if (win) {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]) {
      if (base) dirs.push(path.join(base, 'Tesseract-OCR'));
    }
    if (env.USERPROFILE) dirs.push(path.join(env.USERPROFILE, 'scoop', 'shims'));
    if (env.ProgramData) dirs.push(path.join(env.ProgramData, 'chocolatey', 'bin'));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', '/snap/bin');
  }
  for (const dir of dirs) {
    const file = path.join(dir, exe);
    if (isFile(file)) return file;
  }
  return null;
}

function powershellPath() {
  if (!WIN) return null;
  const file = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return isFile(file) ? file : null;
}

// One constant script. Everything variable arrives in WEOCR_* environment variables.
const PS_SCRIPT = `
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
function Say($o){[Console]::Out.WriteLine((ConvertTo-Json -InputObject $o -Compress -Depth 6))}
try{
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Globalization.Language,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
if($env:WEOCR_MODE -eq 'langs'){
 Say @{languages=@([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages|ForEach-Object{$_.LanguageTag})}
 exit 0
}
$ms=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1}
$asOp=@($ms|Where-Object{$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'})[0]
$asAct=@($ms|Where-Object{$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'})[0]
function Get-Op($o,[type]$t){$k=$asOp.MakeGenericMethod($t).Invoke($null,@($o));$k.Wait();$k.Result}
$engine=$null
if($env:WEOCR_MODE -ne 'render' -and $env:WEOCR_MODE -ne 'prepare'){
 $have=@([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages)
 if($env:WEOCR_LANG){
  $want=$have|Where-Object{$_.LanguageTag -eq $env:WEOCR_LANG -or $_.LanguageTag.Split('-')[0] -eq $env:WEOCR_LANG}|Select-Object -First 1
  if($want){$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($want)}
 }
 if(-not $engine){$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()}
 if(-not $engine -and $have.Count){$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($have[0])}
 if(-not $engine){Say @{error='no-language'};exit 3}
}
function Read-Bitmap($decoder,$frame,$index){
 $w=[double]$frame.PixelWidth;$h=[double]$frame.PixelHeight
 $max=[Windows.Media.Ocr.OcrEngine]::MaxImageDimension
 $scale=1.0
 if($source -eq $env:WEOCR_IN -and [Math]::Max($w,$h) -lt 1800){$scale=2.0}
 if([Math]::Max($w,$h)*$scale -gt $max){$scale=$max/[Math]::Max($w,$h)}
 $t=New-Object Windows.Graphics.Imaging.BitmapTransform
 $t.ScaledWidth=[uint32][Math]::Floor($w*$scale);$t.ScaledHeight=[uint32][Math]::Floor($h*$scale)
 $t.InterpolationMode=[Windows.Graphics.Imaging.BitmapInterpolationMode]::Cubic
 Get-Op ($frame.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,$t,[Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation,[Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
}
# Flattens transparency on white, turns the picture the way the camera held it, and enlarges small
# pictures: both engines read small print far better at twice or three times the size.
function Convert-Picture($source,$target){
 Add-Type -AssemblyName System.Drawing
 $img=[System.Drawing.Image]::FromFile($source)
 try{
  if(([double]$img.Width*[double]$img.Height) -gt [double]$env:WEOCR_PIXELS){Say @{error='too-large'};exit 3}
  if($img.PropertyIdList -contains 274){
   $turn=@{2='RotateNoneFlipX';3='Rotate180FlipNone';4='Rotate180FlipX';5='Rotate90FlipX';6='Rotate90FlipNone';7='Rotate270FlipX';8='Rotate270FlipNone'}[[int]$img.GetPropertyItem(274).Value[0]]
   if($turn){$img.RotateFlip($turn)}
  }
  $long=[Math]::Max($img.Width,$img.Height)
  $scale=1
  if($long -lt 2600){$scale=2}
  if($long -le 800){$scale=3}
  if([double]$img.Width*$img.Height*$scale*$scale -gt 30e6){$scale=1}
  $margin=20
  $bmp=New-Object System.Drawing.Bitmap ($img.Width*$scale+2*$margin),($img.Height*$scale+2*$margin),([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g=[System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode=[System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $wrap=New-Object System.Drawing.Imaging.ImageAttributes
  $wrap.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $box=New-Object System.Drawing.Rectangle $margin,$margin,($img.Width*$scale),($img.Height*$scale)
  $g.DrawImage($img,$box,0,0,$img.Width,$img.Height,[System.Drawing.GraphicsUnit]::Pixel,$wrap)
  $bmp.Save($target,[System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose();$bmp.Dispose()
 }finally{$img.Dispose()}
}
if($env:WEOCR_MODE -eq 'prepare'){
 Convert-Picture $env:WEOCR_IN $env:WEOCR_OUT
 Say @{prepared=1}
 exit 0
}
function Write-Page($number,$bitmap){
 $r=Get-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
 $lines=@(foreach($l in $r.Lines){,@(foreach($w in $l.Words){$b=$w.BoundingRect;,@($w.Text,[int]$b.X,[int]$b.Y,[int]$b.Width,[int]$b.Height)})})
 Say @{page=$number;lines=$lines;language=$engine.RecognizerLanguage.LanguageTag}
}
$source=$env:WEOCR_IN
if($env:WEOCR_MODE -eq 'image' -and $env:WEOCR_OUT){
 try{Convert-Picture $env:WEOCR_IN $env:WEOCR_OUT;$source=$env:WEOCR_OUT}catch{}
}
$raw=[IO.File]::OpenRead($source)
$stream=[System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($raw)
if($env:WEOCR_MODE -eq 'image'){
 $decoder=Get-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
 $count=[int]$decoder.FrameCount
 if($env:WEOCR_FRAMES -eq '1'){$count=1}
 Say @{total=$count}
 $n=[Math]::Min($count,[int]$env:WEOCR_MAX)
 for($i=0;$i -lt $n;$i++){
  $frame=Get-Op ($decoder.GetFrameAsync([uint32]$i)) ([Windows.Graphics.Imaging.BitmapFrame])
  if(([double]$frame.PixelWidth*[double]$frame.PixelHeight) -gt [double]$env:WEOCR_PIXELS){Say @{error='too-large'};exit 3}
  Write-Page ($i+1) (Read-Bitmap $decoder $frame $i)
 }
}else{
 $doc=Get-Op ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($stream)) ([Windows.Data.Pdf.PdfDocument])
 Say @{total=[int]$doc.PageCount}
 foreach($n in $env:WEOCR_PAGES.Split(',')){
  $i=[int]$n
  if($i -gt $doc.PageCount){continue}
  $page=$doc.GetPage([uint32]($i-1))
  $s=New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $o=New-Object Windows.Data.Pdf.PdfPageRenderOptions
  # 250 dots per inch: measured nearly as accurate as 300, and faster.
  $scale=250.0/96.0
  $long=[Math]::Max($page.Size.Width,$page.Size.Height)
  if($long*$scale -gt 3600){$scale=3600/$long}
  $o.DestinationWidth=[uint32][Math]::Max(1,$page.Size.Width*$scale)
  $o.DestinationHeight=[uint32][Math]::Max(1,$page.Size.Height*$scale)
  $t=$asAct.Invoke($null,@($page.RenderToStreamAsync($s,$o)));$t.Wait()
  if($env:WEOCR_MODE -eq 'render'){
   $s.Seek(0)
   $file=[IO.File]::Create((Join-Path $env:WEOCR_OUT ('page-'+$i+'.png')))
   [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($s).CopyTo($file)
   $file.Close()
   Say @{page=$i}
  }else{
   $d=Get-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])
   Write-Page $i (Get-Op ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]))
  }
  $s.Dispose();$page.Dispose()
 }
}
$raw.Close()
}catch{
 Say @{error='failed';detail=[string]$_.Exception.GetBaseException().Message}
 exit 2
}
`;

async function powershell(vars, { timeout, signal }) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('WEOCR_')) delete env[key];
  // A PSModulePath inherited from PowerShell 7 breaks Windows PowerShell 5.1.
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  Object.assign(env, vars);
  const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
  const res = await run(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout, signal, env });
  const records = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try { records.push(JSON.parse(line)); } catch { /* a line cut by the time limit */ }
  }
  return { ...res, records };
}

let cache = null;

async function detect() {
  const found = { tesseract: null, windows: null };
  const tess = findProgram('tesseract');
  if (tess) {
    try {
      const res = await run(tess, ['--list-langs'], { timeout: 15000 });
      const listed = `${res.stdout}\n${res.stderr}`.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[a-z]{3}(_[a-z]+)?$/i.test(l));
      const languages = listed.filter((l) => l !== 'osd');
      if (res.code === 0 && languages.length) found.tesseract = { path: tess, languages, osd: listed.includes('osd') };
    } catch { /* a broken install counts as absent */ }
  }
  if (powershellPath()) {
    try {
      const res = await powershell({ WEOCR_MODE: 'langs' }, { timeout: 30000 });
      const languages = [].concat(res.records.find((r) => r.languages)?.languages || []);
      if (languages.length) found.windows = { languages };
    } catch { /* PowerShell blocked */ }
  }
  return found;
}

function engines(refresh) {
  if (!cache || refresh) cache = detect();
  return cache;
}

/**
 * Which OCR engine this computer has.
 * @returns {Promise<{ available: boolean, engine: string|null, engines: string[], languages: string[], pdf: string, message: string }>}
 */
export async function ocrEngine({ refresh = false } = {}) {
  const found = await engines(refresh);
  const names = ['tesseract', 'windows'].filter((n) => found[n]);
  const engine = names[0] || null;
  const pdf = powershellPath() ? 'windows' : findProgram('pdftoppm') ? 'pdftoppm' : 'embedded-jpeg';
  return {
    available: !!engine,
    engine,
    engines: names,
    languages: engine ? found[engine].languages : [],
    pdf,
    message: engine
      ? `Text in pictures is read with ${engine === 'tesseract' ? 'Tesseract' : 'Windows OCR'}.`
      : `No OCR engine was found on this computer. ${INSTALL}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Input checks
// ---------------------------------------------------------------------------------------------

const TESS_CODES = { fr: 'fra', nl: 'nld', en: 'eng', de: 'deu', es: 'spa', it: 'ita', pt: 'por' };
const WIN_CODES = Object.fromEntries(Object.entries(TESS_CODES).map(([a, b]) => [b, a]));
const DEFAULT_LANGUAGES = ['eng', 'fra', 'nld'];

// Accepts "fr", "fr-BE", "fra", "fr+nl", ["fra","eng"]. Anything else is refused.
export function parseLanguages(language) {
  if (language === undefined || language === null || language === '' || language === 'auto') return [];
  const list = (Array.isArray(language) ? language : String(language).split(/[+,]/)).map((s) => String(s).trim());
  if (list.length > 6 || !list.every((s) => /^[A-Za-z]{2,3}([-_][A-Za-z]{2,8}){0,2}$/.test(s))) {
    throw new WecrawlError('invalid_input', 'The language must be a code such as "fr", "nl", "en" or "fr+nl".');
  }
  return list;
}

function tessLanguages(wanted, installed, warnings) {
  const pick = [];
  for (const item of wanted) {
    const lower = item.toLowerCase().replace(/-/g, '_');
    const base = lower.split('_')[0];
    const code = installed.find((c) => c.toLowerCase() === lower) || installed.find((c) => c === (TESS_CODES[base] || base));
    if (!code) warnings.push(`Tesseract has no data for the language "${item}" on this computer.`);
    else if (!pick.includes(code)) pick.push(code);
  }
  if (pick.length) return pick;
  const common = DEFAULT_LANGUAGES.filter((c) => installed.includes(c));
  return common.length ? common : [installed[0]];
}

function winLanguage(wanted, installed, warnings) {
  if (!wanted.length) return '';
  for (const item of wanted) {
    const base = item.toLowerCase().split(/[-_]/)[0];
    const short = WIN_CODES[base] || base;
    if (installed.some((tag) => tag.toLowerCase().split('-')[0] === short)) return short;
  }
  warnings.push(`Windows OCR has no language "${wanted.join('+')}" on this computer: another language was used, accents may be wrong.`);
  return '';
}

/** Kind and size of a picture, from its first bytes. Null when it is none of the supported formats. */
export function imageInfo(buf) {
  if (!buf || buf.length < 24) return null;
  const ascii = (a, b) => buf.toString('latin1', a, b);
  const info = (type, ext, width, height, frames = 1) => ({ type, ext, width, height, frames });
  if (buf.readUInt32BE(0) === 0x89504e47) return info('png', 'png', buf.readUInt32BE(16), buf.readUInt32BE(20));
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let p = 2;
    while (p + 9 < buf.length) {
      if (buf[p] !== 0xff) { p++; continue; }
      const marker = buf[p + 1];
      if (marker === 0xff) { p++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return info('jpeg', 'jpg', buf.readUInt16BE(p + 7), buf.readUInt16BE(p + 5));
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { p += 2; continue; }
      p += 2 + buf.readUInt16BE(p + 2);
    }
    return null;
  }
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return info('gif', 'gif', buf.readUInt16LE(6), buf.readUInt16LE(8));
  if (ascii(0, 2) === 'BM' && buf.length >= 26) {
    if (buf.readUInt32LE(14) === 12) return info('bmp', 'bmp', buf.readUInt16LE(18), buf.readUInt16LE(20));
    return info('bmp', 'bmp', Math.abs(buf.readInt32LE(18)), Math.abs(buf.readInt32LE(22)));
  }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP' && buf.length >= 30) {
    const kind = ascii(12, 16);
    if (kind === 'VP8 ') return info('webp', 'webp', buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
    if (kind === 'VP8L') {
      const v = buf.readUInt32LE(21);
      return info('webp', 'webp', (v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1);
    }
    if (kind === 'VP8X') return info('webp', 'webp', buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1);
    return null;
  }
  if (ascii(0, 4) === 'II*\0' || ascii(0, 4) === 'MM\0*') {
    const le = buf[0] === 0x49;
    const u16 = (p) => (le ? buf.readUInt16LE(p) : buf.readUInt16BE(p));
    const u32 = (p) => (le ? buf.readUInt32LE(p) : buf.readUInt32BE(p));
    let off = u32(4);
    let frames = 0;
    let width = 0;
    let height = 0;
    const seen = new Set();
    while (off >= 8 && off + 2 <= buf.length && !seen.has(off) && frames < 1000) {
      seen.add(off);
      const n = u16(off);
      if (off + 2 + n * 12 + 4 > buf.length) break;
      let w = 0;
      let h = 0;
      for (let i = 0; i < n; i++) {
        const p = off + 2 + i * 12;
        const value = u16(p + 2) === 3 ? u16(p + 8) : u32(p + 8);
        if (u16(p) === 256) w = value;
        if (u16(p) === 257) h = value;
      }
      if (w * h > width * height) { width = w; height = h; }
      frames++;
      off = u32(off + 2 + n * 12);
    }
    return frames ? info('tiff', 'tif', width, height, frames) : null;
  }
  return null;
}

async function load(input, max) {
  const tooLarge = () => new WecrawlError('too_large', `This file is larger than ${Math.round(max / 1048576)} MB, the limit for reading text in pictures.`);
  if (typeof input !== 'string') {
    if (!(input instanceof Uint8Array)) throw new WecrawlError('invalid_input', 'Give a Buffer or a file path.');
    if (input.length > max) throw tooLarge();
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  let handle;
  try {
    handle = await fs.promises.open(input, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) throw new WecrawlError('invalid_input', 'This path is not a file.');
    if (stat.size > max) throw tooLarge();
    const buf = Buffer.alloc(stat.size);
    let got = 0;
    while (got < buf.length) {
      const { bytesRead } = await handle.read(buf, got, buf.length - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    return buf.subarray(0, got);
  } catch (e) {
    if (e instanceof WecrawlError) throw e;
    throw new WecrawlError('invalid_input', `The file could not be opened (${e.code || 'error'}).`);
  } finally {
    await handle?.close();
  }
}

async function privateFolder(work) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `wecrawl-ocr-${process.pid}-`));
  try {
    return await work(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

const bounded = (value, fallback, max) => (Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), max) : fallback);

/** Page numbers from 1, from an array or a string such as "1-3,7". Without a choice: the first ones. */
export function parsePages(pages, maxPages = OCR_LIMITS.pages) {
  const max = bounded(maxPages, OCR_LIMITS.pages, OCR_LIMITS.maxPages);
  const bad = () => new WecrawlError('invalid_input', 'Pages must be numbers from 1, such as [1,2] or "1-3,7".');
  const out = new Set();
  if (pages === undefined || pages === null || pages === '') {
    for (let i = 1; i <= max; i++) out.add(i);
    return { list: [...out], cut: false, chosen: false };
  }
  let cut = false;
  for (const part of Array.isArray(pages) ? pages : String(pages).split(',')) {
    const m = /^\s*(\d{1,6})\s*(?:-\s*(\d{1,6})\s*)?$/.exec(String(part));
    if (!m) throw bad();
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (from < 1 || to < from) throw bad();
    for (let i = from; i <= to; i++) {
      if (out.size >= max && !out.has(i)) { cut = true; break; }
      out.add(i);
    }
  }
  return { list: [...out].sort((a, b) => a - b), cut, chosen: true };
}

// ---------------------------------------------------------------------------------------------
// Layout: word boxes to text. Both engines end here, so columns and tables read the same way.
// A line is an array of words [text, x, y, width, height].
// ---------------------------------------------------------------------------------------------

const median = (list) => {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  return s[s.length >> 1];
};

function segment(words) {
  return {
    text: words.map((w) => w[0]).join(' '),
    x0: Math.min(...words.map((w) => w[1])),
    x1: Math.max(...words.map((w) => w[1] + w[3])),
    y: median(words.map((w) => w[2] + w[4] / 2)),
    first: words[0][2] + words[0][4] / 2,
    last: words[words.length - 1][2] + words[words.length - 1][4] / 2,
  };
}

// Rows of one region, top to bottom; cells of a row separated by " | ".
function rows(segs, h) {
  const out = [];
  for (const s of [...segs].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    // Compare neighbouring ends of the cells, so a slightly tilted scan still lines up.
    const row = out.slice(-4).find((r) => r.every((o) => s.x0 >= o.x1 || s.x1 <= o.x0)
      && r.some((o) => Math.abs(o.x1 <= s.x0 ? o.last - s.first : o.first - s.last) < h * 0.7));
    if (row) row.push(s); else out.push([s]);
  }
  const lines = [];
  let previous = null;
  for (const row of out) {
    row.sort((a, b) => a.x0 - b.x0);
    const y = median(row.map((s) => s.y));
    if (previous !== null && y - previous > h * 3) lines.push('');
    lines.push(row.map((s) => s.text).join(' | '));
    previous = y;
  }
  return lines.join('\n');
}

// Two columns of running text have many long lines on both sides of an empty gutter. Tables and
// forms have short cells, and are read row by row.
function region(segs, h, depth) {
  if (segs.length >= 10 && depth < 3) {
    const left = Math.min(...segs.map((s) => s.x0));
    const width = Math.max(...segs.map((s) => s.x1)) - left;
    let best = null;
    for (let g = left + width * 0.2; g <= left + width * 0.8; g += Math.max(2, h / 3)) {
      const a = [];
      const b = [];
      let crossing = 0;
      for (const s of segs) {
        if (s.x1 <= g) a.push(s); else if (s.x0 >= g) b.push(s); else crossing++;
      }
      if (a.length < 5 || b.length < 5 || crossing > segs.length * 0.2) continue;
      if (median(a.map((s) => s.text.length)) < 22 || median(b.map((s) => s.text.length)) < 22) continue;
      if (!best || crossing < best.crossing) best = { g, crossing };
    }
    if (best) {
      const blocks = [];
      let band = [];
      const flush = () => {
        if (!band.length) return;
        for (const side of [band.filter((s) => s.x1 <= best.g), band.filter((s) => s.x0 >= best.g)]) {
          if (side.length) blocks.push(region(side, h, depth + 1));
        }
        band = [];
      };
      let full = [];
      for (const s of [...segs].sort((a, b) => a.y - b.y)) {
        if (s.x0 < best.g && s.x1 > best.g) { flush(); full.push(s); } else {
          if (full.length) { blocks.push(rows(full, h)); full = []; }
          band.push(s);
        }
      }
      if (full.length) blocks.push(rows(full, h));
      flush();
      return blocks.join('\n\n');
    }
  }
  return rows(segs, h);
}

export function layout(lines) {
  const words = lines.flat();
  if (!words.length) return '';
  const h = median(words.map((w) => w[4])) || 10;
  const segs = [];
  for (const line of lines) {
    let run_ = [];
    for (const w of line) {
      const prev = run_[run_.length - 1];
      if (prev && w[1] - (prev[1] + prev[3]) > Math.max(h, w[4], prev[4]) * 1.8) { segs.push(segment(run_)); run_ = []; }
      run_.push(w);
    }
    if (run_.length) segs.push(segment(run_));
  }
  return region(segs, h, 0).replace(/\n{3,}/g, '\n\n').trim();
}

const pageText = (out, page) => (!page ? ''
  : out.turned ? page.lines.map((line) => line.map((w) => w[0]).join(' ')).join('\n') : layout(page.lines));

/** Tesseract TSV output to lines of words, with the mean confidence (0-100). */
export function parseTsv(tsv) {
  const pages = new Map();
  let weight = 0;
  let sum = 0;
  for (const row of String(tsv).split(/\r?\n/)) {
    const c = row.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = c.slice(11).join('\t').trim();
    const conf = Number(c[10]);
    // Very unsure short marks are specks, rules and pictures rather than words.
    if (!text || conf < 0 || (conf < 25 && !/[\p{L}\p{N}]{3}/u.test(text))) continue;
    const page = Number(c[1]);
    if (!pages.has(page)) pages.set(page, new Map());
    const key = `${c[2]}.${c[3]}.${c[4]}`;
    const lines = pages.get(page);
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push([text, Number(c[6]), Number(c[7]), Number(c[8]), Number(c[9])]);
    sum += conf * text.length;
    weight += text.length;
  }
  return {
    pages: [...pages.entries()].sort((a, b) => a[0] - b[0]).map(([page, lines]) => ({ page, lines: [...lines.values()] })),
    sum,
    weight,
  };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

// The better drawing of a small or tilted picture, for Tesseract. Failing that, the original.
// Windows: System.Drawing; macOS: sips (not tested); elsewhere the picture is used as it is.
async function prepare(file, info, dir, { timeout, signal }) {
  if (info.frames > 1 || info.type === 'webp') return file;
  const target = path.join(dir, 'ready.png');
  try {
    const long = Math.max(info.width, info.height);
    if (powershellPath()) {
      await powershell({ WEOCR_MODE: 'prepare', WEOCR_IN: file, WEOCR_OUT: target, WEOCR_PIXELS: String(OCR_LIMITS.pixels) }, { timeout, signal });
    } else if (process.platform === 'darwin' && long < 2600 && info.width * info.height * 4 <= 30e6) {
      await run('/usr/bin/sips', ['-s', 'format', 'png', '--resampleHeightWidthMax', String(long * 2), file, '--out', target], { timeout, signal });
    }
  } catch { /* read the original */ }
  if (signal?.aborted) throw abortError();
  return isFile(target) ? target : file;
}

async function tesseractPass(tess, file, langs, mode, { timeout, signal }) {
  const res = await run(tess.path, [file, 'stdout', '-l', langs.join('+'), '--psm', mode, 'tsv'], {
    timeout, signal, env: { ...process.env, OMP_THREAD_LIMIT: '1' },
  });
  if (res.stopped === 'abort') throw abortError();
  if (res.stopped === 'timeout') throw timeoutError();
  if (res.code !== 0 || res.stopped) {
    throw new WecrawlError('unsupported_content', 'Tesseract could not read this picture (damaged file, or a format it was built without).');
  }
  return parseTsv(res.stdout);
}

const letters = (out) => out.pages.reduce((n, p) => n + p.lines.flat().reduce((m, w) => m + w[0].replace(/[^\p{L}\p{N}]/gu, '').length, 0), 0);
const meanConfidence = (out) => (out.weight ? out.sum / out.weight : 0);

// Automatic page analysis (psm 3) follows columns but tends to lose lone figures in tables. When
// the page looks like a table, it is read a second time line by line (psm 4) and the fuller,
// equally sure reading wins.
async function tesseract(tess, file, langs, { timeout, signal }) {
  const deadline = Date.now() + timeout;
  let first = await tesseractPass(tess, file, langs, '3', { timeout, signal });
  // A page lying on its side reads as noise: ask once for orientation detection (psm 1).
  if (meanConfidence(first) && meanConfidence(first) < 55 && tess.osd && deadline - Date.now() > 1000) {
    try {
      const turned = await tesseractPass(tess, file, langs, '1', { timeout: deadline - Date.now(), signal });
      // Its boxes are those of the picture on its side: keep Tesseract's own line order.
      if (meanConfidence(turned) > meanConfidence(first) + 10) first = { ...turned, turned: true };
    } catch (e) {
      if (e.code === 'aborted') throw e;
    }
  }
  const rowsRead = first.turned || first.pages.length !== 1 ? [] : layout(first.pages[0].lines).split('\n').filter(Boolean);
  const celled = rowsRead.filter((line) => line.includes(' | ')).length;
  const tabular = celled >= 3 && celled >= rowsRead.length * 0.15;
  if (!tabular || deadline - Date.now() < 1000) return first;
  try {
    const second = await tesseractPass(tess, file, langs, '4', { timeout: deadline - Date.now(), signal });
    return letters(second) > letters(first) && meanConfidence(second) >= meanConfidence(first) - 5 ? second : first;
  } catch (e) {
    if (e.code === 'aborted') throw e;
    return first;
  }
}

function winFailure(res) {
  const code = res.records.find((r) => r.error)?.error;
  if (code === 'too-large') return new WecrawlError('too_large', 'This picture has too many pixels to be read.');
  if (code === 'no-language') return new WecrawlError('ocr_unavailable', `Windows has no OCR language installed. ${INSTALL}`);
  return new WecrawlError('unsupported_content', 'Windows could not open this file (damaged, password-protected, or a format without a codec).');
}

async function choose(engine) {
  const found = await engines();
  if (engine !== undefined && engine !== 'auto' && engine !== 'tesseract' && engine !== 'windows') {
    throw new WecrawlError('invalid_input', 'The engine must be "tesseract" or "windows".');
  }
  const name = engine && engine !== 'auto' ? engine : found.tesseract ? 'tesseract' : 'windows';
  if (!found[name]) throw new WecrawlError('ocr_unavailable', `No OCR engine was found on this computer. ${INSTALL}`);
  return { name, info: found[name] };
}

function result(name, texts, total, confidence, language, warnings) {
  const filled = texts.filter((t) => t.text);
  const text = total <= 1 && texts.length <= 1 ? (texts[0]?.text || '')
    : filled.map((t) => `## Page ${t.page}\n\n${t.text}`).join('\n\n');
  if (!text) warnings.push('No text was found in the picture.');
  if (confidence !== null && confidence < 60 && text) warnings.push('The picture is hard to read: check the words and figures against the original.');
  return { text, pages: total, pageTexts: texts, engine: name, language, confidence, warnings };
}

/**
 * Text of a picture (PNG, JPEG, WEBP, TIFF, BMP, GIF).
 * @param {Buffer|string} input  bytes, or the path of a file
 * @returns {Promise<{ text: string, pages: number, pageTexts: {page:number,text:string}[], engine: string, language: string, confidence: number|null, warnings: string[] }>}
 */
export async function ocrImage(input, { language, signal, timeout, maxPages, engine } = {}) {
  const limit = bounded(timeout, OCR_LIMITS.imageTimeout, OCR_LIMITS.maxTimeout);
  const wanted = parseLanguages(language);
  if (signal?.aborted) throw abortError();
  const buf = await load(input, OCR_LIMITS.imageBytes);
  const info = imageInfo(buf);
  if (!info) throw new WecrawlError('unsupported_content', 'This is not a PNG, JPEG, WEBP, TIFF, BMP or GIF picture.');
  if (!info.width || !info.height || info.width > OCR_LIMITS.side || info.height > OCR_LIMITS.side || info.width * info.height > OCR_LIMITS.pixels) {
    throw new WecrawlError('too_large', 'This picture has too many pixels (or an unreadable size) to be read.');
  }
  const max = bounded(maxPages, OCR_LIMITS.pages, OCR_LIMITS.maxPages);
  if (info.type === 'tiff' && info.frames > max) {
    throw new WecrawlError('too_large', `This TIFF has ${info.frames} pages; the limit is ${max} (raise maxPages).`);
  }
  const { name, info: found } = await choose(engine);
  const warnings = [];
  return privateFolder(async (dir) => {
    const file = path.join(dir, `in.${info.ext}`);
    await fs.promises.writeFile(file, buf, { mode: 0o600 });
    if (name === 'tesseract') {
      const langs = tessLanguages(wanted, found.languages, warnings);
      const deadline = Date.now() + limit;
      const ready = await prepare(file, info, dir, { timeout: limit, signal });
      const out = await tesseract(found, ready, langs, { timeout: Math.max(1, deadline - Date.now()), signal });
      const texts = out.pages.map((p) => ({ page: p.page, text: pageText(out, p) }));
      return result(name, texts, info.frames, out.weight ? Math.round(out.sum / out.weight) : null, langs.join('+'), warnings);
    }
    const res = await powershell({
      WEOCR_MODE: 'image',
      WEOCR_IN: file,
      WEOCR_OUT: info.frames > 1 || info.type === 'webp' ? '' : path.join(dir, 'ready.png'),
      WEOCR_LANG: winLanguage(wanted, found.languages, warnings),
      WEOCR_FRAMES: info.type === 'tiff' ? 'all' : '1',
      WEOCR_MAX: String(max),
      WEOCR_PIXELS: String(OCR_LIMITS.pixels),
    }, { timeout: limit, signal });
    if (res.stopped === 'abort') throw abortError();
    if (res.stopped === 'timeout') throw timeoutError();
    if (res.code !== 0) throw winFailure(res);
    const done = res.records.filter((r) => r.page);
    const texts = done.map((r) => ({ page: r.page, text: layout(r.lines || []) }));
    return result(name, texts, info.frames, null, done[0]?.language || '', warnings);
  });
}

// JPEG pictures stored as they are inside a PDF: the common shape of a scanned document. Used only
// where nothing can draw the pages; the order is the order in the file.
export function embeddedJpegs(buf, max = OCR_LIMITS.maxPages) {
  const out = [];
  let at = 0;
  while (out.length < max) {
    const found = buf.indexOf('DCTDecode', at, 'latin1');
    if (found < 0) break;
    at = found + 9;
    const head = buf.indexOf('stream', at, 'latin1');
    if (head < 0 || head - found > 2000) continue;
    let start = head + 6;
    if (buf[start] === 13) start++;
    if (buf[start] === 10) start++;
    const end = buf.indexOf('endstream', start, 'latin1');
    if (end < 0) break;
    at = end + 9;
    const jpeg = buf.subarray(start, end);
    const info = imageInfo(jpeg);
    // Small pictures are logos and stamps, not scanned pages.
    if (info?.type === 'jpeg' && jpeg.length <= OCR_LIMITS.imageBytes && info.width >= 600 && info.height >= 600
      && info.width * info.height <= OCR_LIMITS.pixels) out.push(jpeg);
  }
  return out;
}

// Turns the chosen pages into picture files. Returns { files: [{page, file}], total }.
async function rasterise(buf, pdf, dir, list, { deadline, signal, warnings }) {
  const left = () => Math.max(1, deadline - Date.now());
  if (powershellPath()) {
    const res = await powershell({ WEOCR_MODE: 'render', WEOCR_IN: pdf, WEOCR_OUT: dir, WEOCR_PAGES: list.join(',') }, { timeout: left(), signal });
    if (res.stopped === 'abort') throw abortError();
    const files = res.records.filter((r) => r.page).map((r) => ({ page: r.page, file: path.join(dir, `page-${r.page}.png`) }));
    if (!files.length && res.stopped === 'timeout') throw timeoutError();
    if (!files.length && res.code !== 0) throw winFailure(res);
    return { files, total: res.records.find((r) => r.total !== undefined)?.total ?? files.length, partial: res.stopped === 'timeout' };
  }
  const poppler = findProgram('pdftoppm');
  if (poppler) {
    const files = [];
    let partial = false;
    for (const page of list) {
      const base = path.join(dir, `page-${page}`);
      // -scale-to bounds the picture whatever size the page claims to be.
      const res = await run(poppler, ['-f', String(page), '-l', String(page), '-singlefile', '-png', '-scale-to', '2900', pdf, base], { timeout: left(), signal });
      if (res.stopped === 'abort') throw abortError();
      if (res.stopped === 'timeout') { partial = true; break; }
      if (res.code !== 0 || !isFile(`${base}.png`)) break;
      files.push({ page, file: `${base}.png` });
    }
    if (!files.length && partial) throw timeoutError();
    if (!files.length) throw new WecrawlError('unsupported_content', 'This PDF could not be turned into pictures (damaged or password-protected).');
    // pdfinfo ships with pdftoppm and knows how many pages there are.
    const counter = findProgram('pdfinfo');
    let total = files[files.length - 1].page;
    if (counter) {
      const res = await run(counter, [pdf], { timeout: left(), signal }).catch(() => null);
      total = Number(/^Pages:\s+(\d+)/m.exec(res?.stdout || '')?.[1]) || total;
    }
    return { files, total, partial };
  }
  const jpegs = embeddedJpegs(buf);
  if (!jpegs.length) {
    throw new WecrawlError('ocr_unavailable', 'The pages of this PDF cannot be turned into pictures here: install poppler (pdftoppm).');
  }
  warnings.push('pdftoppm is not installed: only the JPEG pictures stored in the file were read, in file order.');
  const files = [];
  for (const page of list) {
    if (page > jpegs.length) break;
    const file = path.join(dir, `page-${page}.jpg`);
    await fs.promises.writeFile(file, jpegs[page - 1], { mode: 0o600 });
    files.push({ page, file });
  }
  return { files, total: jpegs.length, partial: false };
}

/**
 * Text of the pages of a PDF that are pictures. Every chosen page is drawn and read.
 * @param {Buffer|string} input
 * @param {{ pages?: number[]|string, language?: string, signal?: AbortSignal, timeout?: number, maxPages?: number, engine?: string }} [options]
 */
export async function ocrPdf(input, { pages, language, signal, timeout, maxPages, engine } = {}) {
  const limit = bounded(timeout, OCR_LIMITS.pdfTimeout, OCR_LIMITS.maxTimeout);
  const deadline = Date.now() + limit;
  const wanted = parseLanguages(language);
  const { list, cut, chosen } = parsePages(pages, maxPages);
  if (signal?.aborted) throw abortError();
  const buf = await load(input, OCR_LIMITS.pdfBytes);
  if (buf.subarray(0, 1024).indexOf('%PDF-') < 0) throw new WecrawlError('unsupported_content', 'This file is not a PDF.');
  const { name, info: found } = await choose(engine);
  const warnings = [];
  if (cut) warnings.push(`Only ${list.length} of the pages asked for are read at once (maxPages).`);
  return privateFolder(async (dir) => {
    const pdf = path.join(dir, 'in.pdf');
    await fs.promises.writeFile(pdf, buf, { mode: 0o600 });
    const texts = [];
    let total = 0;
    let partial = false;
    let sum = 0;
    let weight = 0;
    let used = '';
    // Windows can draw and read in one go; with pdftoppm or embedded pictures it needs files.
    if (name === 'windows' && powershellPath()) {
      const res = await powershell({
        WEOCR_MODE: 'pdf', WEOCR_IN: pdf, WEOCR_PAGES: list.join(','), WEOCR_LANG: winLanguage(wanted, found.languages, warnings),
      }, { timeout: Math.max(1, deadline - Date.now()), signal });
      if (res.stopped === 'abort') throw abortError();
      for (const r of res.records.filter((x) => x.page)) {
        texts.push({ page: r.page, text: layout(r.lines || []) });
        used = r.language || used;
      }
      total = res.records.find((r) => r.total !== undefined)?.total ?? texts.length;
      if (!texts.length && res.stopped === 'timeout') throw timeoutError();
      if (!texts.length && res.code !== 0) throw winFailure(res);
      partial = res.stopped === 'timeout' || res.code !== 0;
    } else {
      const langs = name === 'tesseract' ? tessLanguages(wanted, found.languages, warnings) : null;
      used = langs ? langs.join('+') : '';
      const made = await rasterise(buf, pdf, dir, list, { deadline, signal, warnings });
      total = made.total;
      partial = made.partial;
      // Several pages at once, each program on one thread; results keep the order of the pages.
      const workers = Math.max(1, Math.min(4, made.files.length, Math.floor(os.cpus().length / 2)));
      const read = new Array(made.files.length);
      let next = 0;
      let failure = null;
      const one = async () => {
        while (next < made.files.length && !failure && !partial) {
          const at = next++;
          const { page, file } = made.files[at];
          const left = deadline - Date.now();
          try {
            if (left <= 0) throw timeoutError();
            if (name === 'tesseract') {
              const out = await tesseract(found, file, langs, { timeout: left, signal });
              sum += out.sum;
              weight += out.weight;
              read[at] = { page, text: pageText(out, out.pages[0]) };
            } else {
              const done = await ocrImage(file, { language, signal, timeout: left, engine: name });
              used = done.language;
              read[at] = { page, text: done.text };
            }
          } catch (e) {
            if (e.code === 'timeout') partial = true; else failure = e;
          }
        }
      };
      await Promise.all(Array.from({ length: workers }, one));
      texts.push(...read.filter(Boolean));
      if (failure) throw failure;
      if (!texts.length && partial) throw timeoutError();
    }
    if (chosen && list.some((p) => p > total)) warnings.push(`This PDF has ${total} pages.`);
    const expected = list.filter((p) => p <= total).length;
    if (partial || texts.length < expected) warnings.push(`Reading stopped after ${texts.length} of ${expected} pages (time limit or unreadable page).`);
    else if (!chosen && total > list.length) warnings.push(`Only the first ${list.length} of ${total} pages were read; ask for the others with "pages".`);
    // Always page headings for a PDF of several pages, also when only one of them was asked for.
    return result(name, texts, total, weight ? Math.round(sum / weight) : null, used, warnings);
  });
}
