'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const https = require('https');
const { spawn, execFile } = require('child_process');
const pty = require('node-pty');

// 업데이트 확인 대상 레포 (GitHub Releases)
const REPO = 'choral7451/termix';

// 프로젝트 구성(이름·경로) 영속화 파일
const storeFile = () => path.join(app.getPath('userData'), 'projects.json');

// 세션 id -> { proc, win } 매핑. 각 세션은 독립된 PTY 프로세스를 가진다.
const sessions = new Map();

const isWin = os.platform() === 'win32';
const defaultShell = process.env.SHELL || (isWin ? 'powershell.exe' : '/bin/zsh');
// 로그인 셸로 띄워야 /etc/zprofile(path_helper) 등이 실행돼 brew 등 PATH 가 제대로 잡힌다.
// (GUI 앱은 최소 PATH 로 시작하므로 비로그인 셸이면 .zshrc 의 brew/nvm 호출이 실패한다)
const shellArgs = isWin ? [] : ['-l'];

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 600,
    minHeight: 400,
    backgroundColor: '#1e1e2e',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title: 'Termix',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // 창이 닫히면 그 창에 속한 모든 세션을 정리한다.
  win.on('closed', () => {
    for (const [id, s] of sessions) {
      if (s.win === win) {
        try {
          s.proc.kill();
        } catch (_) {}
        sessions.delete(id);
      }
    }
  });

  return win;
}

// --- 세션 생성 ---
ipcMain.handle('session:create', (event, { id, cols, rows, cwd }) => {
  const win = BrowserWindow.fromWebContents(event.sender);

  const proc = pty.spawn(defaultShell, shellArgs, {
    name: 'xterm-color',
    cols: cols || 80,
    rows: rows || 24,
    cwd: cwd || os.homedir(),
    env: {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      // zsh-autosuggestions 추천 커맨드를 흐린 회색으로. (사용자 .zshrc 미수정,
      // 플러그인은 환경변수가 이미 설정돼 있으면 덮어쓰지 않으므로 우리 앱에서만 적용된다.)
      ZSH_AUTOSUGGEST_HIGHLIGHT_STYLE: 'fg=#585b70',
    },
  });

  proc.onData((data) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('session:data', { id, data });
    }
  });

  proc.onExit(({ exitCode, signal }) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('session:exit', { id, exitCode, signal });
    }
    sessions.delete(id);
  });

  sessions.set(id, { proc, win });
  return { id, pid: proc.pid, shell: defaultShell };
});

// --- 입력 쓰기 ---
ipcMain.on('session:write', (event, { id, data }) => {
  const s = sessions.get(id);
  if (s) s.proc.write(data);
});

// --- 리사이즈 ---
ipcMain.on('session:resize', (event, { id, cols, rows }) => {
  const s = sessions.get(id);
  if (s) {
    try {
      s.proc.resize(cols, rows);
    } catch (_) {}
  }
});

// --- 알림 클릭 시 창을 앞으로 ---
ipcMain.on('window:focus', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  app.focus({ steal: true });
});

// --- 세션 종료 ---
ipcMain.on('session:kill', (event, { id }) => {
  const s = sessions.get(id);
  if (s) {
    try {
      s.proc.kill();
    } catch (_) {}
    sessions.delete(id);
  }
});

// --- 프로젝트 구성 저장/불러오기 ---
ipcMain.handle('projects:load', () => {
  try {
    return JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
  } catch (_) {
    return [];
  }
});

ipcMain.on('projects:save', (_event, list) => {
  try {
    fs.writeFileSync(storeFile(), JSON.stringify(list, null, 2));
  } catch (_) {}
});

// --- SSH 접속 목록(사용자 등록) 저장/불러오기 ---
const connFile = () => path.join(app.getPath('userData'), 'connections.json');

ipcMain.handle('connections:load', () => {
  try {
    return JSON.parse(fs.readFileSync(connFile(), 'utf8'));
  } catch (_) {
    return [];
  }
});

ipcMain.on('connections:save', (_event, list) => {
  try {
    fs.writeFileSync(connFile(), JSON.stringify(list, null, 2));
  } catch (_) {}
});

// --- 저장된 프롬프트 목록(사용자 등록) 저장/불러오기 ---
const promptFile = () => path.join(app.getPath('userData'), 'prompts.json');

ipcMain.handle('prompts:load', () => {
  try {
    return JSON.parse(fs.readFileSync(promptFile(), 'utf8'));
  } catch (_) {
    return [];
  }
});

ipcMain.on('prompts:save', (_event, list) => {
  try {
    fs.writeFileSync(promptFile(), JSON.stringify(list, null, 2));
  } catch (_) {}
});

