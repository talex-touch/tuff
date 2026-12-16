'use strict'

const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  getRustOcrHelperStatus,
  recognizeImageTextViaRustHelper,
  closeRustOcrHelper,
} = require('./ocr-helper')

function buildWindowsFakeHelperExe(dir) {
  const rsTarget = path.join(dir, 'fake-ocr.rs')
  const exeTarget = path.join(dir, 'fake-ocr.exe')
  fs.writeFileSync(
    rsTarget,
    `use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::collections::HashMap;

fn extract_str<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\\"{key}\\":\\"");
    let start = line.find(&needle)? + needle.len();
    let rest = &line[start..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn main() {
    let stdin = io::stdin();
    let mut reader = io::BufReader::new(stdin.lock());
    let writer = Arc::new(Mutex::new(io::BufWriter::new(io::stdout())));
    let cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>> = Arc::new(Mutex::new(HashMap::new()));
    let mut wedged = false;

    loop {
        let mut magic = [0u8; 4];
        if reader.read_exact(&mut magic).is_err() {
            break;
        }
        assert_eq!(&magic, b"TOCR");
        let mut len_buf = [0u8; 4];
        if reader.read_exact(&mut len_buf).is_err() {
            break;
        }
        let meta_len = u32::from_le_bytes(len_buf) as usize;
        let mut meta_bytes = vec![0u8; meta_len];
        if reader.read_exact(&mut meta_bytes).is_err() {
            break;
        }
        if reader.read_exact(&mut len_buf).is_err() {
            break;
        }
        let raw_len = u32::from_le_bytes(len_buf) as usize;
        let mut raw_bytes = vec![0u8; raw_len];
        if raw_len > 0 && reader.read_exact(&mut raw_bytes).is_err() {
            break;
        }
        if wedged {
            continue;
        }
        let line = String::from_utf8_lossy(&meta_bytes).into_owned();
        let id = extract_str(&line, "id").unwrap_or("").to_string();
        let op = extract_str(&line, "operation").unwrap_or("").to_string();
        if op == "ping" {
            let mut out = writer.lock().unwrap();
            let _ = writeln!(out, "{{\\"id\\":\\"{id}\\",\\"ok\\":true,\\"supported\\":true}}");
            let _ = out.flush();
            continue;
        }
        if op == "cancel" {
            let target = extract_str(&line, "targetId").unwrap_or("");
            if let Some(flag) = cancels.lock().unwrap().get(target) {
                flag.store(true, Ordering::Release);
            }
            let mut out = writer.lock().unwrap();
            let _ = writeln!(out, "{{\\"id\\":\\"{id}\\",\\"ok\\":true}}");
            let _ = out.flush();
            continue;
        }
        if op == "shutdown" {
            let mut out = writer.lock().unwrap();
            let _ = writeln!(out, "{{\\"id\\":\\"{id}\\",\\"ok\\":true}}");
            let _ = out.flush();
            std::process::exit(0);
        }
        let file_path = extract_str(&line, "filePath").map(str::to_string);
        let quality = extract_str(&line, "quality").unwrap_or("accurate").to_string();
        if let Some(ref fp) = file_path {
            if fp.contains("hang") {
                wedged = true;
                continue;
            }
            if fp.contains("crash") {
                std::process::exit(2);
            }
            if fp.contains("no-text") {
                let mut out = writer.lock().unwrap();
                let _ = writeln!(
                    out,
                    "{{\\"id\\":\\"{id}\\",\\"ok\\":false,\\"code\\":\\"ERR_OCR_RECOGNIZE_FAILED\\",\\"message\\":\\"Apple Vision recognized no text in the image\\"}}"
                );
                let _ = out.flush();
                continue;
            }
        }
        let flag = Arc::new(AtomicBool::new(false));
        cancels.lock().unwrap().insert(id.clone(), Arc::clone(&flag));
        let w = Arc::clone(&writer);
        let c = Arc::clone(&cancels);
        std::thread::spawn(move || {
            if file_path.as_deref().is_some_and(|fp| fp.contains("slow")) {
                for _ in 0..20 {
                    if flag.load(Ordering::Acquire) {
                        c.lock().unwrap().remove(&id);
                        let mut out = w.lock().unwrap();
                        let _ = writeln!(out, "{{\\"id\\":\\"{id}\\",\\"ok\\":false,\\"code\\":\\"OCR_PROCESS_ABORTED\\",\\"message\\":\\"cancelled\\"}}");
                        let _ = out.flush();
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
            c.lock().unwrap().remove(&id);
            let tag = file_path.unwrap_or_else(|| {
                format!(
                    "raw:{}:{}",
                    raw_bytes.len(),
                    String::from_utf8_lossy(&raw_bytes)
                )
            });
            let pid = std::process::id();
            let mut out = w.lock().unwrap();
            let _ = writeln!(
                out,
                "{{\\"id\\":\\"{id}\\",\\"ok\\":true,\\"text\\":\\"pid:{pid}:{quality}:{tag}\\",\\"engine\\":\\"apple-vision\\",\\"durationMs\\":7}}"
            );
            let _ = out.flush();
        });
    }
}
`,
    'utf8',
  )
  const compile = spawnSync('rustc', [rsTarget, '-O', '-o', exeTarget], {
    encoding: 'utf8',
  })
  assert.equal(
    compile.status,
    0,
    `Failed to compile fake-ocr.exe with rustc: ${compile.stderr || compile.error?.message || ''}`,
  )
  return exeTarget
}

