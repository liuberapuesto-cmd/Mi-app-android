const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const BROWSER = process.env.BROWSER ? process.env.BROWSER.toLowerCase() : '';
const BROWSER_EXECUTABLE_PATH = process.env.BROWSER_EXECUTABLE_PATH || '';
const HEADLESS = process.env.HEADLESS !== 'false';

const KNOWN_BROWSERS = {
  chrome: ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chrome'],
  chromium: ['/usr/bin/chromium-browser', '/usr/bin/chromium', '/snap/bin/chromium'],
  firefox: ['/usr/bin/firefox'],
  edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable']
};

function fileExists(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (err) {
    return false;
  }
}

function resolveBrowserPath(browserName) {
  const candidates = KNOWN_BROWSERS[browserName] || [];
  return candidates.find(fileExists) || '';
}

const SUPPORTED_BROWSERS = ['chrome', 'chromium', 'firefox'];

function inferBrowserFromPath(executablePath) {
  if (!executablePath) return '';
  const normalized = executablePath.toLowerCase();
  if (normalized.includes('firefox')) return 'firefox';
  if (normalized.includes('chromium')) return 'chromium';
  if (normalized.includes('chrome') || normalized.includes('google-chrome')) return 'chrome';
  return '';
}

function normalizeBrowserName(browserName) {
  if (!browserName) return '';
  const normalized = browserName.toLowerCase();
  if (SUPPORTED_BROWSERS.includes(normalized)) return normalized;
  return '';
}

function resolveDefaultBrowser() {
  const order = ['chrome', 'chromium', 'firefox'];
  for (const browserName of order) {
    const resolved = resolveBrowserPath(browserName);
    if (resolved) return { browserName, executablePath: resolved };
  }
  return { browserName: '', executablePath: '' };
}

function resolveExecutableForBrowser(browserName) {
  if (!browserName) return '';

  if (browserName === 'chrome') {
    return resolveBrowserPath('chrome') || resolveBrowserPath('chromium');
  }

  if (browserName === 'chromium') {
    return resolveBrowserPath('chromium') || resolveBrowserPath('chrome');
  }

  if (browserName === 'firefox') {
    return resolveBrowserPath('firefox');
  }

  return '';
}

function getLaunchOptions() {
  const explicitBrowser = normalizeBrowserName(BROWSER);
  const puppeteerExecutable = typeof puppeteer.executablePath === 'function' ? puppeteer.executablePath() : '';
  const validPuppeteerExecutable = puppeteerExecutable && fileExists(puppeteerExecutable) ? puppeteerExecutable : '';
  const configuredExecutable = BROWSER_EXECUTABLE_PATH && fileExists(BROWSER_EXECUTABLE_PATH)
    ? BROWSER_EXECUTABLE_PATH
    : '';

  if (BROWSER_EXECUTABLE_PATH && !configuredExecutable) {
    throw new Error(`BROWSER_EXECUTABLE_PATH is set but the path is not executable: ${BROWSER_EXECUTABLE_PATH}`);
  }

  if (BROWSER && !explicitBrowser) {
    throw new Error(`Unsupported browser: ${BROWSER}. Supported browsers: ${SUPPORTED_BROWSERS.join(', ')}`);
  }

  let browserChoice = explicitBrowser;
  let executablePath = configuredExecutable || '';

  if (!browserChoice && configuredExecutable) {
    browserChoice = inferBrowserFromPath(configuredExecutable) || 'chrome';
  }

  if (!browserChoice) {
    if (validPuppeteerExecutable) {
      browserChoice = 'chrome';
      executablePath = validPuppeteerExecutable;
    } else {
      const fallback = resolveDefaultBrowser();
      browserChoice = fallback.browserName;
      executablePath = fallback.executablePath;
    }
  }

  if (!executablePath) {
    executablePath = resolveExecutableForBrowser(browserChoice) || validPuppeteerExecutable;
  }

  if (!executablePath) {
    if (explicitBrowser) {
      throw new Error(`Requested browser '${explicitBrowser}' was not found. Set BROWSER_EXECUTABLE_PATH to a valid executable path.`);
    }
    throw new Error(
      'No browser executable could be resolved. Install Chrome/Chromium, set BROWSER=firefox and BROWSER_EXECUTABLE_PATH=/usr/bin/firefox, or ensure Puppeteer has a valid browser download.'
    );
  }

  const options = {
    headless: HEADLESS,
    args: browserChoice === 'firefox' ? (HEADLESS ? ['-headless'] : []) : ['--no-sandbox', '--disable-setuid-sandbox'],
    product: browserChoice === 'firefox' ? 'firefox' : 'chrome',
    timeout: 60000
  };

  if (executablePath) {
    options.executablePath = executablePath;
  }

  if (puppeteerExecutable && !validPuppeteerExecutable) {
    console.warn(`Puppeteer default executable path ${puppeteerExecutable} was found but is not executable. ` +
      'If you intend to use Puppeteer-provided Chrome, install the browser with `npx puppeteer install chrome` or remove stale cache files.');
  }

  console.log(`Resolved browserChoice=${browserChoice} executablePath=${options.executablePath || 'none'} product=${options.product}`);
  return options;
}