// --- 전역 메모(자유 텍스트) 저장/불러오기 ---
const memoFile = () => path.join(app.getPath('userData'), 'memo.json');

ipcMain.handle('memo:load', () => {
  try {
    return JSON.parse(fs.readFileSync(memoFile(), 'utf8'));
  } catch (_) {
    return { text: '' };
  }
});

ipcMain.on('memo:save', (_event, data) => {
  try {
    fs.writeFileSync(memoFile(), JSON.stringify(data));
  } catch (_) {}
});

// --- 명령어 히스토리(자체 인라인 추천용) ---
ipcMain.handle('history:commands', () => {
  const home = os.homedir();
  const raw = [];
  for (const hf of ['.zsh_history', '.bash_history']) {
    try {
      const data = fs.readFileSync(path.join(home, hf), 'utf8');
      for (let line of data.split('\n')) {
        // zsh 확장 히스토리: ": <ts>:<dur>;<cmd>"
        if (line.startsWith(':')) {
          const semi = line.indexOf(';');
          if (semi !== -1) line = line.slice(semi + 1);
        }
        line = line.trim();
        if (line && !line.endsWith('\\')) raw.push(line); // 멀티라인 연속행은 제외
      }
    } catch (_) {}
  }
  // 최근 것 우선 + 중복 제거
  const seen = new Set();
  const out = [];
  for (const l of raw.reverse()) {
    if (!seen.has(l)) {
      seen.add(l);
      out.push(l);
    }
  }
  return out.slice(0, 3000);
});