function makeFakeHelperScript() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-ocr-helper-test-'))
  if (process.platform === 'win32') {
    return { dir, scriptPath: buildWindowsFakeHelperExe(dir) }
  }

  const scriptPath = path.join(dir, 'fake-ocr.js')
  const jsTarget = path.join(dir, 'worker.js')

  fs.writeFileSync(
    jsTarget,
    `'use strict'
const { Buffer } = require('node:buffer')
let buf = Buffer.alloc(0)
let wedged = false
const timers = new Map()
let inFlight = 0
let maxConcurrent = 0

function handleFrame(req, raw) {
  if (wedged) return
  if (req.operation === 'ping') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, supported: true }) + '\\n')
    return
  }
  if (req.operation === 'cancel') {
    const t = timers.get(req.targetId)
    if (t) {
      clearTimeout(t)
      timers.delete(req.targetId)
      inFlight = Math.max(0, inFlight - 1)
      process.stdout.write(JSON.stringify({
        id: req.targetId,
        ok: false,
        code: 'OCR_PROCESS_ABORTED',
        message: 'cancelled',
      }) + '\\n')
    }
    process.stdout.write(JSON.stringify({ id: req.id, ok: true }) + '\\n')
    return
  }
  if (req.operation === 'shutdown') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true }) + '\\n')
    process.exit(0)
  }
  if (req.imageBase64 !== undefined) {
    process.stdout.write(JSON.stringify({
      id: req.id,
      ok: false,
      code: 'ERR_UNEXPECTED_BASE64',
      message: 'Binary framing must not send imageBase64',
    }) + '\\n')
    return
  }
  if (req.filePath && req.filePath.includes('hang')) {
    wedged = true
    return
  }
  if (req.filePath && req.filePath.includes('crash')) {
    process.exit(2)
  }
  if (req.filePath && req.filePath.includes('tesseract')) {
    process.stdout.write(JSON.stringify({
      id: req.id,
      ok: true,
      text: 'linux tesseract result',
      confidence: 0.92,
      language: 'chi_sim',
      blocks: [{ text: 'linux tesseract result', confidence: 0.92, boundingBox: [10, 20, 120, 30] }],
      engine: 'tesseract',
      durationMs: 11,
    }) + '\\n')
    return
  }
  if (req.filePath && req.filePath.includes('no-text')) {
    process.stdout.write(JSON.stringify({
      id: req.id,
      ok: false,
      code: 'ERR_OCR_RECOGNIZE_FAILED',
      message: 'Apple Vision recognized no text in the image',
    }) + '\\n')
    return
  }

  const quality = req.quality || 'accurate'
  const delayMs = req.filePath && req.filePath.includes('slow') ? 140 : 0
  if (delayMs > 0) {
    inFlight += 1
    if (inFlight > maxConcurrent) maxConcurrent = inFlight
    const timer = setTimeout(() => {
      timers.delete(req.id)
      inFlight = Math.max(0, inFlight - 1)
      process.stdout.write(JSON.stringify({
        id: req.id,
        ok: true,
        text: 'pid:' + process.pid + ':' + quality + ':conc=' + maxConcurrent + ':' + req.filePath,
        engine: 'apple-vision',
        durationMs: 7,
      }) + '\\n')
    }, delayMs)
    timers.set(req.id, timer)
    return
  }

  const tag = req.filePath || ('raw:' + raw.length + ':' + raw.toString('utf8'))
  process.stdout.write(JSON.stringify({
    id: req.id,
    ok: true,
    text: 'pid:' + process.pid + ':' + quality + ':' + tag,
    engine: 'apple-vision',
    durationMs: 7,
  }) + '\\n')
}

process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  while (buf.length >= 8) {
    if (buf.subarray(0, 4).toString('ascii') !== 'TOCR') {
      process.exit(3)
    }
    const metaLen = buf.readUInt32LE(4)
    if (buf.length < 8 + metaLen + 4) break
    const rawLen = buf.readUInt32LE(8 + metaLen)
    const total = 12 + metaLen + rawLen
    if (buf.length < total) break
    const meta = JSON.parse(buf.subarray(8, 8 + metaLen).toString('utf8'))
    const raw = buf.subarray(12 + metaLen, total)
    buf = buf.subarray(total)
    handleFrame(meta, raw)
  }
})
`,
    'utf8',
  )

  fs.writeFileSync(scriptPath, `#!/bin/sh\nexec "${process.execPath}" "${jsTarget}"\n`, 'utf8')
  fs.chmodSync(scriptPath, 0o755)

  return { dir, scriptPath }
}