function createFirefoxProfilePath() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'puppeteer-firefox-profile-'));
}

async function launchBrowser(launchOptions) {
  if (launchOptions.product !== 'firefox') {
    const browser = await puppeteer.launch(launchOptions);
    return {
      browser,
      cleanup: async () => {
        await browser.close().catch(() => {});
      }
    };
  }

  const profilePath = createFirefoxProfilePath();
  const firefoxArgs = [
    ...(HEADLESS ? ['-headless'] : []),
    '--remote-debugging-port=0',
    `--profile=${profilePath}`,
    '--no-remote',
    '--disable-gpu'
  ];

  const proc = spawn(launchOptions.executablePath, firefoxArgs, {
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const endpointPattern = /WebDriver BiDi listening on (ws:\/\/\S+)/;
  const lineReaders = [];

  const watchStream = stream => {
    const readline = require('readline');
    const rl = readline.createInterface({ input: stream });
    lineReaders.push(rl);
    rl.on('line', line => {
      const match = line.match(endpointPattern);
      if (match) {
        endpointPromise.resolve(match[1]);
      }
    });
  };

  const endpointPromise = (() => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  })();

  watchStream(proc.stdout);
  watchStream(proc.stderr);

  const timeoutId = setTimeout(() => {
    endpointPromise.reject(new Error('Timed out waiting for Firefox WebDriver BiDi endpoint.'));
  }, 60000);

  proc.on('exit', code => {
    const message = `Firefox process exited before endpoint was available (code=${code}).`;
    endpointPromise.reject(new Error(message));
  });

  let endpoint;
  try {
    endpoint = await endpointPromise.promise;
  } finally {
    clearTimeout(timeoutId);
  }

  const browserWSEndpoint = endpoint.endsWith('/session') ? endpoint : `${endpoint}/session`;
  const browser = await puppeteer.connect({
    browserWSEndpoint,
    product: 'firefox',
    protocol: 'webDriverBiDi'
  });

  return {
    browser,
    cleanup: async () => {
      await browser.close().catch(() => {});
      if (!proc.killed) {
        proc.kill('SIGKILL');
      }
      lineReaders.forEach(rl => rl.close());
      try {
        fs.rmSync(profilePath, { recursive: true, force: true });
      } catch (err) {
        // ignore cleanup errors
      }
    }
  };
}

async function waitForAppReady(page) {
  await page.waitForFunction(() => document.readyState === 'complete', { timeout: 10000 });

  const unlockButton = await page.$('#btn-unlock');
  if (unlockButton) {
    const isVisible = await page.evaluate(button => {
      const style = window.getComputedStyle(button);
      return style && style.display !== 'none' && style.visibility !== 'hidden' && button.offsetParent !== null;
    }, unlockButton);
    if (isVisible) {
      await page.click('#btn-unlock');
      await page.waitForFunction(() => {
        const lock = document.querySelector('#lock-screen');
        return lock && lock.classList.contains('hidden');
      }, { timeout: 5000 });
    }
  }

  await page.waitForFunction(() => !!document.querySelector('#app'), { timeout: 5000 });
}

async function addCategory(page, categoryName) {
  await page.click('#nav-config');
  await page.waitForSelector('#new-category-input', { visible: true });
  await page.type('#new-category-input', categoryName);
  await page.click('#btn-add-category');
  await page.waitForFunction(name => {
    return Array.from(document.querySelectorAll('#config-categories-list span')).some(span => span.textContent.trim() === name);
  }, { timeout: 5000 }, categoryName);
}

async function createPacaWithCustomName(page, code, customName, category, quantity, cost, price) {
  await page.click('#nav-inventory');
  await page.waitForSelector('#btn-new-paca', { visible: true });
  await page.click('#btn-new-paca');
  await page.waitForFunction(() => {
    const modal = document.querySelector('#modal-paca');
    return modal && !modal.classList.contains('hidden');
  }, { timeout: 5000 });

  await page.click('#paca-code');
  await page.type('#paca-code', code);
  await page.click('#paca-custom-name');
  await page.type('#paca-custom-name', customName);

  await page.evaluate(categoryName => {
    const categoryButton = Array.from(document.querySelectorAll('#modal-category-pills button'))
      .find(btn => btn.textContent.trim() === categoryName);
    if (categoryButton) categoryButton.click();
  }, category);

  // Pasar al paso 2 del formulario (cantidad/costo/precio)
  await page.click('#btn-step-next');
  await page.waitForFunction(() => {
    const step2 = document.querySelector('#paca-step-2');
    return step2 && !step2.classList.contains('hidden');
  }, { timeout: 5000 });

  await page.click('#paca-quantity');
  await page.click('#paca-quantity', { clickCount: 3 });
  await page.type('#paca-quantity', String(quantity));
  await page.click('#paca-cost');
  await page.type('#paca-cost', String(cost));
  await page.click('#paca-price');
  await page.type('#paca-price', String(price));

  await page.click('#btn-save-paca');
  await page.waitForFunction(codeValue => {
    return Array.from(document.querySelectorAll('#inventory-list .glass-card')).some(card => card.textContent.includes(codeValue));
  }, { timeout: 5000 }, code);
}

async function executeSale(page, code, qty) {
  await page.click('#nav-sales');
  await page.waitForSelector('#btn-new-sale', { visible: true });
  await page.click('#btn-new-sale');
  await page.waitForFunction(() => {
    const modal = document.querySelector('#modal-sale');
    return modal && !modal.classList.contains('hidden');
  }, { timeout: 5000 });

  const optionValue = await page.evaluate(codeValue => {
    const select = document.querySelector('#sale-item-select');
    const option = Array.from(select.options).find(opt => opt.textContent.includes(codeValue));
    return option ? option.value : null;
  }, code);
  assert(optionValue, `No se encontró opción de venta para la paca ${code}`);
  await page.select('#sale-item-select', optionValue);
  await page.click('#sale-qty', { clickCount: 3 });
  await page.type('#sale-qty', String(qty));
  await page.click('#btn-execute-sale');
  await page.waitForFunction(() => {
    const modal = document.querySelector('#modal-sale');
    return modal && modal.classList.contains('hidden');
  }, { timeout: 5000 });

  const saleFound = await page.evaluate((codeValue, qtyValue) => {
    return Array.from(document.querySelectorAll('#sales-list .glass-card')).some(card => {
      return card.textContent.includes(codeValue) && card.textContent.includes(`${qtyValue} u.`);
    });
  }, code, qty);
  assert(saleFound, `Venta de ${qty} u. para ${code} no encontrada`);
}

async function verifyInventoryQuantity(page, code, expectedQty) {
  await page.click('#nav-inventory');
  await page.waitForSelector('#inventory-list', { visible: true });
  const quantity = await page.evaluate(codeValue => {
    const card = Array.from(document.querySelectorAll('#inventory-list .glass-card')).find(card => card.textContent.includes(codeValue));
    if (!card) return null;
    const text = card.textContent;
    const match = text.match(/Stock Actual\s*(\d+) u\./);
    return match ? Number(match[1]) : null;
  }, code);
  assert.strictEqual(quantity, expectedQty, `Cantidad de inventario para ${code} esperada ${expectedQty}, pero se encontró ${quantity}`);
}

async function refundSale(page, code, qty, reason) {
  await page.click('#nav-sales');
  await page.waitForSelector('#sales-list', { visible: true });
  await page.evaluate(codeValue => {
    const saleCard = Array.from(document.querySelectorAll('#sales-list .glass-card')).find(card => card.textContent.includes(codeValue));
    if (!saleCard) throw new Error(`Venta para ${codeValue} no encontrada`);
    const refundButton = saleCard.querySelector('.btn-refund');
    if (!refundButton) throw new Error('Botón de devolución no encontrado');
    refundButton.click();
  }, code);

  await page.waitForFunction(() => {
    const modal = document.querySelector('#modal-refund');
    return modal && !modal.classList.contains('hidden');
  }, { timeout: 5000 });

  await page.click('#refund-qty', { clickCount: 3 });
  await page.type('#refund-qty', String(qty));
  await page.click('#refund-reason');
  await page.type('#refund-reason', reason);
  await page.click('#btn-execute-refund');
  await page.waitForFunction(() => {
    const modal = document.querySelector('#modal-refund');
    return modal && modal.classList.contains('hidden');
  }, { timeout: 5000 });

  const refundFound = await page.evaluate((codeValue, qtyValue) => {
    return Array.from(document.querySelectorAll('#sales-list .glass-card')).some(card => {
      return card.textContent.includes(codeValue) && card.textContent.includes(`(${qtyValue} devueltas)`);
    });
  }, code, qty);
  assert(refundFound, `Devolución de ${qty} u. para ${code} no se reflejó en la lista de ventas`);
}

(async () => {
  const launchOptions = getLaunchOptions();
  console.log(`Iniciando Puppeteer con navegador=${BROWSER} executablePath=${launchOptions.executablePath || 'default'}`);
  const { browser, cleanup } = await launchBrowser(launchOptions);
  const page = await browser.newPage();
  const appPath = path.resolve(__dirname, '../index.html');
  const appUrl = pathToFileURL(appPath).href;

  try {
    await page.goto(appUrl, { waitUntil: 'networkidle2' });
    await waitForAppReady(page);
    await addCategory(page, 'Remeras');
    await createPacaWithCustomName(page, 'PCA-123', 'Camisa Vintage Roja', 'Remeras', 10, 50, 120);
    await executeSale(page, 'PCA-123', 2);
    await verifyInventoryQuantity(page, 'PCA-123', 8);
    await refundSale(page, 'PCA-123', 1, 'Cliente desistió');
    await verifyInventoryQuantity(page, 'PCA-123', 9);
    console.log('✅ Puppeteer e2e: flujo completo ejecutado con éxito');
  } catch (err) {
    console.error('❌ Error en la prueba e2e:', err);
    process.exitCode = 1;
  } finally {
    await cleanup().catch(() => {});
  }
})();