// --- 업데이트 확인 (GitHub Releases 최신 버전) ---
// api.github.com 은 비인증 60회/시간 레이트 리밋이 있어, 레이트 리밋이 없는
// releases.atom 피드(공개 페이지)를 파싱한다. 가장 최근 릴리스가 첫 entry 이며,
// 각 entry 의 링크가 .../releases/tag/<TAG> 형태라 거기서 태그를 뽑는다.
function fetchLatestRelease() {
  return new Promise((resolve) => {
    const req = https.request(
      {
        hostname: 'github.com',
        path: `/${REPO}/releases.atom`,
        method: 'GET',
        headers: { 'User-Agent': 'Termix-Updater', Accept: 'application/atom+xml' },
        timeout: 8000,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          const m = data.match(/\/releases\/tag\/([^"<]+)/);
          if (m) resolve({ tag: m[1], url: `https://github.com/${REPO}/releases/tag/${m[1]}` });
          else resolve(null);
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}

ipcMain.handle('update:check', async () => {
  const latest = await fetchLatestRelease();
  return { current: app.getVersion(), latest };
});

// --- 인앱 업데이트 적용 (다운로드 → 압축 해제 → 앱 교체 → 재시작) ---
// macOS 전용. 코드 사이닝이 없어 electron-updater 대신 직접 zip 을 받아 번들을 갈아끼운다.
function execFileP(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

// 리다이렉트(GitHub → S3)를 따라가며 파일을 내려받고 진행률을 콜백한다.
function downloadTo(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const cleanupReject = (e) => {
      file.close(() => fs.unlink(dest, () => reject(e)));
    };
    const get = (u, depth) => {
      if (depth > 5) return cleanupReject(new Error('too many redirects'));
      https
        .get(u, { headers: { 'User-Agent': 'Termix-Updater' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return get(res.headers.location, depth + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return cleanupReject(new Error('HTTP ' + res.statusCode));
          }
          const total = parseInt(res.headers['content-length'] || '0', 10);
          let done = 0;
          res.on('data', (c) => {
            done += c.length;
            if (total && onProgress) onProgress(done / total);
          });
          res.pipe(file);
          file.on('finish', () => file.close(() => resolve()));
        })
        .on('error', cleanupReject);
    };
    get(url, 0);
  });
}

ipcMain.handle('update:apply', async (event, tag) => {
  if (process.platform !== 'darwin') throw new Error('macOS 전용 기능입니다.');
  if (!app.isPackaged) throw new Error('개발 모드에서는 업데이트를 적용할 수 없습니다.');
  const t = String(tag || '').trim();
  if (!/^v?[\d]+(\.[\d]+)*$/.test(t)) throw new Error('잘못된 버전 태그입니다.');
  const url = `https://github.com/${REPO}/releases/download/${t}/Termix-macOS-arm64.zip`;

  const stamp = String(process.hrtime.bigint());
  const workDir = path.join(os.tmpdir(), `termix-update-${stamp}`);
  fs.mkdirSync(workDir, { recursive: true });
  const zipPath = path.join(workDir, 'update.zip');
  const extractDir = path.join(workDir, 'extracted');

  const win = BrowserWindow.fromWebContents(event.sender);
  const send = (phase, value) =>
    win && !win.isDestroyed() && win.webContents.send('update:progress', { phase, value });

  // 1) 다운로드
  send('download', 0);
  await downloadTo(url, zipPath, (p) => send('download', p));

  // 2) 압축 해제 (ditto 로 .app 번들 복원)
  // Finder/Dock 로 실행하면 PATH 가 최소라 'ditto'/'xattr' 를 못 찾을 수 있어 절대 경로로 호출한다.
  send('extract');
  await execFileP('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir]);
  const newApp = path.join(extractDir, 'Termix.app');
  if (!fs.existsSync(newApp)) throw new Error('업데이트 파일에서 Termix.app 을 찾지 못했습니다.');
  // 격리 속성 제거(Gatekeeper 경고 완화)
  try {
    await execFileP('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', newApp]);
  } catch (_) {}

  // 3) 현재 설치 위치(/Applications/Termix.app 등) 계산
  const exe = app.getPath('exe'); // .../Termix.app/Contents/MacOS/Termix
  const idx = exe.indexOf('.app/');
  const installPath = idx >= 0 ? exe.slice(0, idx + 4) : '/Applications/Termix.app';

  // 4) 앱 종료를 기다렸다가 번들 교체 후 재실행하는 스크립트를 분리 실행
  const pid = process.pid;
  // Finder/Dock 실행 시 최소 PATH 를 물려받으므로 스크립트 안에서 PATH 를 명시한다.
  const script = `#!/bin/bash
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
for i in $(seq 1 100); do
  kill -0 ${pid} 2>/dev/null || break
  sleep 0.1
done
rm -rf "${installPath}"
/usr/bin/ditto "${newApp}" "${installPath}"
/usr/bin/xattr -cr "${installPath}" 2>/dev/null || true
# 애드혹 재서명: 서명이 깨진 번들은 macOS 가 "악성코드" 로 판정해 실행을 막는다.
/usr/bin/codesign --force --deep --sign - "${installPath}" >/dev/null 2>&1 || true
rm -rf "${workDir}"
/usr/bin/open "${installPath}"
`;
  const scriptPath = path.join(os.tmpdir(), `termix-swap-${stamp}.sh`);
  fs.writeFileSync(scriptPath, script, { mode: 0o755 });

  send('install');
  const child = spawn('/bin/bash', [scriptPath], { detached: true, stdio: 'ignore' });
  child.unref();

  setTimeout(() => app.quit(), 500);
  return { ok: true };
});

ipcMain.handle('app:version', () => app.getVersion());

// --- 외부 링크 열기(기본 브라우저) ---
ipcMain.on('open:external', (_event, url) => {
  if (typeof url === 'string' && /^https:\/\//.test(url)) shell.openExternal(url);
});

// --- 클립보드 복사(터미널 선택 텍스트를 확실하게 기록) ---
ipcMain.on('clipboard:write', (_event, text) => {
  if (typeof text === 'string' && text.length) clipboard.writeText(text);
});

// --- 클립보드 이미지 → 임시 PNG 로 저장하고 경로 반환 ---
// 터미널은 텍스트만 붙여넣을 수 있으므로, 이미지(스크린샷 등)는 파일로 저장해
// 그 경로를 붙여넣는다. Codex / Claude Code 는 이미지 경로를 첨부로 인식한다.
ipcMain.handle('clipboard:saveImage', () => {
  const img = clipboard.readImage();
  if (img.isEmpty()) return null;
  const dir = path.join(os.tmpdir(), 'termix-images');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const file = path.join(dir, `paste-${stamp}-${Math.random().toString(36).slice(2, 6)}.png`);
  fs.writeFileSync(file, img.toPNG());
  return file;
});

// --- 프로젝트 작업 폴더 선택 ---
ipcMain.handle('dialog:pickFolder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: '프로젝트 폴더 선택',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  return res.filePaths[0];
});

app.whenReady().then(() => {
  // 개발 모드(npm start)에서도 Dock 아이콘이 보이도록 설정.
  // (패키징된 .app 은 번들 아이콘을 자동 사용하므로 build/icon.png 가 없어 무시됨)
  if (!app.isPackaged && process.platform === 'darwin' && app.dock) {
    try {
      app.dock.setIcon(path.join(__dirname, '..', 'build', 'icon.png'));
    } catch (_) {}
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  for (const [, s] of sessions) {
    try {
      s.proc.kill();
    } catch (_) {}
  }
  sessions.clear();
  if (process.platform !== 'darwin') app.quit();
});