test('Rust OCR helper uses zero-Base64 binary framing, 2 concurrent slots, non-destructive abort, and wedged-hang recovery', async (t) => {
  const { dir, scriptPath } = makeFakeHelperScript()
  const prevPath = process.env.TUFF_RUST_OCR_HELPER_PATH
  const prevDisable = process.env.TUFF_DISABLE_RUST_OCR
  process.env.TUFF_RUST_OCR_HELPER_PATH = scriptPath
  delete process.env.TUFF_DISABLE_RUST_OCR

  t.after(async () => {
    closeRustOcrHelper()
    if (prevPath === undefined) {
      delete process.env.TUFF_RUST_OCR_HELPER_PATH
    }
    else {
      process.env.TUFF_RUST_OCR_HELPER_PATH = prevPath
    }
    if (prevDisable === undefined) {
      delete process.env.TUFF_DISABLE_RUST_OCR
    }
    else {
      process.env.TUFF_DISABLE_RUST_OCR = prevDisable
    }
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 })
  })

  assert.equal(getRustOcrHelperStatus().available, true)

  // 1. Binary framing sends raw bytes (zero Base64) and forwards quality level.
  const first = await recognizeImageTextViaRustHelper({ filePath: '/tmp/a.png', quality: 'fast' })
  const second = await recognizeImageTextViaRustHelper({ image: Buffer.from('hello-raw'), quality: 'accurate' })
  const pid1 = first.text.split(':')[1]
  const pid2 = second.text.split(':')[1]
  assert.equal(pid1, pid2, 'warm requests should reuse the same persistent helper pid')
  assert.ok(first.text.includes(':fast:/tmp/a.png'))
  assert.ok(second.text.includes(':accurate:raw:9:hello-raw'))

  // 2. 2 concurrent Vision requests overlap on the same warm helper process.
  const [c1, c2] = await Promise.all([
    recognizeImageTextViaRustHelper({ filePath: '/tmp/slow-1.png', quality: 'fast' }),
    recognizeImageTextViaRustHelper({ filePath: '/tmp/slow-2.png', quality: 'fast' }),
  ])
  assert.equal(c1.text.split(':')[1], pid1)
  assert.equal(c2.text.split(':')[1], pid1)
  if (process.platform !== 'win32') {
    assert.ok(c1.text.includes('conc=2') || c2.text.includes('conc=2'), '2 requests should execute concurrently')
  }

  // 3. Per-request AbortSignal cancels ONLY that request without SIGKILLing warm helper or sibling request.
  const ac = new AbortController()
  const abortedCall = recognizeImageTextViaRustHelper(
    { filePath: '/tmp/slow-abort.png' },
    { signal: ac.signal },
  )
  const siblingCall = recognizeImageTextViaRustHelper({ filePath: '/tmp/slow-sibling.png' })
  setTimeout(() => ac.abort(), 30)
  await assert.rejects(() => abortedCall, { code: 'OCR_PROCESS_ABORTED' })
  const siblingResult = await siblingCall
  assert.equal(siblingResult.text.split(':')[1], pid1, 'aborting one request must NOT SIGKILL warm helper')

  // 4. Native error keeps the warm helper alive.
  await assert.rejects(
    () => recognizeImageTextViaRustHelper({ filePath: '/tmp/no-text.png' }),
    { code: 'ERR_OCR_RECOGNIZE_FAILED' },
  )
  const third = await recognizeImageTextViaRustHelper({ filePath: '/tmp/b.png' })
  assert.equal(third.text.split(':')[1], pid1)

  // 5a. Single slow request timeout on a healthy helper cancels only that request, probes health,
  // unblocks post-timeout followers, and preserves the warm PID.
  const slowTimeout = recognizeImageTextViaRustHelper(
    { filePath: '/tmp/slow-timeout.png' },
    { timeoutMs: 40 },
  )
  await assert.rejects(() => slowTimeout, { code: 'OCR_PROCESS_TIMEOUT' })
  const afterSlowRes = await recognizeImageTextViaRustHelper({ filePath: '/tmp/after-slow.png' })
  assert.equal(afterSlowRes.text.split(':')[1], pid1, 'healthy helper must survive a single request timeout')

  // 5b. Truly wedged helper (fails health ping after timeout) gates queued and immediate followers
  // during the probe window, then recycles cleanly onto a fresh PID with zero artificial sleep.
  const hung1 = recognizeImageTextViaRustHelper(
    { filePath: '/tmp/hang-1.png' },
    { timeoutMs: 80 },
  )
  const hung2 = recognizeImageTextViaRustHelper(
    { filePath: '/tmp/hang-2.png' },
    { timeoutMs: 3000 },
  )
  const queued = recognizeImageTextViaRustHelper({ filePath: '/tmp/recovered-queued.png' })
  await assert.rejects(() => hung1, { code: 'OCR_PROCESS_TIMEOUT' })
  const immediateFollower = recognizeImageTextViaRustHelper({ filePath: '/tmp/recovered-immediate.png' })
  await assert.rejects(() => hung2, { code: 'OCR_PROCESS_TIMEOUT' })
  const [recoveredQueued, recoveredImmediate] = await Promise.all([queued, immediateFollower])
  const pidAfterHang = recoveredQueued.text.split(':')[1]
  assert.notEqual(pidAfterHang, pid1, 'wedged helper timeout recovery must spawn a fresh helper pid')
  assert.equal(
    recoveredImmediate.text.split(':')[1],
    pidAfterHang,
    'immediate post-timeout follower should run on the recovered helper pid',
  )

  // 6. Unexpected child exit rejects active call and still allows fresh recovery.
  await assert.rejects(
    () => recognizeImageTextViaRustHelper({ filePath: '/tmp/crash.png' }),
    { code: 'OCR_PROCESS_EXITED' },
  )
  const afterCrash = await recognizeImageTextViaRustHelper({ filePath: '/tmp/c.png' })
  assert.ok(afterCrash.text.startsWith('pid:'))

  // 7. Invalid quality fails closed without spawning/killing helper.
  await assert.rejects(
    () => recognizeImageTextViaRustHelper({ filePath: '/tmp/a.png', quality: 'turbo' }),
    { code: 'ERR_OCR_INVALID_REQUEST' },
  )

  // 8. Linux tesseract engine responses are accepted as first-class native OCR results.
  if (process.platform !== 'win32') {
    const linuxRes = await recognizeImageTextViaRustHelper({ filePath: '/tmp/tesseract.png' })
    assert.equal(linuxRes.engine, 'tesseract')
    assert.equal(linuxRes.text, 'linux tesseract result')
    assert.equal(linuxRes.language, 'chi_sim')
    assert.deepEqual(linuxRes.blocks?.[0]?.boundingBox, [10, 20, 120, 30])
  }

  // 9. Env opt-out hides helper cleanly.
  process.env.TUFF_DISABLE_RUST_OCR = '1'
  assert.equal(getRustOcrHelperStatus().available, false)
})
